import type {
  CustomSourceConfig,
  StructuredError,
  TokenBreakdown,
  UsageRecord,
} from './types.js';

export const REDACTED_VALUE = '***REDACTED***';

const ENV_PLACEHOLDER_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const SENSITIVE_KEY_RE =
  /(authorization|api[-_]?key|apikey|auth[-_]?token|access[-_]?token|refresh[-_]?token|secret|password|passwd|cookie|token|credential|private[-_]?key)/i;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const textEncoder = new TextEncoder();

export function fnv1a64Hex(input: string): string {
  const bytes = textEncoder.encode(input);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export function computeDeterministicRecordId(params: {
  sourceId: string;
  rawRecordId?: string;
  timestamp: string;
  model: string;
  sessionId?: string;
  provider: string;
  tokens: TokenBreakdown;
  costOverrideUsd?: number;
}): string {
  const raw = params.rawRecordId?.trim();
  if (raw) {
    return `${params.sourceId}:${raw}`;
  }
  const canonical = [
    params.sourceId,
    params.timestamp,
    params.model,
    params.sessionId ?? '',
    params.provider,
    String(params.tokens.input),
    String(params.tokens.output),
    String(params.tokens.cacheRead),
    String(params.tokens.cacheWrite),
    String(params.tokens.reasoning),
    String(params.tokens.total),
    params.costOverrideUsd !== undefined ? String(params.costOverrideUsd) : '',
  ].join('|');
  return fnv1a64Hex(canonical);
}

export function deduplicateUsageRecords(records: UsageRecord[]): {
  records: UsageRecord[];
  duplicateCount: number;
} {
  const seen = new Set<string>();
  const unique: UsageRecord[] = [];
  let duplicateCount = 0;
  for (const record of records) {
    if (seen.has(record.id)) {
      duplicateCount++;
      continue;
    }
    seen.add(record.id);
    unique.push(record);
  }
  return { records: unique, duplicateCount };
}

export function toIsoUtc(
  value: unknown,
  format: 'iso' | 'unix-s' | 'unix-ms' | 'auto' = 'auto',
): string | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : undefined;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return undefined;
    const ms =
      format === 'unix-s'
        ? value * 1000
        : format === 'unix-ms'
          ? value
          : value < 1e12
            ? value * 1000
            : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0) return undefined;
      const ms =
        format === 'unix-s'
          ? num * 1000
          : format === 'unix-ms'
            ? num
            : num < 1e12
              ? num * 1000
              : num;
      const d = new Date(ms);
      return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
    }
    if (format === 'unix-s' || format === 'unix-ms') {
      return undefined;
    }
    // Date-only YYYY-MM-DD -> UTC midnight
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      const d = new Date(`${trimmed}T00:00:00.000Z`);
      return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
    }
    const d = new Date(trimmed);
    return Number.isFinite(d.getTime()) ? d.toISOString() : undefined;
  }
  return undefined;
}

export function parseTokenCount(
  value: unknown,
  defaultValue = 0,
): number | null {
  if (value === undefined || value === null || value === '') {
    return defaultValue;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return defaultValue;
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) {
      return null;
    }
    return Math.trunc(num);
  }
  return null;
}

export function parseOptionalCostUsd(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim().replace(/^\$/, ''))
        : Number.NaN;
  if (!Number.isFinite(num) || num < 0) {
    return null;
  }
  return num;
}

export function hasGlobWildcard(pattern: string): boolean {
  return pattern.includes('*') || pattern.includes('?');
}

export function matchGlob(
  pattern: string,
  value: string,
  caseSensitive = false,
): boolean {
  const p = caseSensitive ? pattern : pattern.toLowerCase();
  const v = caseSensitive ? value : value.toLowerCase();
  let pi = 0;
  let vi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (vi < v.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === v[vi])) {
      pi++;
      vi++;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = vi;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      vi = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === '*') {
    pi++;
  }

  return pi === p.length;
}

export function normalizeModelName(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : 'unknown';
}

export function stripProviderPrefix(model: string): string {
  const idx = model.indexOf('/');
  if (idx > 0 && idx < model.length - 1) {
    return model.slice(idx + 1);
  }
  return model;
}

export function inferProviderFromModel(model: string): string {
  const lower = model.toLowerCase();
  if (lower.includes('/')) {
    const prefix = lower.split('/')[0];
    if (
      prefix === 'anthropic' ||
      prefix === 'openai' ||
      prefix === 'google' ||
      prefix === 'deepseek' ||
      prefix === 'mistralai' ||
      prefix === 'mistral' ||
      prefix === 'meta-llama' ||
      prefix === 'meta' ||
      prefix === 'qwen' ||
      prefix === 'x-ai' ||
      prefix === 'cohere'
    ) {
      return prefix === 'mistralai'
        ? 'mistral'
        : prefix === 'meta-llama'
          ? 'meta'
          : prefix;
    }
  }
  if (lower.startsWith('claude')) return 'anthropic';
  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4') ||
    lower.startsWith('codex')
  ) {
    return 'openai';
  }
  if (lower.startsWith('gemini') || lower.startsWith('gemma')) return 'google';
  if (lower.startsWith('deepseek')) return 'deepseek';
  if (
    lower.startsWith('mistral') ||
    lower.startsWith('codestral') ||
    lower.startsWith('pixtral') ||
    lower.startsWith('ministral')
  ) {
    return 'mistral';
  }
  if (lower.startsWith('llama')) return 'meta';
  if (lower.startsWith('qwen')) return 'qwen';
  if (lower.startsWith('grok')) return 'x-ai';
  if (lower.startsWith('command')) return 'cohere';
  return 'unknown';
}

export function getByPath(obj: unknown, path: string): unknown {
  if (obj === null || obj === undefined || !path) return undefined;
  if (typeof obj === 'object' && !Array.isArray(obj)) {
    const rec = obj as Record<string, unknown>;
    if (
      !FORBIDDEN_OBJECT_KEYS.has(path) &&
      Object.prototype.hasOwnProperty.call(rec, path)
    ) {
      return rec[path];
    }
  }
  let normalized = path.trim();
  if (normalized.startsWith('$.')) {
    normalized = normalized.slice(2);
  } else if (normalized === '$') {
    return obj;
  }

  const segments: Array<string | number> = [];
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '.') {
      i++;
      continue;
    }
    if (ch === '[') {
      const close = normalized.indexOf(']', i + 1);
      if (close === -1) {
        return undefined;
      }
      const inner = normalized.slice(i + 1, close).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        segments.push(inner.slice(1, -1));
      } else if (/^\d+$/.test(inner)) {
        segments.push(Number(inner));
      } else {
        segments.push(inner);
      }
      i = close + 1;
      continue;
    }
    let end = i;
    while (
      end < normalized.length &&
      normalized[end] !== '.' &&
      normalized[end] !== '['
    ) {
      end++;
    }
    segments.push(normalized.slice(i, end));
    i = end;
  }

  let current: unknown = obj;
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof seg === 'number') {
      if (!Array.isArray(current) || seg < 0 || seg >= current.length) {
        return undefined;
      }
      current = current[seg];
    } else {
      if (
        typeof current !== 'object' ||
        FORBIDDEN_OBJECT_KEYS.has(seg) ||
        !Object.prototype.hasOwnProperty.call(current, seg)
      ) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[seg];
    }
  }
  return current;
}

export function getFirstByPaths(
  obj: unknown,
  paths: string | string[] | undefined,
): unknown {
  if (!paths) return undefined;
  const list = Array.isArray(paths) ? paths : [paths];
  for (const path of list) {
    const val = getByPath(obj, path);
    if (val !== undefined && val !== null && val !== '') {
      return val;
    }
  }
  return undefined;
}

function maskSecretValue(value: string): string {
  if (!value) return value;
  if (ENV_PLACEHOLDER_RE.test(value.trim())) {
    return value;
  }
  // Preserve "Bearer ${ENV_VAR}" or "Basic ${ENV_VAR}"
  const authSchemeMatch = /^(Bearer|Basic)\s+(.+)$/i.exec(value.trim());
  if (authSchemeMatch && ENV_PLACEHOLDER_RE.test(authSchemeMatch[2].trim())) {
    return value;
  }
  return REDACTED_VALUE;
}

function isAuthSchemeValue(value: string): boolean {
  return /^(Bearer|Basic)\s+\S+/i.test(value.trim());
}

function redactBodyUnknown(value: unknown, insideSensitiveKey = false): unknown {
  if (typeof value === 'string') {
    if (insideSensitiveKey || isAuthSchemeValue(value)) {
      return maskSecretValue(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactBodyUnknown(item, insideSensitiveKey));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_OBJECT_KEYS.has(k)) continue;
      const sensitive = insideSensitiveKey || SENSITIVE_KEY_RE.test(k);
      out[k] = redactBodyUnknown(v, sensitive);
    }
    return out;
  }
  return value;
}

function redactUrlCredentials(rawUrl: string): string {
  let result = rawUrl;
  // Mask userinfo if present (e.g., https://user:secret@host/path)
  result = result.replace(
    /^([a-zA-Z][a-zA-Z\d+\-.]*:\/\/)([^/@]+)@/,
    (_m, scheme: string, userInfo: string) => {
      const colonIdx = userInfo.indexOf(':');
      if (colonIdx === -1) {
        return ENV_PLACEHOLDER_RE.test(userInfo)
          ? `${scheme}${userInfo}@`
          : `${scheme}${REDACTED_VALUE}@`;
      }
      const user = userInfo.slice(0, colonIdx);
      const pass = userInfo.slice(colonIdx + 1);
      const maskedPass = ENV_PLACEHOLDER_RE.test(pass) ? pass : REDACTED_VALUE;
      return `${scheme}${user}:${maskedPass}@`;
    },
  );
  // Mask sensitive query params in URL string without breaking ${ENV_VAR}
  const qIndex = result.indexOf('?');
  if (qIndex !== -1) {
    const base = result.slice(0, qIndex);
    const query = result.slice(qIndex + 1);
    const maskedParts = query.split('&').map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx === -1) return part;
      const key = part.slice(0, eqIdx);
      const val = part.slice(eqIdx + 1);
      if (SENSITIVE_KEY_RE.test(decodeSafe(key))) {
        return `${key}=${maskSecretValue(decodeSafe(val))}`;
      }
      return part;
    });
    result = `${base}?${maskedParts.join('&')}`;
  }
  return result;
}

function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function redactSourceConfig(
  config: CustomSourceConfig,
): CustomSourceConfig {
  const cloned = structuredClone(config);
  if (cloned.input.kind === 'api') {
    cloned.input.url = redactUrlCredentials(cloned.input.url);
    if (cloned.input.auth && cloned.input.auth.mode !== 'none') {
      cloned.input.auth = {
        ...cloned.input.auth,
        token: maskSecretValue(cloned.input.auth.token),
      };
    }
    if (cloned.input.headers) {
      const nextHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(cloned.input.headers)) {
        nextHeaders[k] =
          SENSITIVE_KEY_RE.test(k) || isAuthSchemeValue(v)
            ? maskSecretValue(v)
            : v;
      }
      cloned.input.headers = nextHeaders;
    }
    if (cloned.input.queryParams) {
      const nextParams: Record<string, string> = {};
      for (const [k, v] of Object.entries(cloned.input.queryParams)) {
        nextParams[k] =
          SENSITIVE_KEY_RE.test(k) || isAuthSchemeValue(v)
            ? maskSecretValue(v)
            : v;
      }
      cloned.input.queryParams = nextParams;
    }
    if (cloned.input.body !== undefined) {
      cloned.input.body = redactBodyUnknown(cloned.input.body);
    }
  }
  return cloned;
}

export function makeError(
  code: string,
  message: string,
  params?: Record<string, string | number>,
): StructuredError {
  return params ? { code, params, message } : { code, message };
}
