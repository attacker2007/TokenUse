import type { Dirent } from 'node:fs';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  BUILTIN_AGENTIC_APPS,
  compareCodeUnits,
  deduplicateUsageRecords,
  getByPath,
  matchGlob,
  parseUsageContent,
  parseWithSourceConfig,
  validatePricingConfig,
  validateSourcesConfig,
  type BuiltinFormat,
  type CustomSourceConfig,
  type IngestionDiagnostic,
  type ParseResult,
  type PricingConfigFile,
  type SourcesConfigFile,
  type SourceType,
  type StructuredError,
  type UsageRecord,
} from '../index.js';

export interface NodeIngestOptions {
  format?: BuiltinFormat;
  sourceId?: string;
  sourceType?: SourceType;
  provider?: string;
  baseDir?: string;
}

export interface NodeSourceIngestOptions {
  baseDir?: string;
  allowEnv?: boolean;
  allowLocalPaths?: boolean;
  allowPrivateNetworks?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchImpl?: typeof fetch;
}

export interface NodeApiIngestOptions {
  fetchImpl?: typeof fetch;
  allowEnv?: boolean;
  allowPrivateNetworks?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

const ENV_VAR_GLOBAL_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_API_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_API_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_PAGINATION_PAGES = 1000;

function makeNodeError(
  code: string,
  message: string,
  params?: Record<string, string | number>,
): StructuredError {
  return params ? { code, params, message } : { code, message };
}

export class CoreConfigError extends Error {
  readonly code: string;
  readonly errors: StructuredError[];

  constructor(code: string, message: string, errors: StructuredError[] = []) {
    super(message);
    this.name = 'CoreConfigError';
    this.code = code;
    this.errors = errors;
  }
}

export function interpolateEnvString(
  value: string,
  allowEnv = true,
): { value?: string; error?: StructuredError } {
  let failed: StructuredError | undefined;
  const replaced = value.replace(
    ENV_VAR_GLOBAL_RE,
    (_match, varName: string) => {
      if (!allowEnv) {
        failed = makeNodeError(
          'ERR_REMOTE_SOURCE_FORBIDDEN',
          `Environment variable interpolation (${varName}) is forbidden in remote config mode`,
          { envVar: varName },
        );
        return '';
      }
      const envVal = process.env[varName];
      if (envVal === undefined || envVal === '') {
        failed = makeNodeError(
          'ERR_MISSING_ENV_VAR',
          `Required environment variable "${varName}" is not set`,
          { envVar: varName },
        );
        return '';
      }
      return envVal;
    },
  );
  if (failed) return { error: failed };
  return { value: replaced };
}

export function expandAndResolvePath(
  rawPath: string,
  options?: { baseDir?: string; allowEnv?: boolean },
): { path?: string; error?: StructuredError } {
  const interp = interpolateEnvString(rawPath, options?.allowEnv ?? true);
  if (interp.error || interp.value === undefined) {
    return { error: interp.error };
  }
  let p = interp.value.trim();
  if (p === '~') {
    p = os.homedir();
  } else if (p.startsWith('~/') || p.startsWith('~\\')) {
    p = path.join(os.homedir(), p.slice(2));
  }
  if (
    process.platform !== 'win32' &&
    !path.isAbsolute(p) &&
    p.includes('\\') &&
    !p.includes('/')
  ) {
    p = p.replace(/\\/g, '/');
  }
  if (!path.isAbsolute(p)) {
    p = path.resolve(options?.baseDir ?? process.cwd(), p);
  } else {
    p = path.normalize(p);
  }
  return { path: p };
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, '/');
}

function matchSegmentGlob(patternSeg: string, name: string): boolean {
  if (!patternSeg || patternSeg === '*') return true;
  return matchGlob(patternSeg.replace(/\*\*+/g, '*'), name, false);
}

function matchPathGlob(pattern: string, posixRelPath: string): boolean {
  const normPattern = toPosixPath(pattern).replace(/^\.\//, '').replace(/\/+$/, '');
  const normTarget = posixRelPath.replace(/^\.\//, '');
  if (!normPattern || normPattern === '*' || normPattern === '**/*') {
    return true;
  }

  const patSegs = normPattern.split('/');
  const tgtSegs = normTarget ? normTarget.split('/') : [];

  // Iterative DP over path segments (O(P * T) segments, ReDoS-proof)
  let dp = new Array<boolean>(tgtSegs.length + 1).fill(false);
  dp[0] = true;

  for (let pi = 0; pi < patSegs.length; pi++) {
    const pSeg = patSegs[pi];
    const next = new Array<boolean>(tgtSegs.length + 1).fill(false);
    if (pSeg === '**') {
      let seenTrue = false;
      for (let ti = 0; ti <= tgtSegs.length; ti++) {
        if (dp[ti]) seenTrue = true;
        next[ti] = seenTrue;
      }
    } else {
      for (let ti = 0; ti < tgtSegs.length; ti++) {
        if (dp[ti] && matchSegmentGlob(pSeg, tgtSegs[ti])) {
          next[ti + 1] = true;
        }
      }
    }
    dp = next;
  }

  return dp[tgtSegs.length];
}

async function collectFiles(
  dirPath: string,
  options?: { pattern?: string; recursive?: boolean },
): Promise<string[]> {
  const recursive = options?.recursive ?? true;
  const pattern = options?.pattern ?? '**/*';
  const normPattern = toPosixPath(pattern)
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
  const patternSegments = normPattern ? normPattern.split('/') : [];
  const firstStarStarIdx = patternSegments.indexOf('**');
  const hasPrunablePattern =
    patternSegments.length > 0 &&
    normPattern !== '*' &&
    normPattern !== '**/*';
  const results: string[] = [];
  const visitedDirs = new Set<string>();

  try {
    visitedDirs.add(await fs.realpath(dirPath));
  } catch {
    visitedDirs.add(path.resolve(dirPath));
  }

  async function walk(currentDir: string, depth: number): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if (currentDir === dirPath) throw err;
      return;
    }
    entries.sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = await fs.stat(fullPath);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        if (!recursive) continue;
        if (hasPrunablePattern) {
          if (firstStarStarIdx === -1) {
            if (
              depth + 1 >= patternSegments.length ||
              !matchSegmentGlob(patternSegments[depth], entry.name)
            ) {
              continue;
            }
          } else if (depth < firstStarStarIdx) {
            if (!matchSegmentGlob(patternSegments[depth], entry.name)) {
              continue;
            }
          }
        }
        try {
          const realSub = await fs.realpath(fullPath);
          if (visitedDirs.has(realSub)) continue;
          visitedDirs.add(realSub);
        } catch {
          continue;
        }
        await walk(fullPath, depth + 1);
      } else if (isFile) {
        const relPosix = toPosixPath(path.relative(dirPath, fullPath));
        if (matchPathGlob(pattern, relPosix)) {
          results.push(fullPath);
        }
      }
    }
  }

  await walk(dirPath, 0);
  return results;
}

function mergeDiagnostics(
  records: UsageRecord[],
  parts: IngestionDiagnostic[],
): { records: UsageRecord[]; diagnostics: IngestionDiagnostic } {
  const deduped = deduplicateUsageRecords(records);
  let skippedCount = 0;
  let duplicateCount = deduped.duplicateCount;
  const errors: StructuredError[] = [];
  const warnings: StructuredError[] = [];
  const unpriced = new Set<string>();

  for (const d of parts) {
    skippedCount += d.skippedCount;
    duplicateCount += d.duplicateCount;
    errors.push(...d.errors);
    warnings.push(...d.warnings);
    for (const m of d.unpricedModels) {
      unpriced.add(m);
    }
  }

  return {
    records: deduped.records,
    diagnostics: {
      parsedCount: deduped.records.length,
      skippedCount,
      duplicateCount,
      errors,
      warnings,
      unpricedModels: Array.from(unpriced).sort(compareCodeUnits),
    },
  };
}

export async function loadSourcesConfig(
  filePath: string,
): Promise<SourcesConfigFile> {
  const resolved = expandAndResolvePath(filePath);
  if (resolved.error || !resolved.path) {
    throw new CoreConfigError(
      resolved.error?.code ?? 'ERR_INVALID_SOURCES_CONFIG',
      resolved.error?.message ?? 'Invalid sources config path',
      resolved.error ? [resolved.error] : [],
    );
  }
  let rawText: string;
  try {
    rawText = await fs.readFile(resolved.path, 'utf8');
  } catch (err) {
    const e = makeNodeError(
      'ERR_CONFIG_NOT_FOUND',
      `Failed to read sources config "${resolved.path}": ${(err as Error).message}`,
      { path: resolved.path },
    );
    throw new CoreConfigError(e.code, e.message, [e]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const e = makeNodeError(
      'ERR_INVALID_SOURCES_CONFIG',
      `Invalid JSON in sources config "${resolved.path}"`,
      { path: resolved.path },
    );
    throw new CoreConfigError(e.code, e.message, [e]);
  }
  const validation = validateSourcesConfig(parsed);
  if (!validation.valid || !validation.value) {
    throw new CoreConfigError(
      'ERR_INVALID_SOURCES_CONFIG',
      validation.errors.map((e) => e.message).join('; '),
      validation.errors,
    );
  }
  return validation.value;
}

export async function saveSourcesConfig(
  filePath: string,
  config: SourcesConfigFile,
): Promise<void> {
  const validation = validateSourcesConfig(config);
  if (!validation.valid || !validation.value) {
    throw new CoreConfigError(
      'ERR_INVALID_SOURCES_CONFIG',
      validation.errors.map((e) => e.message).join('; '),
      validation.errors,
    );
  }
  const resolved = expandAndResolvePath(filePath);
  if (!resolved.path) {
    throw new CoreConfigError('ERR_INVALID_SOURCES_CONFIG', 'Invalid path');
  }
  await fs.mkdir(path.dirname(resolved.path), { recursive: true });
  await fs.writeFile(
    resolved.path,
    `${JSON.stringify(validation.value, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  if (process.platform !== 'win32') {
    await fs.chmod(resolved.path, 0o600).catch(() => {});
  }
}

export async function loadPricingConfig(
  filePath: string,
): Promise<PricingConfigFile> {
  const resolved = expandAndResolvePath(filePath);
  if (resolved.error || !resolved.path) {
    throw new CoreConfigError(
      resolved.error?.code ?? 'ERR_INVALID_PRICING_CONFIG',
      resolved.error?.message ?? 'Invalid pricing config path',
      resolved.error ? [resolved.error] : [],
    );
  }
  let rawText: string;
  try {
    rawText = await fs.readFile(resolved.path, 'utf8');
  } catch (err) {
    const e = makeNodeError(
      'ERR_CONFIG_NOT_FOUND',
      `Failed to read pricing config "${resolved.path}": ${(err as Error).message}`,
      { path: resolved.path },
    );
    throw new CoreConfigError(e.code, e.message, [e]);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const e = makeNodeError(
      'ERR_INVALID_PRICING_CONFIG',
      `Invalid JSON in pricing config "${resolved.path}"`,
      { path: resolved.path },
    );
    throw new CoreConfigError(e.code, e.message, [e]);
  }
  const validation = validatePricingConfig(parsed);
  if (!validation.valid || !validation.value) {
    throw new CoreConfigError(
      'ERR_INVALID_PRICING_CONFIG',
      validation.errors.map((e) => e.message).join('; '),
      validation.errors,
    );
  }
  return validation.value;
}

export async function savePricingConfig(
  filePath: string,
  config: PricingConfigFile,
): Promise<void> {
  const validation = validatePricingConfig(config);
  if (!validation.valid || !validation.value) {
    throw new CoreConfigError(
      'ERR_INVALID_PRICING_CONFIG',
      validation.errors.map((e) => e.message).join('; '),
      validation.errors,
    );
  }
  const resolved = expandAndResolvePath(filePath);
  if (!resolved.path) {
    throw new CoreConfigError('ERR_INVALID_PRICING_CONFIG', 'Invalid path');
  }
  await fs.mkdir(path.dirname(resolved.path), { recursive: true });
  await fs.writeFile(
    resolved.path,
    `${JSON.stringify(validation.value, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  if (process.platform !== 'win32') {
    await fs.chmod(resolved.path, 0o600).catch(() => {});
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  const workerCount = Math.max(1, Math.min(limit, items.length));
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

export async function ingestInputs(
  paths: string[],
  options: NodeIngestOptions = {},
): Promise<ParseResult> {
  const allRecords: UsageRecord[] = [];
  const allDiag: IngestionDiagnostic[] = [];

  for (const rawInput of paths) {
    const resolved = expandAndResolvePath(rawInput, { baseDir: options.baseDir });
    if (resolved.error || !resolved.path) {
      allDiag.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          resolved.error ??
            makeNodeError('ERR_INPUT_NOT_FOUND', `Invalid input path: ${rawInput}`, {
              path: rawInput,
            }),
        ],
        warnings: [],
        unpricedModels: [],
      });
      continue;
    }

    let stat: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stat = await fs.stat(resolved.path);
    } catch {
      allDiag.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_INPUT_NOT_FOUND',
            `Input path does not exist: ${resolved.path}`,
            { path: resolved.path },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      continue;
    }

    const rawFileList = stat.isDirectory()
      ? await collectFiles(resolved.path, {
          pattern: '**/*',
          recursive: true,
        })
      : [resolved.path];

    const fileList = rawFileList.filter((file) => {
      const ext = path.extname(file).toLowerCase();
      return !(
        stat.isDirectory() &&
        ext &&
        !['.json', '.jsonl', '.ndjson', '.csv'].includes(ext)
      );
    });

    const parsedFiles = await mapWithConcurrency(fileList, 8, async (file) => {
      try {
        const content = await fs.readFile(file, 'utf8');
        return parseUsageContent(content, {
          format: options.format ?? 'auto',
          sourceId: options.sourceId,
          sourceType: options.sourceType,
          provider: options.provider,
          filePath: file,
        });
      } catch (err) {
        return {
          records: [],
          diagnostics: {
            parsedCount: 0,
            skippedCount: 0,
            duplicateCount: 0,
            errors: [
              makeNodeError(
                'ERR_FILE_READ_FAILED',
                `Failed to read input file "${file}": ${(err as Error).message}`,
                { path: file },
              ),
            ],
            warnings: [],
            unpricedModels: [],
          },
        };
      }
    });

    for (const res of parsedFiles) {
      allRecords.push(...res.records);
      allDiag.push(res.diagnostics);
    }
  }

  return mergeDiagnostics(allRecords, allDiag);
}

function applyApiPreset(
  config: CustomSourceConfig,
  samplePayload?: unknown,
): CustomSourceConfig {
  if (config.input.kind !== 'api') return config;
  const preset = config.input.preset;
  if (!preset || preset === 'generic-json') {
    if (!config.extract?.recordsPath && samplePayload && typeof samplePayload === 'object' && !Array.isArray(samplePayload)) {
      const obj = samplePayload as Record<string, unknown>;
      const autoPath = ['data', 'records', 'items', 'results'].find((k) =>
        Array.isArray(obj[k]),
      );
      if (autoPath) {
        return {
          ...config,
          extract: {
            ...config.extract,
            recordsPath: autoPath,
          },
        };
      }
    }
    return config;
  }

  if (preset === 'openai-usage') {
    const dataArr =
      samplePayload &&
      typeof samplePayload === 'object' &&
      Array.isArray((samplePayload as Record<string, unknown>).data)
        ? ((samplePayload as Record<string, unknown>).data as unknown[])
        : undefined;
    const hasResults =
      Boolean(dataArr?.length) &&
      typeof dataArr?.[0] === 'object' &&
      dataArr[0] !== null &&
      Array.isArray((dataArr[0] as Record<string, unknown>).results);

    return {
      ...config,
      provider: config.provider ?? 'openai',
      extract: {
        recordsPath: config.extract?.recordsPath ?? 'data',
        flattenPath:
          config.extract?.flattenPath ?? (hasResults ? 'results' : undefined),
        csvDelimiter: config.extract?.csvDelimiter,
        skipInvalidRecords: config.extract?.skipInvalidRecords,
        filter: config.extract?.filter,
      },
      mapping: {
        ...config.mapping,
        timestamp: config.mapping.timestamp || [
          'start_time',
          '$parent.start_time',
          'timestamp',
          'created_at',
        ],
        model: config.mapping.model ?? ['model', 'model_id'],
        inputTokens: config.mapping.inputTokens ?? [
          'input_tokens',
          'n_context_tokens_total',
        ],
        outputTokens: config.mapping.outputTokens ?? [
          'output_tokens',
          'n_generated_tokens_total',
        ],
        cacheReadTokens: config.mapping.cacheReadTokens ?? [
          'input_cached_tokens',
          'input_tokens_details.cached_tokens',
        ],
        reasoningTokens: config.mapping.reasoningTokens ?? [
          'output_tokens_details.reasoning_tokens',
        ],
        project: config.mapping.project ?? ['project_id', '$parent.project_id'],
        defaults: {
          provider: 'openai',
          ...config.mapping.defaults,
        },
      },
    };
  }

  if (preset === 'anthropic-usage') {
    const dataArr =
      samplePayload &&
      typeof samplePayload === 'object' &&
      Array.isArray((samplePayload as Record<string, unknown>).data)
        ? ((samplePayload as Record<string, unknown>).data as unknown[])
        : undefined;
    const hasResults =
      Boolean(dataArr?.length) &&
      typeof dataArr?.[0] === 'object' &&
      dataArr[0] !== null &&
      Array.isArray((dataArr[0] as Record<string, unknown>).results);

    return {
      ...config,
      provider: config.provider ?? 'anthropic',
      extract: {
        recordsPath: config.extract?.recordsPath ?? 'data',
        flattenPath:
          config.extract?.flattenPath ?? (hasResults ? 'results' : undefined),
        csvDelimiter: config.extract?.csvDelimiter,
        skipInvalidRecords: config.extract?.skipInvalidRecords,
        filter: config.extract?.filter,
      },
      mapping: {
        ...config.mapping,
        timestamp: config.mapping.timestamp || [
          'starting_at',
          '$parent.starting_at',
          'timestamp',
        ],
        model: config.mapping.model ?? ['model'],
        inputTokens: config.mapping.inputTokens ?? [
          'uncached_input_tokens',
          'input_tokens',
        ],
        outputTokens: config.mapping.outputTokens ?? ['output_tokens'],
        cacheReadTokens: config.mapping.cacheReadTokens ?? [
          'cache_read_input_tokens',
        ],
        cacheWriteTokens: config.mapping.cacheWriteTokens ?? [
          'cache_creation_input_tokens',
          'cache_creation.ephemeral_1h_input_tokens',
        ],
        defaults: {
          provider: 'anthropic',
          ...config.mapping.defaults,
        },
      },
    };
  }

  if (preset === 'openrouter-usage') {
    const autoPath =
      !config.extract?.recordsPath &&
      samplePayload &&
      typeof samplePayload === 'object' &&
      !Array.isArray(samplePayload) &&
      Array.isArray((samplePayload as Record<string, unknown>).data)
        ? 'data'
        : config.extract?.recordsPath;

    return {
      ...config,
      provider: config.provider ?? 'openrouter',
      extract: {
        ...config.extract,
        recordsPath: autoPath,
      },
      mapping: {
        ...config.mapping,
        timestamp: config.mapping.timestamp || [
          'created_at',
          'timestamp',
          'generation_time',
        ],
        model: config.mapping.model ?? ['model', 'model_id'],
        inputTokens: config.mapping.inputTokens ?? [
          'native_tokens_prompt',
          'tokens_prompt',
          'prompt_tokens',
        ],
        outputTokens: config.mapping.outputTokens ?? [
          'native_tokens_completion',
          'tokens_completion',
          'completion_tokens',
        ],
        cacheReadTokens: config.mapping.cacheReadTokens ?? [
          'native_tokens_cached',
          'cached_tokens',
        ],
        reasoningTokens: config.mapping.reasoningTokens ?? [
          'native_tokens_reasoning',
          'reasoning_tokens',
        ],
        costUsd: config.mapping.costUsd ?? ['total_cost', 'cost_usd', 'usage'],
        recordId: config.mapping.recordId ?? ['id', 'generation_id'],
        defaults: {
          provider: 'openrouter',
          ...config.mapping.defaults,
        },
      },
    };
  }

  if (preset === 'litellm-usage') {
    const autoPath =
      !config.extract?.recordsPath &&
      samplePayload &&
      typeof samplePayload === 'object' &&
      !Array.isArray(samplePayload)
        ? ['data', 'records', 'results'].find((k) =>
            Array.isArray((samplePayload as Record<string, unknown>)[k]),
          )
        : config.extract?.recordsPath;

    return {
      ...config,
      provider: config.provider ?? 'litellm',
      extract: {
        ...config.extract,
        recordsPath: autoPath,
      },
      mapping: {
        ...config.mapping,
        timestamp: config.mapping.timestamp || [
          'startTime',
          'created_at',
          'timestamp',
        ],
        model: config.mapping.model ?? ['model', 'model_group'],
        provider: config.mapping.provider ?? [
          'custom_llm_provider',
          'provider',
        ],
        inputTokens: config.mapping.inputTokens ?? [
          'prompt_tokens',
          'input_tokens',
        ],
        outputTokens: config.mapping.outputTokens ?? [
          'completion_tokens',
          'output_tokens',
        ],
        cacheReadTokens: config.mapping.cacheReadTokens ?? [
          'prompt_tokens_details.cached_tokens',
          'cache_read_input_tokens',
        ],
        reasoningTokens: config.mapping.reasoningTokens ?? [
          'completion_tokens_details.reasoning_tokens',
        ],
        costUsd: config.mapping.costUsd ?? ['spend', 'response_cost', 'cost_usd'],
        project: config.mapping.project ?? ['team_id', 'metadata.project'],
        accountLabel: config.mapping.accountLabel ?? ['user', 'api_key_alias'],
        recordId: config.mapping.recordId ?? ['request_id', 'call_id', 'id'],
        defaults: {
          provider: 'litellm',
          ...config.mapping.defaults,
        },
      },
    };
  }

  return config;
}

function interpolateUnknown(
  val: unknown,
  allowEnv: boolean,
): { value?: unknown; error?: StructuredError } {
  if (typeof val === 'string') {
    return interpolateEnvString(val, allowEnv);
  }
  if (Array.isArray(val)) {
    const out: unknown[] = [];
    for (const item of val) {
      const r = interpolateUnknown(item, allowEnv);
      if (r.error) return { error: r.error };
      out.push(r.value);
    }
    return { value: out };
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const r = interpolateUnknown(v, allowEnv);
      if (r.error) return { error: r.error };
      out[k] = r.value;
    }
    return { value: out };
  }
  return { value: val };
}

function isPrivateIpv4Tuple(o0: number, o1: number): boolean {
  if (o0 === 0) return true; // 0.0.0.0/8
  if (o0 === 10) return true; // 10.0.0.0/8
  if (o0 === 100 && o1 >= 64 && o1 <= 127) return true; // 100.64.0.0/10 CGNAT
  if (o0 === 127) return true; // 127.0.0.0/8 loopback
  if (o0 === 169 && o1 === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (o0 === 172 && o1 >= 16 && o1 <= 31) return true; // 172.16.0.0/12
  if (o0 === 192 && o1 === 168) return true; // 192.168.0.0/16
  if (o0 === 198 && (o1 === 18 || o1 === 19)) return true; // 198.18.0.0/15 benchmark
  if (o0 >= 224) return true; // multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const ipVer = net.isIP(cleaned);
  if (ipVer === 4) {
    const parts = cleaned.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
      return true;
    }
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0) return true;
    return isPrivateIpv4Tuple(parts[0], parts[1]);
  }
  if (ipVer === 6) {
    if (cleaned === '::' || cleaned === '::1' || cleaned === '::0') {
      return true;
    }
    if (cleaned.startsWith('::ffff:')) {
      const rest = cleaned.slice('::ffff:'.length);
      if (net.isIP(rest) === 4) {
        return isPrivateOrReservedIp(rest);
      }
      const hexParts = rest.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0], 16);
        const lo = Number.parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateIpv4Tuple((hi >> 8) & 0xff, hi & 0xff);
        }
      }
      return true;
    }
    if (/^0{1,4}(:0{1,4}){6}:0{0,3}[01]$/.test(cleaned)) {
      return true;
    }
    if (/^f[cd]/i.test(cleaned)) return true; // ULA fc00::/7
    if (/^fe[89ab]/i.test(cleaned)) return true; // Link-local fe80::/10
    if (/^ff/i.test(cleaned)) return true; // Multicast ff00::/8
    return false;
  }
  return false;
}

export async function validateSafeApiUrl(
  urlObj: URL,
  allowPrivateNetworks: boolean,
  sourceId: string,
): Promise<StructuredError | undefined> {
  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    return makeNodeError(
      'ERR_UNSAFE_URL',
      `Unsupported URL protocol "${urlObj.protocol}" for source "${sourceId}"; only http and https are allowed`,
      { sourceId, protocol: urlObj.protocol },
    );
  }

  if (allowPrivateNetworks) {
    return undefined;
  }

  const host = urlObj.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return makeNodeError(
      'ERR_REMOTE_SOURCE_FORBIDDEN',
      `API host "${host}" in source "${sourceId}" is forbidden when private networks are disabled`,
      { sourceId, host },
    );
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      return makeNodeError(
        'ERR_REMOTE_SOURCE_FORBIDDEN',
        `API IP "${host}" in source "${sourceId}" is forbidden when private networks are disabled`,
        { sourceId, host },
      );
    }
    return undefined;
  }

  try {
    const resolved = await dns.lookup(host, { all: true });
    for (const entry of resolved) {
      if (isPrivateOrReservedIp(entry.address)) {
        return makeNodeError(
          'ERR_REMOTE_SOURCE_FORBIDDEN',
          `API host "${host}" resolved to private/reserved address in source "${sourceId}"`,
          { sourceId, host },
        );
      }
    }
  } catch {
    // Allow fetch to fail with ERR_API_NETWORK_ERROR if DNS cannot resolve
  }
  return undefined;
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  sourceId: string,
): Promise<{ text?: string; error?: StructuredError }> {
  const clRaw = response.headers?.get?.('content-length');
  if (clRaw) {
    const cl = Number(clRaw);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return {
        error: makeNodeError(
          'ERR_PAYLOAD_TOO_LARGE',
          `API response for source "${sourceId}" exceeds ${maxBytes} byte limit`,
          { sourceId },
        ),
      };
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              error: makeNodeError(
                'ERR_PAYLOAD_TOO_LARGE',
                `API response for source "${sourceId}" exceeds ${maxBytes} byte limit`,
                { sourceId },
              ),
            };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    return { text: Buffer.concat(chunks).toString('utf8') };
  }

  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return {
      error: makeNodeError(
        'ERR_PAYLOAD_TOO_LARGE',
        `API response for source "${sourceId}" exceeds ${maxBytes} byte limit`,
        { sourceId },
      ),
    };
  }
  return { text };
}

export async function ingestApiSource(
  config: CustomSourceConfig,
  options: NodeApiIngestOptions = {},
): Promise<ParseResult> {
  if (config.enabled === false) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [],
        warnings: [],
        unpricedModels: [],
      },
    };
  }
  if (config.input.kind !== 'api') {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_INVALID_SOURCE_KIND',
            `Source "${config.id}" is not an API source`,
            { sourceId: config.id },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const allowEnv = options.allowEnv ?? true;
  const allowPrivateNetworks = options.allowPrivateNetworks ?? true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const maxResponseBytes =
    options.maxResponseBytes ?? DEFAULT_MAX_API_RESPONSE_BYTES;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (!fetchFn) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError('ERR_FETCH_UNAVAILABLE', 'No fetch implementation available'),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const urlInterp = interpolateEnvString(config.input.url, allowEnv);
  if (urlInterp.error || !urlInterp.value) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          urlInterp.error ??
            makeNodeError('ERR_INVALID_URL', 'Failed to interpolate API URL'),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const headers: Record<string, string> = {};
  if (config.input.headers) {
    for (const [k, v] of Object.entries(config.input.headers)) {
      const interp = interpolateEnvString(v, allowEnv);
      if (interp.error || interp.value === undefined) {
        return {
          records: [],
          diagnostics: {
            parsedCount: 0,
            skippedCount: 0,
            duplicateCount: 0,
            errors: [interp.error!],
            warnings: [],
            unpricedModels: [],
          },
        };
      }
      headers[k] = interp.value;
    }
  }

  const baseQueryParams: Record<string, string> = {};
  if (config.input.queryParams) {
    for (const [k, v] of Object.entries(config.input.queryParams)) {
      const interp = interpolateEnvString(v, allowEnv);
      if (interp.error || interp.value === undefined) {
        return {
          records: [],
          diagnostics: {
            parsedCount: 0,
            skippedCount: 0,
            duplicateCount: 0,
            errors: [interp.error!],
            warnings: [],
            unpricedModels: [],
          },
        };
      }
      baseQueryParams[k] = interp.value;
    }
  }

  const auth = config.input.auth;
  if (auth && auth.mode !== 'none') {
    const tokenInterp = interpolateEnvString(auth.token, allowEnv);
    if (tokenInterp.error || tokenInterp.value === undefined) {
      return {
        records: [],
        diagnostics: {
          parsedCount: 0,
          skippedCount: 0,
          duplicateCount: 0,
          errors: [tokenInterp.error!],
          warnings: [],
          unpricedModels: [],
        },
      };
    }
    if (auth.mode === 'bearer') {
      headers.Authorization = `Bearer ${tokenInterp.value}`;
    } else if (auth.mode === 'header') {
      headers[auth.headerName] = tokenInterp.value;
    } else if (auth.mode === 'query') {
      baseQueryParams[auth.paramName] = tokenInterp.value;
    }
  }

  let bodyStr: string | undefined;
  if (config.input.body !== undefined) {
    const bodyInterp = interpolateUnknown(config.input.body, allowEnv);
    if (bodyInterp.error) {
      return {
        records: [],
        diagnostics: {
          parsedCount: 0,
          skippedCount: 0,
          duplicateCount: 0,
          errors: [bodyInterp.error],
          warnings: [],
          unpricedModels: [],
        },
      };
    }
    bodyStr =
      typeof bodyInterp.value === 'string'
        ? bodyInterp.value
        : JSON.stringify(bodyInterp.value);
    if (!headers['Content-Type'] && !headers['content-type']) {
      headers['Content-Type'] = 'application/json';
    }
  }

  const pagination = config.input.pagination ?? { mode: 'none' };
  const rawMaxPages =
    pagination.mode === 'none' ? 1 : (pagination.maxPages ?? 50);
  const maxPages = Math.min(
    Math.max(1, Math.trunc(rawMaxPages)),
    MAX_PAGINATION_PAGES,
  );

  const method = config.input.method ?? 'GET';
  const allRecords: UsageRecord[] = [];
  const allDiags: IngestionDiagnostic[] = [];

  let pageNum = pagination.mode === 'page' ? (pagination.startPage ?? 1) : 1;
  let offsetVal = 0;
  let cursorVal: string | undefined;
  let nextAbsoluteUrl: string | undefined;
  let initialOrigin: string | undefined;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    let requestUrl: URL;
    try {
      if (nextAbsoluteUrl) {
        requestUrl = new URL(nextAbsoluteUrl);
        if (auth?.mode === 'query') {
          const tInterp = interpolateEnvString(auth.token, allowEnv);
          if (tInterp.value !== undefined && !requestUrl.searchParams.has(auth.paramName)) {
            requestUrl.searchParams.set(auth.paramName, tInterp.value);
          }
        }
      } else {
        requestUrl = new URL(urlInterp.value);
        for (const [k, v] of Object.entries(baseQueryParams)) {
          requestUrl.searchParams.set(k, v);
        }
        if (pagination.mode === 'cursor' && cursorVal) {
          requestUrl.searchParams.set(
            pagination.cursorParam ?? 'cursor',
            cursorVal,
          );
        } else if (pagination.mode === 'page') {
          requestUrl.searchParams.set(
            pagination.pageParam ?? 'page',
            String(pageNum),
          );
          if (pagination.limit !== undefined) {
            requestUrl.searchParams.set(
              pagination.limitParam ?? 'limit',
              String(pagination.limit),
            );
          }
        } else if (pagination.mode === 'offset') {
          requestUrl.searchParams.set(
            pagination.offsetParam ?? 'offset',
            String(offsetVal),
          );
          if (pagination.limit !== undefined) {
            requestUrl.searchParams.set(
              pagination.limitParam ?? 'limit',
              String(pagination.limit),
            );
          }
        }
      }
    } catch {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_INVALID_URL',
            `Invalid API URL for source "${config.id}": ${urlInterp.value}`,
            { sourceId: config.id },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    if (!initialOrigin) {
      initialOrigin = requestUrl.origin;
    }

    const urlErr = await validateSafeApiUrl(
      requestUrl,
      allowPrivateNetworks,
      config.id,
    );
    if (urlErr) {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [urlErr],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    let response: Response;
    try {
      let currentUrl = requestUrl;
      let currentHeaders = headers;
      const maxRedirects = 5;
      let hop = 0;
      while (true) {
        const init: RequestInit = {
          method,
          headers: currentHeaders,
          body: method === 'POST' ? bodyStr : undefined,
          signal: AbortSignal.timeout(timeoutMs),
          ...(allowPrivateNetworks ? {} : { redirect: 'manual' }),
        };
        response = await fetchFn(currentUrl.toString(), init);
        if (
          !allowPrivateNetworks &&
          response.status >= 300 &&
          response.status < 400
        ) {
          const loc = response.headers?.get?.('location');
          if (!loc || hop >= maxRedirects) {
            break;
          }
          hop++;
          const nextRedirectUrl = new URL(loc, currentUrl);
          const redirectErr = await validateSafeApiUrl(
            nextRedirectUrl,
            false,
            config.id,
          );
          if (redirectErr) {
            allDiags.push({
              parsedCount: 0,
              skippedCount: 0,
              duplicateCount: 0,
              errors: [redirectErr],
              warnings: [],
              unpricedModels: [],
            });
            response = undefined as unknown as Response;
            break;
          }
          if (nextRedirectUrl.origin !== currentUrl.origin) {
            const stripped: Record<string, string> = {};
            for (const [k, v] of Object.entries(currentHeaders)) {
              if (!/^(authorization|cookie|x-api-key|x-auth-token)$/i.test(k)) {
                stripped[k] = v;
              }
            }
            currentHeaders = stripped;
          }
          currentUrl = nextRedirectUrl;
          continue;
        }
        break;
      }
      if (!response) {
        break;
      }
    } catch (err) {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_API_NETWORK_ERROR',
            `Network error fetching source "${config.id}": ${(err as Error).message}`,
            { sourceId: config.id },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    if (!response.ok) {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_API_HTTP_ERROR',
            `API request for source "${config.id}" failed with HTTP ${response.status}`,
            { sourceId: config.id, status: response.status },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    const bodyRead = await readResponseTextWithLimit(
      response,
      maxResponseBytes,
      config.id,
    );
    if (bodyRead.error || bodyRead.text === undefined) {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          bodyRead.error ??
            makeNodeError(
              'ERR_INVALID_JSON',
              `Failed to read response body from API source "${config.id}"`,
              { sourceId: config.id },
            ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(bodyRead.text);
    } catch {
      allDiags.push({
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_INVALID_JSON',
            `Invalid JSON response from API source "${config.id}"`,
            { sourceId: config.id },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      });
      break;
    }

    const effectiveConfig = applyApiPreset(
      {
        ...config,
        sourceType: config.sourceType ?? 'api',
      },
      payload,
    );
    const parsedPage = parseWithSourceConfig(payload, effectiveConfig);
    allRecords.push(...parsedPage.records);
    allDiags.push(parsedPage.diagnostics);

    if (pagination.mode === 'none') {
      break;
    }

    if (pagination.mode === 'cursor') {
      const hasMore = pagination.hasMorePath
        ? Boolean(getByPath(payload, pagination.hasMorePath))
        : true;
      const nextCursor = getByPath(payload, pagination.cursorPath);
      if (!hasMore || typeof nextCursor !== 'string' || !nextCursor) {
        break;
      }
      cursorVal = nextCursor;
      continue;
    }

    if (pagination.mode === 'next-url') {
      const rawNext = getByPath(payload, pagination.nextUrlPath);
      if (typeof rawNext !== 'string' || !rawNext.trim()) {
        break;
      }
      const parsedNext = new URL(rawNext, requestUrl);
      if (
        (parsedNext.protocol !== 'http:' && parsedNext.protocol !== 'https:') ||
        parsedNext.origin !== initialOrigin
      ) {
        allDiags.push({
          parsedCount: 0,
          skippedCount: 0,
          duplicateCount: 0,
          errors: [
            makeNodeError(
              'ERR_UNSAFE_URL',
              `Cross-origin or unsafe next-url pagination target "${parsedNext.toString()}" blocked for source "${config.id}"`,
              { sourceId: config.id },
            ),
          ],
          warnings: [],
          unpricedModels: [],
        });
        break;
      }
      nextAbsoluteUrl = parsedNext.toString();
      continue;
    }

    if (pagination.mode === 'page') {
      const rawItems = effectiveConfig.extract?.recordsPath
        ? getByPath(payload, effectiveConfig.extract.recordsPath)
        : Array.isArray(payload)
          ? payload
          : [];
      const itemCount = Array.isArray(rawItems) ? rawItems.length : 0;
      const hasMore = pagination.hasMorePath
        ? Boolean(getByPath(payload, pagination.hasMorePath))
        : pagination.limit !== undefined
          ? itemCount >= pagination.limit
          : itemCount > 0;
      if (!hasMore || itemCount === 0) {
        break;
      }
      pageNum++;
      continue;
    }

    if (pagination.mode === 'offset') {
      const rawItems = effectiveConfig.extract?.recordsPath
        ? getByPath(payload, effectiveConfig.extract.recordsPath)
        : Array.isArray(payload)
          ? payload
          : [];
      const itemCount = Array.isArray(rawItems) ? rawItems.length : 0;
      if (itemCount === 0) break;
      offsetVal += itemCount;
      if (pagination.hasMorePath && !getByPath(payload, pagination.hasMorePath)) {
        break;
      }
      if (pagination.totalPath) {
        const total = Number(getByPath(payload, pagination.totalPath));
        if (Number.isFinite(total) && offsetVal >= total) {
          break;
        }
      }
      if (
        !pagination.hasMorePath &&
        !pagination.totalPath &&
        pagination.limit !== undefined &&
        itemCount < pagination.limit
      ) {
        break;
      }
    }
  }

  return mergeDiagnostics(allRecords, allDiags);
}

export async function ingestSource(
  config: CustomSourceConfig,
  options: NodeSourceIngestOptions = {},
): Promise<ParseResult> {
  if (config.enabled === false) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  if (config.input.kind === 'api') {
    return ingestApiSource(config, {
      fetchImpl: options.fetchImpl,
      allowEnv: options.allowEnv,
      allowPrivateNetworks: options.allowPrivateNetworks,
      timeoutMs: options.timeoutMs,
      maxResponseBytes: options.maxResponseBytes,
    });
  }

  if (options.allowLocalPaths === false) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_REMOTE_SOURCE_FORBIDDEN',
            `Local filesystem source "${config.id}" is forbidden in remote config mode`,
            { sourceId: config.id },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const resolved = expandAndResolvePath(config.input.path, {
    baseDir: options.baseDir,
    allowEnv: options.allowEnv,
  });
  if (resolved.error || !resolved.path) {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          resolved.error ??
            makeNodeError(
              'ERR_SOURCE_INPUT_NOT_FOUND',
              `Invalid path for source "${config.id}"`,
              { sourceId: config.id },
            ),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(resolved.path);
  } catch {
    return {
      records: [],
      diagnostics: {
        parsedCount: 0,
        skippedCount: 0,
        duplicateCount: 0,
        errors: [
          makeNodeError(
            'ERR_SOURCE_INPUT_NOT_FOUND',
            `Source input path not found for "${config.id}": ${resolved.path}`,
            { sourceId: config.id, path: resolved.path },
          ),
        ],
        warnings: [],
        unpricedModels: [],
      },
    };
  }

  const files =
    config.input.kind === 'directory'
      ? await collectFiles(resolved.path, {
          pattern: config.input.pattern ?? '**/*',
          recursive: config.input.recursive ?? true,
        })
      : stat.isDirectory()
        ? await collectFiles(resolved.path, {
            pattern: '**/*',
            recursive: true,
          })
        : [resolved.path];

  const parsedFiles = await mapWithConcurrency(files, 8, async (file) => {
    try {
      const content = await fs.readFile(file, 'utf8');
      return parseWithSourceConfig(content, config, { filePath: file });
    } catch (err) {
      return {
        records: [],
        diagnostics: {
          parsedCount: 0,
          skippedCount: 0,
          duplicateCount: 0,
          errors: [
            makeNodeError(
              'ERR_FILE_READ_FAILED',
              `Failed to read source file "${file}": ${(err as Error).message}`,
              { sourceId: config.id, path: file },
            ),
          ],
          warnings: [],
          unpricedModels: [],
        },
      };
    }
  });

  const allRecords: UsageRecord[] = [];
  const allDiags: IngestionDiagnostic[] = [];

  for (const res of parsedFiles) {
    allRecords.push(...res.records);
    allDiags.push(res.diagnostics);
  }

  return mergeDiagnostics(allRecords, allDiags);
}

export interface DiscoveredLocalSource {
  source: CustomSourceConfig;
  resolvedPath: string;
  exists: boolean;
  fileCount: number;
}

export async function discoverLocalSources(options?: {
  homeDir?: string;
  includeMissing?: boolean;
}): Promise<DiscoveredLocalSource[]> {
  const homeDir = options?.homeDir ?? os.homedir();
  const includeMissing = options?.includeMissing ?? false;
  const results: DiscoveredLocalSource[] = [];

  for (const candidate of BUILTIN_AGENTIC_APPS) {
    const resolvedPath = path.join(homeDir, ...candidate.relSegments);
    let exists = false;
    let fileCount = 0;

    try {
      const stat = await fs.stat(resolvedPath);
      if (stat.isDirectory()) {
        exists = true;
        const matchedFiles = await collectFiles(resolvedPath, {
          pattern: candidate.pattern,
          recursive: true,
        });
        fileCount = matchedFiles.length;
      }
    } catch {
      exists = false;
    }

    if (!exists && !includeMissing) {
      continue;
    }

    results.push({
      source: structuredClone(candidate.source),
      resolvedPath,
      exists,
      fileCount,
    });
  }

  return results;
}

export function buildDiscoveredSourcesConfig(
  discovered: DiscoveredLocalSource[],
): SourcesConfigFile {
  return {
    version: 1,
    sources: discovered.filter((d) => d.exists).map((d) => d.source),
  };
}
