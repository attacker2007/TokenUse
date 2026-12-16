import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REDACTED_VALUE,
  breakdownUsage,
  compareCodeUnits,
  deduplicateUsageRecords,
  filterUsageRecords,
  mergePricingCatalog,
  parseUsageContent,
  parseWithSourceConfig,
  priceRecord,
  redactSourceConfig,
  summarizeUsage,
  validatePricingConfig,
  validateSourcesConfig,
  type BreakdownBy,
  type BuiltinFormat,
  type CustomSourceConfig,
  type IngestionDiagnostic,
  type PricingCatalog,
  type PricingConfigFile,
  type StructuredError,
  type UsageFilter,
  type UsageRecord,
} from '@tokenuse/core';
import {
  discoverLocalSources,
  expandAndResolvePath,
  ingestInputs,
  ingestSource,
  savePricingConfig,
  saveSourcesConfig,
  validateSafeApiUrl,
} from '@tokenuse/core/node';
import { mergeIngestionResults } from './loader.js';
import type {
  IngestApiRequestBody,
  ServerOptions,
  TokenUseServer,
} from './types.js';

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MiB
const ENV_PLACEHOLDER_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/;

const VALID_BREAKDOWN_BY = new Set<BreakdownBy>([
  'model',
  'source',
  'provider',
  'day',
  'week',
  'month',
  'account',
  'project',
]);

const VALID_FORMATS = new Set<BuiltinFormat>([
  'auto',
  'antigravity',
  'claude',
  'codex',
  'hermes',
  'json',
  'jsonl',
  'csv',
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export function isLoopbackHost(host: string): boolean {
  const norm = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .split('%')[0];
  if (norm === 'localhost' || norm === '::1' || norm === '::ffff:127.0.0.1') {
    return true;
  }
  if (norm.startsWith('127.')) {
    const parts = norm.split('.');
    return (
      parts.length === 4 &&
      parts.every((p) => /^\d+$/.test(p) && Number(p) >= 0 && Number(p) <= 255)
    );
  }
  return false;
}

function extractHostnameFromHostHeader(hostHeader: string): string {
  const trimmed = hostHeader.trim();
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    return close !== -1 ? trimmed.slice(0, close + 1) : trimmed;
  }
  const colon = trimmed.indexOf(':');
  return colon !== -1 ? trimmed.slice(0, colon) : trimmed;
}

function buildSecurityHeaders(isHtml = false): Record<string, string> {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'X-DNS-Prefetch-Control': 'off',
    ...(isHtml
      ? {
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        }
      : {}),
  };
}

function containsEnvPlaceholder(value: unknown): boolean {
  if (typeof value === 'string') {
    return ENV_PLACEHOLDER_RE.test(value);
  }
  if (Array.isArray(value)) {
    return value.some(containsEnvPlaceholder);
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(
      containsEnvPlaceholder,
    );
  }
  return false;
}

async function findRemoteForbiddenReason(
  sources: CustomSourceConfig[],
): Promise<StructuredError | undefined> {
  for (const src of sources) {
    if (src.input.kind === 'file' || src.input.kind === 'directory') {
      return {
        code: 'ERR_REMOTE_SOURCE_FORBIDDEN',
        params: { sourceId: src.id, kind: src.input.kind },
        message: `Local filesystem source "${src.id}" (${src.input.kind}) is forbidden when bound to a non-loopback host`,
      };
    }
    if (containsEnvPlaceholder(src.input)) {
      return {
        code: 'ERR_REMOTE_SOURCE_FORBIDDEN',
        params: { sourceId: src.id },
        message: `Environment variable placeholder in source "${src.id}" is forbidden when bound to a non-loopback host`,
      };
    }
    if (src.enabled !== false && src.input.kind === 'api') {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(src.input.url);
      } catch {
        continue;
      }
      const urlErr = await validateSafeApiUrl(parsedUrl, false, src.id);
      if (urlErr) {
        return urlErr;
      }
    }
  }
  return undefined;
}

function restoreRedactedBody(incoming: unknown, existing: unknown): unknown {
  if (incoming === REDACTED_VALUE && typeof existing === 'string') {
    return existing;
  }
  if (Array.isArray(incoming) && Array.isArray(existing)) {
    return incoming.map((item, idx) => restoreRedactedBody(item, existing[idx]));
  }
  if (
    incoming &&
    typeof incoming === 'object' &&
    !Array.isArray(incoming) &&
    existing &&
    typeof existing === 'object' &&
    !Array.isArray(existing)
  ) {
    const out: Record<string, unknown> = {};
    const existingRec = existing as Record<string, unknown>;
    for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = restoreRedactedBody(v, existingRec[k]);
    }
    return out;
  }
  return incoming;
}

function restoreRedactedUrlSecrets(incomingUrl: string, existingUrl: string): string {
  if (!incomingUrl.includes(REDACTED_VALUE)) {
    return incomingUrl;
  }
  try {
    const inc = new URL(incomingUrl);
    const ext = new URL(existingUrl);
    if (inc.protocol !== ext.protocol || inc.host !== ext.host || inc.pathname !== ext.pathname) {
      return incomingUrl;
    }
    if (inc.username === REDACTED_VALUE) inc.username = ext.username;
    if (inc.password === REDACTED_VALUE) inc.password = ext.password;
    for (const [k, v] of inc.searchParams.entries()) {
      if (v === REDACTED_VALUE && ext.searchParams.has(k)) {
        inc.searchParams.set(k, ext.searchParams.get(k)!);
      }
    }
    return inc.toString();
  } catch {
    return incomingUrl;
  }
}

function preserveExistingSourceSecrets(
  incomingSources: CustomSourceConfig[],
  existingSources: CustomSourceConfig[],
): CustomSourceConfig[] {
  const existingMap = new Map(existingSources.map((s) => [s.id, s]));
  return incomingSources.map((src) => {
    const cloned = structuredClone(src);
    const existing = existingMap.get(cloned.id);
    if (!existing || cloned.input.kind !== 'api' || existing.input.kind !== 'api') {
      return cloned;
    }
    cloned.input.url = restoreRedactedUrlSecrets(cloned.input.url, existing.input.url);
    if (
      cloned.input.auth &&
      cloned.input.auth.mode !== 'none' &&
      existing.input.auth &&
      existing.input.auth.mode === cloned.input.auth.mode &&
      cloned.input.auth.token === REDACTED_VALUE
    ) {
      cloned.input.auth.token = existing.input.auth.token;
    }
    if (cloned.input.headers && existing.input.headers) {
      for (const [k, v] of Object.entries(cloned.input.headers)) {
        if (v === REDACTED_VALUE && existing.input.headers[k] !== undefined) {
          cloned.input.headers[k] = existing.input.headers[k];
        }
      }
    }
    if (cloned.input.queryParams && existing.input.queryParams) {
      for (const [k, v] of Object.entries(cloned.input.queryParams)) {
        if (v === REDACTED_VALUE && existing.input.queryParams[k] !== undefined) {
          cloned.input.queryParams[k] = existing.input.queryParams[k];
        }
      }
    }
    if (cloned.input.body !== undefined && existing.input.body !== undefined) {
      cloned.input.body = restoreRedactedBody(cloned.input.body, existing.input.body);
    }
    return cloned;
  });
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...buildSecurityHeaders(false),
  });
  res.end(payload);
}

function sendError(
  res: http.ServerResponse,
  statusCode: number,
  error: StructuredError,
): void {
  sendJson(res, statusCode, { error });
}

function parseMultiParam(
  searchParams: URLSearchParams,
  key: string,
): string[] | undefined {
  const rawAll = searchParams.getAll(key);
  if (rawAll.length === 0) return undefined;
  const out: string[] = [];
  for (const raw of rawAll) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out.length > 0 ? out : undefined;
}

function parseUsageFilter(searchParams: URLSearchParams): UsageFilter {
  const from = searchParams.get('from')?.trim() || undefined;
  const to = searchParams.get('to')?.trim() || undefined;
  const search = searchParams.get('search')?.trim() || undefined;
  return {
    from,
    to,
    sources: parseMultiParam(searchParams, 'source'),
    providers: parseMultiParam(searchParams, 'provider'),
    models: parseMultiParam(searchParams, 'model'),
    search,
  };
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds 5 MiB limit');
    this.name = 'PayloadTooLargeError';
  }
}

async function readRequestBody(req: http.IncomingMessage): Promise<string> {
  const contentLengthRaw = req.headers['content-length'];
  if (contentLengthRaw !== undefined) {
    const len = Number(contentLengthRaw);
    if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
      req.resume();
      throw new PayloadTooLargeError();
    }
  }

  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const provided = match[1];
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function resolveWebDistDir(explicitWebDir?: string): {
  webDistDir?: string;
  webUiAvailable: boolean;
} {
  if (explicitWebDir) {
    const resolved = path.resolve(explicitWebDir);
    const indexHtml = path.join(resolved, 'index.html');
    const available = fsSync.existsSync(indexHtml);
    return { webDistDir: resolved, webUiAvailable: available };
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../../web/dist'),
    path.resolve(here, '../../../web/dist'),
    path.resolve(here, '../../packages/web/dist'),
    path.resolve(here, '../../../packages/web/dist'),
  ];

  for (const candidate of candidates) {
    const indexHtml = path.join(candidate, 'index.html');
    if (fsSync.existsSync(indexHtml)) {
      return { webDistDir: candidate, webUiAvailable: true };
    }
  }
  return { webDistDir: undefined, webUiAvailable: false };
}

function readPackageVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const rel of ['../package.json', '../../package.json']) {
      const p = path.resolve(here, rel);
      if (fsSync.existsSync(p)) {
        const parsed = JSON.parse(fsSync.readFileSync(p, 'utf8')) as {
          version?: string;
        };
        if (parsed.version) return parsed.version;
      }
    }
  } catch {
    // ignore
  }
  return '0.1.0';
}

async function serveStaticAsset(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  webDistDir: string | undefined,
  webUiAvailable: boolean,
): Promise<void> {
  if (!webUiAvailable || !webDistDir) {
    sendJson(res, 200, {
      ok: true,
      mode: 'api-only',
      message: 'Web UI bundle not built',
    });
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    decodedPath = pathname;
  }

  const rootResolved = path.resolve(webDistDir);
  let rootReal: string;
  try {
    rootReal = await fs.realpath(rootResolved);
  } catch {
    sendJson(res, 200, {
      ok: true,
      mode: 'api-only',
      message: 'Web UI bundle not built',
    });
    return;
  }

  let targetFile: string | undefined;
  if (!decodedPath.includes('\0')) {
    const relPath = decodedPath.replace(/^\/+/, '');
    const candidatePath = relPath
      ? path.resolve(rootReal, relPath)
      : path.join(rootReal, 'index.html');

    // Guard against directory traversal and symlink escapes outside webDistDir
    const relFromRoot = path.relative(rootReal, candidatePath);
    const isLexicallyInside =
      candidatePath === rootReal ||
      (!relFromRoot.startsWith('..') && !path.isAbsolute(relFromRoot));

    if (isLexicallyInside) {
      try {
        const candidateReal = await fs.realpath(candidatePath);
        const realRel = path.relative(rootReal, candidateReal);
        const isRealInside =
          realRel !== '' &&
          !realRel.startsWith('..') &&
          !path.isAbsolute(realRel);
        if (isRealInside) {
          const stat = await fs.stat(candidateReal);
          if (stat.isFile()) {
            targetFile = candidateReal;
          }
        }
      } catch {
        // Fall back to SPA index.html
      }
    }
  }

  if (!targetFile) {
    targetFile = path.join(rootReal, 'index.html');
  }

  try {
    const data = await fs.readFile(targetFile);
    const ext = path.extname(targetFile).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const isHtml = ext === '.html';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control':
        path.basename(targetFile) === 'index.html'
          ? 'no-store'
          : 'public, max-age=31536000, immutable',
      ...buildSecurityHeaders(isHtml),
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(data);
    }
  } catch {
    sendJson(res, 200, {
      ok: true,
      mode: 'api-only',
      message: 'Web UI bundle not built',
    });
  }
}

export function createServer(options: ServerOptions = {}): {
  server: http.Server;
  host: string;
  webUiAvailable: boolean;
  webDistDir?: string;
  refresh: TokenUseServer['refresh'];
  cleanup: () => void;
  getState: TokenUseServer['getState'];
} {
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const apiToken = options.apiToken ?? process.env.TOKENUSE_API_TOKEN;
  const allowRemoteConfig =
    options.allowRemoteConfig ??
    process.env.TOKENUSE_ALLOW_REMOTE_CONFIG === '1';
  const watchEnabled = Boolean(options.watch);
  const version = options.version ?? readPackageVersion();
  const { webDistDir, webUiAvailable } = resolveWebDistDir(options.webDir);
  const remoteRestricted = !isLoopbackHost(host) && !allowRemoteConfig;

  const hasConfigured =
    (options.sources?.length ?? 0) > 0 || (options.activeInputs?.length ?? 0) > 0;
  const initialDeduped = deduplicateUsageRecords(options.initialRecords ?? []).records;

  const state: {
    sourcesConfigPath?: string;
    sourcesBaseDir: string;
    pricingConfigPath?: string;
    sources: CustomSourceConfig[];
    pricingConfig?: PricingConfigFile;
    catalog: PricingCatalog;
    activeInputs: string[];
    inputRecords: UsageRecord[];
    seedRecords: UsageRecord[];
    sourceRecords: UsageRecord[];
    adHocRecords: UsageRecord[];
    records: UsageRecord[];
    lastRefreshedAt: string;
  } = {
    sourcesConfigPath: options.sourcesConfigPath,
    sourcesBaseDir: options.sourcesBaseDir ?? process.cwd(),
    pricingConfigPath: options.pricingConfigPath,
    sources: (options.sources ?? []).map((s) => structuredClone(s)),
    pricingConfig: options.pricingConfig
      ? structuredClone(options.pricingConfig)
      : undefined,
    catalog: mergePricingCatalog(options.pricingConfig),
    activeInputs: [...(options.activeInputs ?? [])],
    inputRecords: [...(options.inputRecords ?? [])],
    seedRecords: hasConfigured ? [] : initialDeduped,
    sourceRecords: hasConfigured ? initialDeduped : [],
    adHocRecords: [],
    records: initialDeduped,
    lastRefreshedAt: new Date().toISOString(),
  };

  const sseClients = new Set<http.ServerResponse>();
  const watchers: fsSync.FSWatcher[] = [];
  let watchDebounceTimer: NodeJS.Timeout | undefined;
  let activeRefresh: ReturnType<TokenUseServer['refresh']> | undefined;

  const rebuildRecords = (): void => {
    state.records = deduplicateUsageRecords([
      ...state.seedRecords,
      ...state.sourceRecords,
      ...state.adHocRecords,
    ]).records;
  };

  const broadcastUpdate = (reason: string): void => {
    if (sseClients.size === 0) return;
    const payload = JSON.stringify({
      recordCount: state.records.length,
      refreshedAt: state.lastRefreshedAt,
      reason,
    });
    const frame = `event: usage-updated\ndata: ${payload}\n\n`;
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      try {
        client.write(': keepalive\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  const refreshSources: TokenUseServer['refresh'] = () => {
    if (activeRefresh) return activeRefresh;
    activeRefresh = (async () => {
      try {
        const parts: Array<{
          records: UsageRecord[];
          diagnostics: IngestionDiagnostic;
        }> = [];
        let inputRecords: UsageRecord[] = state.inputRecords;

        if (state.activeInputs.length > 0 && !remoteRestricted) {
          const inputRes = await ingestInputs(state.activeInputs, {
            baseDir: state.sourcesBaseDir,
          });
          inputRecords = inputRes.records;
          parts.push(inputRes);
        } else if (state.inputRecords.length > 0) {
          parts.push({
            records: state.inputRecords,
            diagnostics: {
              parsedCount: state.inputRecords.length,
              skippedCount: 0,
              duplicateCount: 0,
              errors: [],
              warnings: [],
              unpricedModels: [],
            },
          });
        }

        const enabledSources = state.sources.filter(
          (src) => src.enabled !== false,
        );
        const sourceResults = await Promise.all(
          enabledSources.map((src) =>
            ingestSource(src, {
              baseDir: state.sourcesBaseDir,
              allowEnv: !remoteRestricted,
              allowLocalPaths: !remoteRestricted,
              allowPrivateNetworks: !remoteRestricted,
              fetchImpl: options.fetchImpl,
            }),
          ),
        );
        parts.push(...sourceResults);

        const prevSummary = summarizeUsage(state.records, state.catalog);
        const merged = mergeIngestionResults(parts, state.catalog);
        if (state.activeInputs.length > 0 || state.sources.length > 0) {
          state.inputRecords = inputRecords;
          state.sourceRecords = merged.records;
          rebuildRecords();
        }

        state.lastRefreshedAt = new Date().toISOString();
        const nextSummary = summarizeUsage(state.records, state.catalog);
        const changed =
          nextSummary.recordCount !== prevSummary.recordCount ||
          nextSummary.tokens.total !== prevSummary.tokens.total ||
          nextSummary.costPicoUsd !== prevSummary.costPicoUsd;
        if (changed) {
          broadcastUpdate('refresh');
        }

        return {
          refreshedAt: state.lastRefreshedAt,
          summary: nextSummary,
          diagnostics: merged.diagnostics,
        };
      } finally {
        activeRefresh = undefined;
      }
    })();
    return activeRefresh;
  };

  const closeWatchers = (): void => {
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
      watchDebounceTimer = undefined;
    }
    while (watchers.length > 0) {
      const w = watchers.pop()!;
      try {
        w.close();
      } catch {
        // ignore
      }
    }
  };

  const scheduleWatchRefresh = (): void => {
    if (watchDebounceTimer) {
      clearTimeout(watchDebounceTimer);
    }
    watchDebounceTimer = setTimeout(() => {
      watchDebounceTimer = undefined;
      void refreshSources();
    }, 1500);
    if (typeof watchDebounceTimer.unref === 'function') {
      watchDebounceTimer.unref();
    }
  };

  const attachWatchers = (): void => {
    closeWatchers();
    if (!watchEnabled || remoteRestricted) return;

    const candidatePaths = new Set<string>();
    for (const inp of state.activeInputs) {
      const resolved = expandAndResolvePath(inp, { baseDir: state.sourcesBaseDir });
      if (resolved.path) candidatePaths.add(resolved.path);
    }
    for (const src of state.sources) {
      if (src.enabled === false) continue;
      if (src.input.kind === 'file' || src.input.kind === 'directory') {
        const resolved = expandAndResolvePath(src.input.path, {
          baseDir: state.sourcesBaseDir,
          allowEnv: !remoteRestricted,
        });
        if (resolved.path) candidatePaths.add(resolved.path);
      }
    }

    for (const target of candidatePaths) {
      try {
        if (!fsSync.existsSync(target)) continue;
        const stat = fsSync.statSync(target);
        let watcher: fsSync.FSWatcher;
        if (stat.isDirectory()) {
          try {
            watcher = fsSync.watch(target, { recursive: true }, scheduleWatchRefresh);
          } catch {
            watcher = fsSync.watch(target, scheduleWatchRefresh);
          }
        } else {
          watcher = fsSync.watch(target, scheduleWatchRefresh);
        }
        watcher.on('error', () => {
          // ignore watcher errors on transient files
        });
        watchers.push(watcher);
      } catch {
        // ignore unwatched path
      }
    }
  };

  attachWatchers();

  const cleanup = (): void => {
    clearInterval(heartbeatTimer);
    closeWatchers();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  };

  const handler = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();

    // DNS rebinding guard when bound to loopback
    const hostHeader = req.headers.host;
    if (isLoopbackHost(host) && typeof hostHeader === 'string' && hostHeader.trim()) {
      const reqHostname = extractHostnameFromHostHeader(hostHeader);
      if (!isLoopbackHost(reqHostname)) {
        sendError(res, 403, {
          code: 'ERR_FORBIDDEN_HOST',
          params: { host: reqHostname },
          message: `Forbidden Host header "${reqHostname}" on loopback server`,
        });
        return;
      }
    }

    let urlObj: URL;
    try {
      urlObj = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendError(res, 400, {
        code: 'ERR_INVALID_URL',
        message: 'Invalid request URL',
      });
      return;
    }

    const pathname = urlObj.pathname;

    if (!pathname.startsWith('/api/') && pathname !== '/api') {
      if (method === 'GET' || method === 'HEAD') {
        await serveStaticAsset(req, res, pathname, webDistDir, webUiAvailable);
      } else {
        sendError(res, 405, {
          code: 'ERR_METHOD_NOT_ALLOWED',
          message: `Method ${method} not allowed`,
        });
      }
      return;
    }

    const isMutatingMethod =
      method === 'POST' ||
      method === 'PUT' ||
      method === 'PATCH' ||
      method === 'DELETE';

    if (isMutatingMethod) {
      // Cross-origin CSRF guard when browser Origin header is present
      const originHeader = req.headers.origin;
      if (originHeader !== undefined) {
        const trimmedOrigin = originHeader.trim();
        let originValid = false;
        if (trimmedOrigin && trimmedOrigin.toLowerCase() !== 'null' && hostHeader) {
          try {
            const originUrl = new URL(trimmedOrigin);
            originValid =
              originUrl.host.toLowerCase() === hostHeader.trim().toLowerCase();
          } catch {
            originValid = false;
          }
        }
        if (!originValid) {
          sendError(res, 403, {
            code: 'ERR_FORBIDDEN_ORIGIN',
            message: 'Cross-origin mutating requests are forbidden',
          });
          return;
        }
      }

      // Enforce JSON Content-Type when provided to block CORS-simple form/text CSRF
      const contentTypeHeader = req.headers['content-type'];
      if (contentTypeHeader !== undefined) {
        const mediaType = contentTypeHeader.split(';')[0].trim().toLowerCase();
        if (
          mediaType !== 'application/json' &&
          !/^application\/[a-z0-9.+-]+\+json$/.test(mediaType)
        ) {
          sendError(res, 415, {
            code: 'ERR_UNSUPPORTED_MEDIA_TYPE',
            params: { contentType: mediaType },
            message: 'Content-Type must be application/json',
          });
          return;
        }
      }
    }

    // Auth check for mutating routes
    const isMutatingRoute =
      (method === 'POST' && pathname === '/api/usage/ingest') ||
      (method === 'POST' && pathname === '/api/refresh') ||
      (method === 'PUT' && pathname === '/api/sources') ||
      (method === 'PUT' && pathname === '/api/pricing');

    if (
      isMutatingRoute &&
      apiToken &&
      !verifyBearerToken(req.headers.authorization, apiToken)
    ) {
      sendError(res, 401, {
        code: 'ERR_UNAUTHORIZED',
        message: 'Authorization Bearer token is missing or invalid',
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, {
        ok: true,
        version,
        recordCount: state.records.length,
        webUiAvailable,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/meta') {
      sendJson(res, 200, {
        watchEnabled,
        authRequired: Boolean(apiToken),
        lastRefreshedAt: state.lastRefreshedAt,
        hasConfiguredSources:
          state.sources.length > 0 || state.activeInputs.length > 0,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/events') {
      req.setTimeout(0);
      res.setTimeout(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...buildSecurityHeaders(false),
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/refresh') {
      const result = await refreshSources();
      sendJson(res, 200, {
        ok: true,
        refreshedAt: result.refreshedAt,
        summary: result.summary,
        diagnostics: result.diagnostics,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/usage/summary') {
      const filter = parseUsageFilter(urlObj.searchParams);
      const summary = summarizeUsage(state.records, state.catalog, filter);
      sendJson(res, 200, summary);
      return;
    }

    if (method === 'GET' && pathname === '/api/usage/breakdown') {
      const byRaw = (urlObj.searchParams.get('by') ?? 'model').trim();
      if (!VALID_BREAKDOWN_BY.has(byRaw as BreakdownBy)) {
        sendError(res, 400, {
          code: 'ERR_INVALID_QUERY',
          params: { by: byRaw },
          message: `Invalid breakdown dimension "${byRaw}"`,
        });
        return;
      }
      const by = byRaw as BreakdownBy;
      const filter = parseUsageFilter(urlObj.searchParams);
      const items = breakdownUsage(state.records, state.catalog, by, filter);
      const summary = summarizeUsage(state.records, state.catalog, filter);
      sendJson(res, 200, { by, items, summary });
      return;
    }

    if (method === 'GET' && pathname === '/api/usage/records') {
      const limitRaw = urlObj.searchParams.get('limit');
      const offsetRaw = urlObj.searchParams.get('offset');
      const limit = limitRaw !== null ? Number(limitRaw) : 50;
      const offset = offsetRaw !== null ? Number(offsetRaw) : 0;

      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
        sendError(res, 400, {
          code: 'ERR_INVALID_QUERY',
          params: { limit: limitRaw ?? '' },
          message: 'Query parameter "limit" must be an integer between 1 and 1000',
        });
        return;
      }
      if (!Number.isInteger(offset) || offset < 0) {
        sendError(res, 400, {
          code: 'ERR_INVALID_QUERY',
          params: { offset: offsetRaw ?? '' },
          message: 'Query parameter "offset" must be a non-negative integer',
        });
        return;
      }

      const filter = parseUsageFilter(urlObj.searchParams);
      const filtered = filterUsageRecords(state.records, filter);
      filtered.sort((a, b) => {
        if (b.timestamp !== a.timestamp) {
          return compareCodeUnits(b.timestamp, a.timestamp);
        }
        return compareCodeUnits(a.id, b.id);
      });
      const page = filtered
        .slice(offset, offset + limit)
        .map((r) => priceRecord(r, state.catalog));

      sendJson(res, 200, {
        total: filtered.length,
        limit,
        offset,
        records: page,
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/usage/ingest') {
      let rawBody: string;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendError(res, 413, {
            code: 'ERR_PAYLOAD_TOO_LARGE',
            message: err.message,
          });
          return;
        }
        throw err;
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        sendError(res, 400, {
          code: 'ERR_INVALID_JSON',
          message: 'Request body must be valid JSON',
        });
        return;
      }

      if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
        sendError(res, 400, {
          code: 'ERR_INVALID_REQUEST',
          message: 'Request body must be a JSON object',
        });
        return;
      }

      const body = parsedBody as IngestApiRequestBody;
      if (body.content === undefined || body.content === null) {
        sendError(res, 400, {
          code: 'ERR_INVALID_REQUEST',
          message: 'Request body must include "content"',
        });
        return;
      }

      if (
        body.format !== undefined &&
        (typeof body.format !== 'string' || !VALID_FORMATS.has(body.format))
      ) {
        sendError(res, 400, {
          code: 'ERR_INVALID_REQUEST',
          params: { format: String(body.format) },
          message: `Unsupported format "${String(body.format)}"`,
        });
        return;
      }

      const sanitizedSourceId =
        typeof body.sourceId === 'string' && body.sourceId.trim()
          ? body.sourceId.trim()
          : undefined;
      const sanitizedFileName =
        typeof body.filePath === 'string' && body.filePath.trim()
          ? path.basename(body.filePath.trim())
          : undefined;

      let parseResult: { records: UsageRecord[]; diagnostics: IngestionDiagnostic };
      if (body.sourceConfig !== undefined) {
        const validation = validateSourcesConfig({
          version: 1,
          sources: [body.sourceConfig],
        });
        if (!validation.valid || !validation.value) {
          sendError(
            res,
            400,
            validation.errors[0] ?? {
              code: 'ERR_INVALID_SOURCES_CONFIG',
              message: 'Invalid sourceConfig in ingest request',
            },
          );
          return;
        }
        parseResult = parseWithSourceConfig(
          body.content,
          validation.value.sources[0],
          sanitizedFileName ? { filePath: sanitizedFileName } : undefined,
        );
      } else {
        const contentStr =
          typeof body.content === 'string'
            ? body.content
            : JSON.stringify(body.content);
        parseResult = parseUsageContent(contentStr, {
          format: body.format ?? 'auto',
          sourceId: sanitizedSourceId,
          filePath: sanitizedFileName,
        });
      }

      if (body.replace === true) {
        state.seedRecords = [];
        state.sourceRecords = [];
        state.adHocRecords = parseResult.records;
        rebuildRecords();
      } else {
        const beforeCount = state.records.length;
        state.adHocRecords = [...state.adHocRecords, ...parseResult.records];
        rebuildRecords();
        const added = state.records.length - beforeCount;
        const dup = Math.max(0, parseResult.records.length - added);
        parseResult.diagnostics.duplicateCount += dup;
      }

      state.lastRefreshedAt = new Date().toISOString();
      const summary = summarizeUsage(state.records, state.catalog);
      parseResult.diagnostics.unpricedModels = summary.unpricedModels;
      broadcastUpdate('ingest');

      sendJson(res, 200, {
        summary,
        diagnostics: parseResult.diagnostics,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/sources') {
      sendJson(res, 200, {
        sources: state.sources.map(redactSourceConfig),
        activeInputs: [...state.activeInputs],
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/sources/discover') {
      if (remoteRestricted) {
        sendJson(res, 200, { available: false, apps: [] });
        return;
      }
      const discovered = await discoverLocalSources({ includeMissing: true });
      sendJson(res, 200, {
        available: true,
        apps: discovered.map((d) => ({
          source: redactSourceConfig(d.source),
          exists: d.exists,
          fileCount: d.fileCount,
        })),
      });
      return;
    }

    if (method === 'PUT' && pathname === '/api/sources') {
      let rawBody: string;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendError(res, 413, {
            code: 'ERR_PAYLOAD_TOO_LARGE',
            message: err.message,
          });
          return;
        }
        throw err;
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        sendError(res, 400, {
          code: 'ERR_INVALID_JSON',
          message: 'Request body must be valid JSON',
        });
        return;
      }

      const validation = validateSourcesConfig(parsedBody);
      if (!validation.valid || !validation.value) {
        sendError(
          res,
          400,
          validation.errors[0] ?? {
            code: 'ERR_INVALID_SOURCES_CONFIG',
            message: 'Invalid sources configuration',
          },
        );
        return;
      }

      const mergedSources = preserveExistingSourceSecrets(
        validation.value.sources,
        state.sources,
      );

      if (remoteRestricted) {
        const forbidden = await findRemoteForbiddenReason(mergedSources);
        if (forbidden) {
          sendError(res, 403, forbidden);
          return;
        }
      }

      if (state.sourcesConfigPath) {
        await saveSourcesConfig(state.sourcesConfigPath, {
          version: 1,
          sources: mergedSources,
        });
      }

      const parts: Array<{ records: UsageRecord[]; diagnostics: IngestionDiagnostic }> =
        [];
      if (state.inputRecords.length > 0) {
        parts.push({
          records: state.inputRecords,
          diagnostics: {
            parsedCount: state.inputRecords.length,
            skippedCount: 0,
            duplicateCount: 0,
            errors: [],
            warnings: [],
            unpricedModels: [],
          },
        });
      }

      const enabledSources = mergedSources.filter(
        (src) => src.enabled !== false,
      );
      const sourceResults = await Promise.all(
        enabledSources.map((src) =>
          ingestSource(src, {
            baseDir: state.sourcesBaseDir,
            allowEnv: !remoteRestricted,
            allowLocalPaths: !remoteRestricted,
            allowPrivateNetworks: !remoteRestricted,
            fetchImpl: options.fetchImpl,
          }),
        ),
      );
      parts.push(...sourceResults);

      const merged = mergeIngestionResults(parts, state.catalog);
      state.sources = mergedSources.map((s) => structuredClone(s));
      state.sourceRecords = merged.records;
      rebuildRecords();
      state.lastRefreshedAt = new Date().toISOString();
      attachWatchers();
      broadcastUpdate('sources');

      const summary = summarizeUsage(state.records, state.catalog);
      sendJson(res, 200, {
        sources: state.sources.map(redactSourceConfig),
        summary,
        diagnostics: merged.diagnostics,
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/pricing') {
      sendJson(res, 200, {
        defaults: state.catalog.defaults,
        overrides: state.catalog.overrides,
        effective: state.catalog.effective,
        replaceDefaults: state.catalog.replaceDefaults,
      });
      return;
    }

    if (method === 'PUT' && pathname === '/api/pricing') {
      let rawBody: string;
      try {
        rawBody = await readRequestBody(req);
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendError(res, 413, {
            code: 'ERR_PAYLOAD_TOO_LARGE',
            message: err.message,
          });
          return;
        }
        throw err;
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        sendError(res, 400, {
          code: 'ERR_INVALID_JSON',
          message: 'Request body must be valid JSON',
        });
        return;
      }

      const validation = validatePricingConfig(parsedBody);
      if (!validation.valid || !validation.value) {
        sendError(
          res,
          400,
          validation.errors[0] ?? {
            code: 'ERR_INVALID_PRICING_CONFIG',
            message: 'Invalid pricing configuration',
          },
        );
        return;
      }

      if (state.pricingConfigPath) {
        await savePricingConfig(state.pricingConfigPath, validation.value);
      }

      state.pricingConfig = structuredClone(validation.value);
      state.catalog = mergePricingCatalog(state.pricingConfig);
      state.lastRefreshedAt = new Date().toISOString();
      const summary = summarizeUsage(state.records, state.catalog);
      broadcastUpdate('pricing');

      sendJson(res, 200, {
        defaults: state.catalog.defaults,
        overrides: state.catalog.overrides,
        effective: state.catalog.effective,
        replaceDefaults: state.catalog.replaceDefaults,
        summary,
      });
      return;
    }

    sendError(res, 404, {
      code: 'ERR_NOT_FOUND',
      params: { method, path: pathname },
      message: `API endpoint not found: ${method} ${pathname}`,
    });
  };

  const server = http.createServer((req, res) => {
    void handler(req, res).catch(() => {
      if (!res.headersSent) {
        sendError(res, 500, {
          code: 'ERR_INTERNAL',
          message: 'Internal server error',
        });
      } else {
        res.destroy();
      }
    });
  });

  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  return {
    server,
    host,
    webUiAvailable,
    webDistDir,
    refresh: refreshSources,
    cleanup,
    getState: () => ({
      recordCount: state.records.length,
      sources: state.sources.map(redactSourceConfig),
      pricingConfig: state.pricingConfig
        ? structuredClone(state.pricingConfig)
        : undefined,
      sourcesConfigPath: state.sourcesConfigPath,
      pricingConfigPath: state.pricingConfigPath,
      activeInputs: [...state.activeInputs],
    }),
  };
}

export async function startServer(
  options: ServerOptions = {},
): Promise<TokenUseServer> {
  const port =
    options.port ??
    (process.env.PORT !== undefined && /^\d+$/.test(process.env.PORT)
      ? Number(process.env.PORT)
      : 4173);

  const created = createServer(options);

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      created.server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      created.server.off('error', onError);
      resolve();
    };
    created.server.once('error', onError);
    created.server.once('listening', onListening);
    created.server.listen(port, created.host);
  });

  const addr = created.server.address();
  const actualPort =
    addr && typeof addr === 'object' ? addr.port : port;
  const displayHost = created.host.includes(':')
    ? `[${created.host.replace(/^\[|\]$/g, '')}]`
    : created.host;

  const close = async (): Promise<void> => {
    created.cleanup();
    await new Promise<void>((resolve, reject) => {
      created.server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
      if (typeof created.server.closeAllConnections === 'function') {
        created.server.closeAllConnections();
      }
    });
  };

  return {
    server: created.server,
    host: created.host,
    port: actualPort,
    baseUrl: `http://${displayHost}:${actualPort}`,
    webUiAvailable: created.webUiAvailable,
    webDistDir: created.webDistDir,
    close,
    refresh: created.refresh,
    getState: created.getState,
  };
}
