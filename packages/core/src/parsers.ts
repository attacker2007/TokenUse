import type {
  BuiltinFormat,
  CustomSourceConfig,
  IngestionDiagnostic,
  ParseResult,
  ParseUsageOptions,
  SourceType,
  StructuredError,
  TokenBreakdown,
  UsageRecord,
} from './types.js';
import {
  computeDeterministicRecordId,
  deduplicateUsageRecords,
  getByPath,
  getFirstByPaths,
  inferProviderFromModel,
  makeError,
  normalizeModelName,
  parseOptionalCostUsd,
  parseTokenCount,
  toIsoUtc,
} from './utils.js';

function emptyDiagnostics(): IngestionDiagnostic {
  return {
    parsedCount: 0,
    skippedCount: 0,
    duplicateCount: 0,
    errors: [],
    warnings: [],
    unpricedModels: [],
  };
}

function finalizeResult(
  rawRecords: UsageRecord[],
  diagnostics: IngestionDiagnostic,
): ParseResult {
  const deduped = deduplicateUsageRecords(rawRecords);
  diagnostics.parsedCount = deduped.records.length;
  diagnostics.duplicateCount = deduped.duplicateCount;
  return {
    records: deduped.records,
    diagnostics,
  };
}

export function parseCsv(
  content: string,
  delimiter = ',',
): { headers: string[]; rows: Record<string, string>[]; error?: StructuredError } {
  const cleaned = content.replace(/^\uFEFF/, '');
  if (!cleaned.trim()) {
    return { headers: [], rows: [] };
  }
  const delim = delimiter || ',';
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }

    if (ch === delim) {
      row.push(field);
      field = '';
      i++;
      continue;
    }

    if (ch === '\r') {
      if (cleaned[i + 1] === '\n') {
        i++;
      }
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        records.push(row);
      }
      row = [];
      i++;
      continue;
    }

    if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        records.push(row);
      }
      row = [];
      i++;
      continue;
    }

    field += ch;
    i++;
  }

  if (inQuotes) {
    return {
      headers: [],
      rows: [],
      error: makeError('ERR_INVALID_CSV', 'Unclosed quoted field in CSV input'),
    };
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = records[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];
  for (let r = 1; r < records.length; r++) {
    const cells = records[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c];
      if (
        !header ||
        header === '__proto__' ||
        header === 'constructor' ||
        header === 'prototype'
      ) {
        continue;
      }
      Object.defineProperty(obj, header, {
        value: cells[c] ?? '',
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    rows.push(obj);
  }
  return { headers, rows };
}

function buildTokens(params: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total?: number;
  inputIncludesCacheRead?: boolean;
  outputIncludesReasoning?: boolean;
}): TokenBreakdown {
  let input = params.input;
  let output = params.output;
  const cacheRead = params.cacheRead;
  const cacheWrite = params.cacheWrite;
  const reasoning = params.reasoning;

  if (params.inputIncludesCacheRead && cacheRead > 0) {
    input = Math.max(0, input - cacheRead);
  }
  if (params.outputIncludesReasoning && reasoning > 0) {
    output = Math.max(0, output - reasoning);
  }

  const componentSum = input + output + cacheRead + cacheWrite + reasoning;
  const total =
    params.total !== undefined && params.total > componentSum
      ? params.total
      : componentSum;

  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total,
  };
}

const ANTIGRAVITY_TRANSCRIPT_PATH_RE =
  /[\\/]brain[\\/]([^\\/]+)[\\/]\.system_generated[\\/]logs[\\/]transcript(?:_full)?\.jsonl$/i;

function extractAntigravitySessionIdFromPath(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const match = ANTIGRAVITY_TRANSCRIPT_PATH_RE.exec(filePath);
  return match?.[1]?.trim() || undefined;
}

function extractBasenameSessionId(filePath?: string): string | undefined {
  if (!filePath) return undefined;
  const normalized = filePath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const stripped = base.replace(/\.jsonl$/i, '').trim();
  return stripped.length > 0 ? stripped : undefined;
}

function detectFormat(content: string, filePath?: string): Exclude<BuiltinFormat, 'auto'> {
  const lowerPath = filePath?.toLowerCase() ?? '';
  if (lowerPath.endsWith('.csv')) return 'csv';
  if (
    /(?:^|[\\/])brain[\\/][^\\/]+[\\/]\.system_generated[\\/]logs[\\/]transcript(?:_full)?\.jsonl$/i.test(
      lowerPath,
    )
  ) {
    return 'antigravity';
  }
  if (/(?:^|[\\/])\.hermes[\\/]/i.test(lowerPath)) {
    return 'hermes';
  }

  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return 'json';

  const isJsonlExt =
    lowerPath.endsWith('.jsonl') || lowerPath.endsWith('.ndjson');

  if (!isJsonlExt && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    // Avoid parsing an entire multi-MB JSONL file just to detect it is not a single JSON doc
    let looksMultiLineJsonl = false;
    if (trimmed.startsWith('{')) {
      const firstNl = trimmed.indexOf('\n');
      if (firstNl !== -1) {
        const firstLine = trimmed.slice(0, firstNl).trim();
        if (firstLine.endsWith('}')) {
          try {
            JSON.parse(firstLine);
            if (trimmed.slice(firstNl + 1).trim().length > 0) {
              looksMultiLineJsonl = true;
            }
          } catch {
            // multi-line pretty JSON object
          }
        }
      }
    }

    if (!looksMultiLineJsonl) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const sample = Array.isArray(parsed)
          ? parsed[0]
          : typeof parsed === 'object' && parsed !== null
            ? (() => {
                const rec = parsed as Record<string, unknown>;
                for (const k of ['sessions', 'events', 'records', 'items', 'data']) {
                  if (Array.isArray(rec[k]) && rec[k].length > 0) {
                    return (rec[k] as unknown[])[0];
                  }
                }
                return parsed;
              })()
            : undefined;

        if (sample && typeof sample === 'object') {
          const s = sample as Record<string, unknown>;
          if (
            'usageMetadata' in s ||
            'promptTokenCount' in s ||
            'candidatesTokenCount' in s ||
            (typeof parsed === 'object' &&
              parsed !== null &&
              !Array.isArray(parsed) &&
              'sessions' in (parsed as Record<string, unknown>))
          ) {
            return 'antigravity';
          }
          if (
            s.type === 'event_msg' ||
            s.type === 'response.completed' ||
            s.type === 'session_meta' ||
            'last_token_usage' in s ||
            'total_token_usage' in s
          ) {
            return 'codex';
          }
          if (
            typeof s.message === 'object' &&
            s.message !== null &&
            'usage' in (s.message as Record<string, unknown>)
          ) {
            return 'claude';
          }
        }
        return 'json';
      } catch {
        // Fall through to JSONL detection
      }
    }
  }

  let firstNonEmpty: string | undefined;
  let inspected = 0;
  let pos = 0;
  while (pos < trimmed.length && inspected < 500) {
    let nl = trimmed.indexOf('\n', pos);
    if (nl === -1) nl = trimmed.length;
    const line = trimmed.slice(pos, nl).trim();
    pos = nl + 1;
    if (!line) continue;
    if (firstNonEmpty === undefined) {
      firstNonEmpty = line;
      if (!firstNonEmpty.startsWith('{')) break;
    }
    inspected++;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (
        obj.type === 'event_msg' ||
        obj.type === 'session_meta' ||
        obj.type === 'turn_context' ||
        obj.type === 'response.completed' ||
        'last_token_usage' in obj ||
        'total_token_usage' in obj
      ) {
        return 'codex';
      }
      if (
        (typeof obj.message === 'object' &&
          obj.message !== null &&
          'usage' in (obj.message as Record<string, unknown>)) ||
        'cache_read_input_tokens' in obj ||
        'cache_creation_input_tokens' in obj ||
        (obj.type === 'assistant' && 'message' in obj) ||
        obj.type === 'file-history-snapshot' ||
        (typeof obj.parentUuid === 'string' && typeof obj.sessionId === 'string')
      ) {
        return 'claude';
      }
      if (
        'usageMetadata' in obj ||
        'promptTokenCount' in obj ||
        'candidatesTokenCount' in obj ||
        ('step_index' in obj &&
          (obj.type === 'PLANNER_RESPONSE' ||
            obj.type === 'USER_INPUT' ||
            obj.type === 'SYSTEM_MESSAGE' ||
            obj.type === 'GENERIC'))
      ) {
        return 'antigravity';
      }
    } catch {
      // inspect next line
    }
  }
  if (firstNonEmpty && firstNonEmpty.startsWith('{')) {
    return 'jsonl';
  }

  if (lowerPath.endsWith('.jsonl') || lowerPath.endsWith('.ndjson')) {
    return 'jsonl';
  }
  return 'csv';
}

function parseJsonLines(
  content: string,
  diagnostics: IngestionDiagnostic,
  fastSkipFn?: (trimmedLine: string) => boolean,
): Array<{ lineNumber: number; data: Record<string, unknown> }> {
  const cleaned = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const items: Array<{ lineNumber: number; data: Record<string, unknown> }> = [];
  let pos = 0;
  let lineNumber = 0;

  while (pos < cleaned.length) {
    let nl = cleaned.indexOf('\n', pos);
    if (nl === -1) nl = cleaned.length;
    const rawLine = cleaned.slice(pos, nl);
    pos = nl + 1;
    lineNumber++;

    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (
      fastSkipFn &&
      trimmed.startsWith('{') &&
      trimmed.endsWith('}') &&
      fastSkipFn(trimmed)
    ) {
      diagnostics.skippedCount++;
      continue;
    }

    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        items.push({ lineNumber, data: parsed as Record<string, unknown> });
      } else {
        diagnostics.skippedCount++;
        diagnostics.warnings.push(
          makeError(
            'ERR_INVALID_RECORD',
            `Line ${lineNumber} is not a JSON object`,
            { line: lineNumber },
          ),
        );
      }
    } catch {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError(
          'ERR_MALFORMED_JSONL_LINE',
          `Malformed JSON on line ${lineNumber}`,
          { line: lineNumber },
        ),
      );
    }
  }
  return items;
}

const ANTIGRAVITY_LINE_MARKERS = [
  '"input_tokens"',
  '"output_tokens"',
  '"cache_read_tokens"',
  '"usageMetadata"',
  '"usage"',
  '"tokens"',
  '"promptTokenCount"',
  '"candidatesTokenCount"',
  '"inputTokens"',
  '"outputTokens"',
  '"prompt_tokens"',
  '"completion_tokens"',
];

function shouldFastSkipAntigravityLine(trimmedLine: string): boolean {
  for (let i = 0; i < ANTIGRAVITY_LINE_MARKERS.length; i++) {
    if (trimmedLine.includes(ANTIGRAVITY_LINE_MARKERS[i])) {
      return false;
    }
  }
  return true;
}

function shouldFastSkipClaudeLine(trimmedLine: string): boolean {
  return !trimmedLine.includes('"usage"');
}

const CODEX_LINE_MARKERS = [
  'token',
  'usage',
  'session_meta',
  'turn_context',
  'response.completed',
];

function shouldFastSkipCodexLine(trimmedLine: string): boolean {
  for (let i = 0; i < CODEX_LINE_MARKERS.length; i++) {
    if (trimmedLine.includes(CODEX_LINE_MARKERS[i])) {
      return false;
    }
  }
  return true;
}

function parseAntigravity(
  content: string,
  options: ParseUsageOptions,
): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const sourceId = options.sourceId ?? 'antigravity';
  const sourceType: SourceType = options.sourceType ?? 'antigravity';
  const pathSessionId = extractAntigravitySessionIdFromPath(options.filePath);

  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return finalizeResult(records, diagnostics);
  }

  let items: unknown[] = [];
  let rootSessionId: string | undefined;
  let rootProject: string | undefined;

  const lowerPath = options.filePath?.toLowerCase() ?? '';
  const preferJsonl =
    lowerPath.endsWith('.jsonl') ||
    lowerPath.endsWith('.ndjson') ||
    trimmed.startsWith('{"step_index":');

  if (!preferJsonl && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        items = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        rootSessionId =
          typeof rec.sessionId === 'string'
            ? rec.sessionId
            : typeof rec.session_id === 'string'
              ? rec.session_id
              : undefined;
        rootProject =
          typeof rec.project === 'string'
            ? rec.project
            : typeof rec.workspace === 'string'
              ? rec.workspace
              : undefined;
        const arr = rec.sessions ?? rec.events ?? rec.records ?? rec.items;
        if (Array.isArray(arr)) {
          items = arr;
        } else {
          items = [rec];
        }
      }
    } catch {
      items = parseJsonLines(
        trimmed,
        diagnostics,
        shouldFastSkipAntigravityLine,
      ).map((x) => x.data);
    }
  } else {
    items = parseJsonLines(
      trimmed,
      diagnostics,
      shouldFastSkipAntigravityLine,
    ).map((x) => x.data);
  }

  const flattenedItems: unknown[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      flattenedItems.push(item);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const nestedTurns = rec.turns ?? rec.messages ?? rec.events;
    if (
      Array.isArray(nestedTurns) &&
      !rec.usageMetadata &&
      !rec.usage &&
      !rec.tokens
    ) {
      const parentSessionId =
        typeof rec.sessionId === 'string'
          ? rec.sessionId
          : typeof rec.id === 'string'
            ? rec.id
            : rootSessionId;
      const parentProject =
        typeof rec.workspace === 'string'
          ? rec.workspace
          : typeof rec.project === 'string'
            ? rec.project
            : rootProject;
      const parentModel = rec.model ?? rec.modelVersion;
      const parentTimestamp = rec.timestamp ?? rec.createdAt ?? rec.time;

      for (const turn of nestedTurns) {
        if (turn && typeof turn === 'object' && !Array.isArray(turn)) {
          flattenedItems.push({
            sessionId: parentSessionId,
            project: parentProject,
            model: parentModel,
            timestamp: parentTimestamp,
            ...(turn as Record<string, unknown>),
          });
        }
      }
    } else {
      flattenedItems.push(item);
    }
  }

  for (let idx = 0; idx < flattenedItems.length; idx++) {
    const item = flattenedItems[idx];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      diagnostics.skippedCount++;
      continue;
    }
    const rec = item as Record<string, unknown>;

    const hasNestedUsageObj =
      (typeof rec.usageMetadata === 'object' && rec.usageMetadata !== null) ||
      (typeof rec.usage === 'object' && rec.usage !== null) ||
      (typeof rec.tokens === 'object' && rec.tokens !== null);

    const isTranscriptStep =
      typeof rec.step_index === 'number' && typeof rec.type === 'string';
    if (
      isTranscriptStep &&
      !hasNestedUsageObj &&
      getFirstByPaths(rec, [
        'promptTokenCount',
        'inputTokens',
        'input_tokens',
        'prompt_tokens',
        'candidatesTokenCount',
        'outputTokens',
        'output_tokens',
        'completion_tokens',
        'cachedContentTokenCount',
        'cacheReadTokens',
        'cache_read_tokens',
        'cached_tokens',
        'thoughtsTokenCount',
        'reasoningTokens',
        'reasoning_tokens',
        'totalTokenCount',
        'totalTokens',
        'total_tokens',
      ]) === undefined
    ) {
      diagnostics.skippedCount++;
      continue;
    }

    const usageObj =
      (rec.usageMetadata as Record<string, unknown> | undefined) ??
      (rec.usage as Record<string, unknown> | undefined) ??
      (rec.tokens as Record<string, unknown> | undefined) ??
      rec;

    const timestamp = toIsoUtc(
      getFirstByPaths(rec, ['timestamp', 'createdAt', 'created_at', 'time']),
    );
    if (!timestamp) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TIMESTAMP', 'Missing or invalid timestamp in Antigravity record', {
          index: idx,
        }),
      );
      continue;
    }

    const inputRaw = parseTokenCount(
      getFirstByPaths(usageObj, [
        'promptTokenCount',
        'inputTokens',
        'input_tokens',
        'prompt_tokens',
        'input',
      ]),
    );
    const outputRaw = parseTokenCount(
      getFirstByPaths(usageObj, [
        'candidatesTokenCount',
        'outputTokens',
        'output_tokens',
        'completion_tokens',
        'output',
      ]),
    );
    const cacheRead = parseTokenCount(
      getFirstByPaths(usageObj, [
        'cachedContentTokenCount',
        'cacheReadTokens',
        'cache_read_tokens',
        'cached_tokens',
        'cacheRead',
      ]),
    );
    const cacheWrite = parseTokenCount(
      getFirstByPaths(usageObj, [
        'cacheWriteTokens',
        'cache_write_tokens',
        'cacheWrite',
      ]),
    );
    const reasoning = parseTokenCount(
      getFirstByPaths(usageObj, [
        'thoughtsTokenCount',
        'reasoningTokens',
        'reasoning_tokens',
        'reasoning',
      ]),
    );
    const totalRaw = getFirstByPaths(usageObj, [
      'totalTokenCount',
      'totalTokens',
      'total_tokens',
      'total',
    ]);
    const totalParsed =
      totalRaw !== undefined ? parseTokenCount(totalRaw) : undefined;

    if (
      inputRaw === null ||
      outputRaw === null ||
      cacheRead === null ||
      cacheWrite === null ||
      reasoning === null ||
      totalParsed === null
    ) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TOKENS', 'Negative or non-numeric token count in Antigravity record', {
          index: idx,
        }),
      );
      continue;
    }

    // Prevent double counting when Gemini usageMetadata includes cachedContentTokenCount inside promptTokenCount
    let inputIncludesCacheRead = false;
    let outputIncludesReasoning = false;
    if (totalParsed !== undefined) {
      const rawSum = inputRaw + outputRaw + cacheRead + cacheWrite + reasoning;
      if (rawSum > totalParsed) {
        if (cacheRead > 0 && inputRaw >= cacheRead && rawSum - cacheRead === totalParsed) {
          inputIncludesCacheRead = true;
        }
        const afterCache = inputIncludesCacheRead ? rawSum - cacheRead : rawSum;
        if (
          afterCache > totalParsed &&
          reasoning > 0 &&
          outputRaw >= reasoning &&
          afterCache - reasoning === totalParsed
        ) {
          outputIncludesReasoning = true;
        }
      }
    }

    const tokens = buildTokens({
      input: inputRaw,
      output: outputRaw,
      cacheRead,
      cacheWrite,
      reasoning,
      total: totalParsed,
      inputIncludesCacheRead,
      outputIncludesReasoning,
    });

    const model = normalizeModelName(
      getFirstByPaths(rec, ['model', 'modelVersion', 'metadata.model']),
    );
    const inferredProvider = inferProviderFromModel(model);
    const provider =
      typeof rec.provider === 'string' && rec.provider.trim()
        ? rec.provider.trim()
        : options.provider ??
          (inferredProvider !== 'unknown' ? inferredProvider : 'google');
    const sessionIdVal = getFirstByPaths(rec, ['sessionId', 'session_id']);
    const sessionId =
      typeof sessionIdVal === 'string' && sessionIdVal.trim()
        ? sessionIdVal.trim()
        : rootSessionId ?? pathSessionId;
    const projectVal = getFirstByPaths(rec, ['workspace', 'project', 'cwd']);
    const project =
      typeof projectVal === 'string' && projectVal.trim()
        ? projectVal.trim()
        : rootProject;
    const accountVal = getFirstByPaths(rec, ['accountLabel', 'account', 'profile']);
    const accountLabel =
      typeof accountVal === 'string' && accountVal.trim()
        ? accountVal.trim()
        : undefined;
    const costOverride = parseOptionalCostUsd(
      getFirstByPaths(rec, ['costOverrideUsd', 'costUsd', 'cost_usd']),
    );
    if (costOverride === null) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_COST', 'Invalid cost override in Antigravity record', {
          index: idx,
        }),
      );
      continue;
    }

    const rawIdVal = getFirstByPaths(rec, ['eventId', 'recordId', 'id']);
    const rawRecordId =
      typeof rawIdVal === 'string'
        ? rawIdVal
        : typeof rec.step_index === 'number' && sessionId
          ? `${sessionId}:step:${rec.step_index}`
          : undefined;

    records.push({
      id: computeDeterministicRecordId({
        sourceId,
        rawRecordId,
        timestamp,
        model,
        sessionId,
        provider,
        tokens,
        costOverrideUsd: costOverride,
      }),
      timestamp,
      sourceId,
      sourceType,
      provider,
      model,
      accountLabel,
      sessionId,
      project,
      tokens,
      costOverrideUsd: costOverride,
      currency: 'USD',
    });
  }

  return finalizeResult(records, diagnostics);
}

function parseClaude(content: string, options: ParseUsageOptions): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const sourceId = options.sourceId ?? 'claude-code';
  const sourceType: SourceType = options.sourceType ?? 'claude';

  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return finalizeResult(records, diagnostics);
  }

  let items: Array<{ lineNumber: number; data: Record<string, unknown> }>;
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      items = Array.isArray(arr)
        ? arr
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((data, idx) => ({ lineNumber: idx + 1, data }))
        : [];
    } catch {
      items = parseJsonLines(trimmed, diagnostics, shouldFastSkipClaudeLine);
    }
  } else {
    items = parseJsonLines(trimmed, diagnostics, shouldFastSkipClaudeLine);
  }

  for (const { lineNumber, data } of items) {
    const msg =
      data.message && typeof data.message === 'object' && !Array.isArray(data.message)
        ? (data.message as Record<string, unknown>)
        : undefined;
    const usage =
      (msg?.usage as Record<string, unknown> | undefined) ??
      (data.usage as Record<string, unknown> | undefined);

    if (!usage || typeof usage !== 'object') {
      // Non-usage events (system, summary, user messages) are cleanly skipped
      diagnostics.skippedCount++;
      continue;
    }

    const timestamp = toIsoUtc(
      getFirstByPaths(data, ['timestamp', 'createdAt', 'created_at', 'time']),
    );
    if (!timestamp) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TIMESTAMP', `Missing or invalid timestamp on line ${lineNumber}`, {
          line: lineNumber,
        }),
      );
      continue;
    }

    const input = parseTokenCount(
      getFirstByPaths(usage, ['input_tokens', 'inputTokens', 'input']),
    );
    const output = parseTokenCount(
      getFirstByPaths(usage, ['output_tokens', 'outputTokens', 'output']),
    );
    const cacheRead = parseTokenCount(
      getFirstByPaths(usage, [
        'cache_read_input_tokens',
        'cache_read_tokens',
        'cacheReadTokens',
      ]),
    );
    const cacheWrite = parseTokenCount(
      getFirstByPaths(usage, [
        'cache_creation_input_tokens',
        'cache_write_tokens',
        'cacheWriteTokens',
      ]),
    );
    const reasoning = parseTokenCount(
      getFirstByPaths(usage, [
        'thinking_tokens',
        'reasoning_tokens',
        'reasoningTokens',
        'output_tokens_details.reasoning_tokens',
        'output_tokens_details.thinking_tokens',
      ]),
    );

    if (
      input === null ||
      output === null ||
      cacheRead === null ||
      cacheWrite === null ||
      reasoning === null
    ) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TOKENS', `Invalid token count on line ${lineNumber}`, {
          line: lineNumber,
        }),
      );
      continue;
    }

    const tokens = buildTokens({
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
    });

    const model = normalizeModelName(
      msg?.model ?? data.model ?? data.modelName,
    );
    if (model === '<synthetic>' && tokens.total === 0) {
      diagnostics.skippedCount++;
      continue;
    }
    const inferredProvider = inferProviderFromModel(model);
    const provider =
      typeof data.provider === 'string' && data.provider.trim()
        ? data.provider.trim()
        : options.provider ??
          (inferredProvider !== 'unknown' ? inferredProvider : 'anthropic');
    const sessionIdVal = getFirstByPaths(data, ['sessionId', 'session_id']);
    const sessionId =
      typeof sessionIdVal === 'string' && sessionIdVal.trim()
        ? sessionIdVal.trim()
        : extractBasenameSessionId(options.filePath);
    const projectVal = getFirstByPaths(data, ['cwd', 'project', 'workspace']);
    const project =
      typeof projectVal === 'string' && projectVal.trim()
        ? projectVal.trim()
        : undefined;
    const accountVal = getFirstByPaths(data, ['accountLabel', 'account']);
    const accountLabel =
      typeof accountVal === 'string' && accountVal.trim()
        ? accountVal.trim()
        : undefined;
    const rawIdVal = getFirstByPaths(data, ['uuid', 'id']) ?? msg?.id;
    const rawRecordId = typeof rawIdVal === 'string' ? rawIdVal : undefined;
    const costOverride = parseOptionalCostUsd(
      getFirstByPaths(data, ['costUsd', 'cost_usd']),
    );

    records.push({
      id: computeDeterministicRecordId({
        sourceId,
        rawRecordId,
        timestamp,
        model,
        sessionId,
        provider,
        tokens,
        costOverrideUsd: costOverride ?? undefined,
      }),
      timestamp,
      sourceId,
      sourceType,
      provider,
      model,
      accountLabel,
      sessionId,
      project,
      tokens,
      costOverrideUsd: costOverride ?? undefined,
      currency: 'USD',
    });
  }

  return finalizeResult(records, diagnostics);
}

interface CodexBaseline {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  total: number;
}

function parseCodex(content: string, options: ParseUsageOptions): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const sourceId = options.sourceId ?? 'codex-cli';
  const sourceType: SourceType = options.sourceType ?? 'codex';

  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return finalizeResult(records, diagnostics);
  }

  let items: Array<{ lineNumber: number; data: Record<string, unknown> }>;
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      items = Array.isArray(arr)
        ? arr
            .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
            .map((data, idx) => ({ lineNumber: idx + 1, data }))
        : [];
    } catch {
      items = parseJsonLines(trimmed, diagnostics, shouldFastSkipCodexLine);
    }
  } else {
    items = parseJsonLines(trimmed, diagnostics, shouldFastSkipCodexLine);
  }

  let activeSessionId: string | undefined;
  let activeProject: string | undefined;
  let activeModel: string | undefined;
  const cumulativeBaselines = new Map<string, CodexBaseline>();

  for (const { lineNumber, data } of items) {
    const topType = typeof data.type === 'string' ? data.type : undefined;
    const payload =
      data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
        ? (data.payload as Record<string, unknown>)
        : undefined;
    const payloadType =
      payload && typeof payload.type === 'string' ? payload.type : undefined;

    if (topType === 'session_meta') {
      const sid = getFirstByPaths(data, ['payload.id', 'session_id', 'sessionId', 'id']);
      if (typeof sid === 'string' && sid.trim()) activeSessionId = sid.trim();
      const cwd = getFirstByPaths(data, ['payload.cwd', 'cwd', 'project']);
      if (typeof cwd === 'string' && cwd.trim()) activeProject = cwd.trim();
      const mdl = getFirstByPaths(data, ['payload.model', 'model']);
      if (typeof mdl === 'string' && mdl.trim()) activeModel = mdl.trim();
      diagnostics.skippedCount++;
      continue;
    }

    if (topType === 'turn_context') {
      const cwd = getFirstByPaths(data, ['payload.cwd', 'cwd', 'project']);
      if (typeof cwd === 'string' && cwd.trim()) activeProject = cwd.trim();
      const mdl = getFirstByPaths(data, ['payload.model', 'model']);
      if (typeof mdl === 'string' && mdl.trim()) activeModel = mdl.trim();
      diagnostics.skippedCount++;
      continue;
    }

    let rawUsage: Record<string, unknown> | undefined;
    let totalUsageForBaseline: Record<string, unknown> | undefined;
    let isCumulative = false;
    let recordModel: unknown;
    let recordSessionId: unknown = getFirstByPaths(data, [
      'session_id',
      'sessionId',
      'payload.session_id',
      'payload.sessionId',
    ]);
    let recordProject: unknown = getFirstByPaths(data, [
      'cwd',
      'project',
      'payload.cwd',
      'payload.project',
    ]);

    if (
      (topType === 'event_msg' && payloadType === 'token_count') ||
      topType === 'token_count'
    ) {
      const info =
        (payload?.info as Record<string, unknown> | undefined) ??
        (data.info as Record<string, unknown> | undefined) ??
        payload ??
        data;
      const lastUsage = info?.last_token_usage as Record<string, unknown> | undefined;
      const totalUsage = info?.total_token_usage as Record<string, unknown> | undefined;

      if (totalUsage && typeof totalUsage === 'object') {
        totalUsageForBaseline = totalUsage;
      }

      if (lastUsage && typeof lastUsage === 'object') {
        rawUsage = lastUsage;
        isCumulative = false;
      } else if (totalUsage && typeof totalUsage === 'object') {
        rawUsage = totalUsage;
        isCumulative = true;
      }
      recordModel = getFirstByPaths(info, ['model', 'model_name']) ??
        getFirstByPaths(payload, ['model']) ??
        getFirstByPaths(data, ['model']);
    } else if (
      topType === 'response.completed' ||
      payloadType === 'response.completed'
    ) {
      const resp =
        (data.response as Record<string, unknown> | undefined) ??
        (payload?.response as Record<string, unknown> | undefined) ??
        payload;
      if (resp && typeof resp.usage === 'object' && resp.usage !== null) {
        rawUsage = resp.usage as Record<string, unknown>;
        recordModel = resp.model ?? data.model;
      }
    } else if (
      data.last_token_usage &&
      typeof data.last_token_usage === 'object'
    ) {
      rawUsage = data.last_token_usage as Record<string, unknown>;
      if (data.total_token_usage && typeof data.total_token_usage === 'object') {
        totalUsageForBaseline = data.total_token_usage as Record<string, unknown>;
      }
      recordModel = data.model;
    } else if (
      data.total_token_usage &&
      typeof data.total_token_usage === 'object'
    ) {
      rawUsage = data.total_token_usage as Record<string, unknown>;
      totalUsageForBaseline = rawUsage;
      isCumulative = true;
      recordModel = data.model;
    } else if (
      data.response &&
      typeof data.response === 'object' &&
      typeof (data.response as Record<string, unknown>).usage === 'object'
    ) {
      const resp = data.response as Record<string, unknown>;
      rawUsage = resp.usage as Record<string, unknown>;
      recordModel = resp.model ?? data.model;
    }

    if (!rawUsage) {
      diagnostics.skippedCount++;
      continue;
    }

    const timestamp = toIsoUtc(
      getFirstByPaths(data, ['timestamp', 'created_at', 'createdAt', 'time']),
    );
    if (!timestamp) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TIMESTAMP', `Missing or invalid timestamp on line ${lineNumber}`, {
          line: lineNumber,
        }),
      );
      continue;
    }

    const rawInput = parseTokenCount(
      getFirstByPaths(rawUsage, ['input_tokens', 'prompt_tokens', 'inputTokens']),
    );
    const rawCached = parseTokenCount(
      getFirstByPaths(rawUsage, [
        'input_tokens_details.cached_tokens',
        'prompt_tokens_details.cached_tokens',
        'cached_input_tokens',
        'cached_tokens',
      ]),
    );
    const rawOutput = parseTokenCount(
      getFirstByPaths(rawUsage, ['output_tokens', 'completion_tokens', 'outputTokens']),
    );
    const rawReasoning = parseTokenCount(
      getFirstByPaths(rawUsage, [
        'output_tokens_details.reasoning_tokens',
        'completion_tokens_details.reasoning_tokens',
        'reasoning_output_tokens',
        'reasoning_tokens',
      ]),
    );
    const rawTotal = parseTokenCount(
      getFirstByPaths(rawUsage, ['total_tokens', 'totalTokens']),
    );

    if (
      rawInput === null ||
      rawCached === null ||
      rawOutput === null ||
      rawReasoning === null ||
      rawTotal === null
    ) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TOKENS', `Invalid token count on line ${lineNumber}`, {
          line: lineNumber,
        }),
      );
      continue;
    }

    const sessionId =
      typeof recordSessionId === 'string' && recordSessionId.trim()
        ? recordSessionId.trim()
        : activeSessionId;
    const project =
      typeof recordProject === 'string' && recordProject.trim()
        ? recordProject.trim()
        : activeProject;
    const model = normalizeModelName(recordModel ?? activeModel);

    let deltaInput = rawInput;
    let deltaCached = rawCached;
    let deltaOutput = rawOutput;
    let deltaReasoning = rawReasoning;

    if (isCumulative) {
      const sessionKey = sessionId ?? '__default_session__';
      const prev = cumulativeBaselines.get(sessionKey);
      if (prev) {
        // Detect counter reset / session compaction if cumulative counters decreased
        const reset =
          rawInput < prev.input ||
          rawOutput < prev.output ||
          (rawTotal > 0 && prev.total > 0 && rawTotal < prev.total);
        if (reset) {
          deltaInput = rawInput;
          deltaCached = rawCached;
          deltaOutput = rawOutput;
          deltaReasoning = rawReasoning;
        } else {
          deltaInput = Math.max(0, rawInput - prev.input);
          deltaCached = Math.max(0, rawCached - prev.cached);
          deltaOutput = Math.max(0, rawOutput - prev.output);
          deltaReasoning = Math.max(0, rawReasoning - prev.reasoning);
        }
      }
      cumulativeBaselines.set(sessionKey, {
        input: rawInput,
        cached: rawCached,
        output: rawOutput,
        reasoning: rawReasoning,
        total: rawTotal,
      });

      if (
        deltaInput === 0 &&
        deltaCached === 0 &&
        deltaOutput === 0 &&
        deltaReasoning === 0
      ) {
        diagnostics.skippedCount++;
        continue;
      }
    } else if (totalUsageForBaseline) {
      const sessionKey = sessionId ?? '__default_session__';
      const bIn = parseTokenCount(
        getFirstByPaths(totalUsageForBaseline, [
          'input_tokens',
          'prompt_tokens',
          'inputTokens',
        ]),
      );
      const bCached = parseTokenCount(
        getFirstByPaths(totalUsageForBaseline, [
          'input_tokens_details.cached_tokens',
          'prompt_tokens_details.cached_tokens',
          'cached_input_tokens',
          'cached_tokens',
        ]),
      );
      const bOut = parseTokenCount(
        getFirstByPaths(totalUsageForBaseline, [
          'output_tokens',
          'completion_tokens',
          'outputTokens',
        ]),
      );
      const bReason = parseTokenCount(
        getFirstByPaths(totalUsageForBaseline, [
          'output_tokens_details.reasoning_tokens',
          'completion_tokens_details.reasoning_tokens',
          'reasoning_output_tokens',
          'reasoning_tokens',
        ]),
      );
      const bTotal = parseTokenCount(
        getFirstByPaths(totalUsageForBaseline, ['total_tokens', 'totalTokens']),
      );
      if (
        bIn !== null &&
        bCached !== null &&
        bOut !== null &&
        bReason !== null &&
        bTotal !== null
      ) {
        cumulativeBaselines.set(sessionKey, {
          input: bIn,
          cached: bCached,
          output: bOut,
          reasoning: bReason,
          total: bTotal,
        });
      }
    }

    const tokens = buildTokens({
      input: deltaInput,
      output: deltaOutput,
      cacheRead: deltaCached,
      cacheWrite: 0,
      reasoning: deltaReasoning,
      inputIncludesCacheRead: true,
      outputIncludesReasoning: true,
    });

    const provider =
      typeof data.provider === 'string' && data.provider.trim()
        ? data.provider.trim()
        : options.provider ?? 'openai';
    const rawIdVal = getFirstByPaths(data, ['id', 'event_id', 'payload.id']);
    const rawRecordId = typeof rawIdVal === 'string' ? rawIdVal : undefined;

    records.push({
      id: computeDeterministicRecordId({
        sourceId,
        rawRecordId,
        timestamp,
        model,
        sessionId,
        provider,
        tokens,
      }),
      timestamp,
      sourceId,
      sourceType,
      provider,
      model,
      sessionId,
      project,
      tokens,
      currency: 'USD',
    });
  }

  return finalizeResult(records, diagnostics);
}

function normalizeGenericItem(
  item: Record<string, unknown>,
  idx: number,
  options: ParseUsageOptions,
  diagnostics: IngestionDiagnostic,
): UsageRecord | undefined {
  const timestamp = toIsoUtc(
    getFirstByPaths(item, [
      'timestamp',
      'date',
      'created_at',
      'createdAt',
      'time',
      'start_time',
    ]),
  );
  if (!timestamp) {
    diagnostics.skippedCount++;
    diagnostics.warnings.push(
      makeError('ERR_INVALID_TIMESTAMP', `Missing or invalid timestamp in record ${idx + 1}`, {
        index: idx,
      }),
    );
    return undefined;
  }

  const usage =
    item.usage && typeof item.usage === 'object' && !Array.isArray(item.usage)
      ? (item.usage as Record<string, unknown>)
      : item.tokens && typeof item.tokens === 'object' && !Array.isArray(item.tokens)
        ? (item.tokens as Record<string, unknown>)
        : item;

  const inputRaw = parseTokenCount(
    getFirstByPaths(usage, [
      'input_tokens',
      'prompt_tokens',
      'inputTokens',
      'promptTokens',
      'promptTokenCount',
      'input',
    ]),
  );
  const outputRaw = parseTokenCount(
    getFirstByPaths(usage, [
      'output_tokens',
      'completion_tokens',
      'outputTokens',
      'completionTokens',
      'candidatesTokenCount',
      'output',
    ]),
  );
  const explicitCacheRead = getFirstByPaths(usage, [
    'cache_read_tokens',
    'cache_read_input_tokens',
    'cacheReadTokens',
    'cacheRead',
    'cachedContentTokenCount',
  ]);
  const nestedCached = getFirstByPaths(usage, [
    'input_tokens_details.cached_tokens',
    'prompt_tokens_details.cached_tokens',
    'cached_tokens',
  ]);
  const cacheRead = parseTokenCount(explicitCacheRead ?? nestedCached);

  const cacheWrite = parseTokenCount(
    getFirstByPaths(usage, [
      'cache_write_tokens',
      'cache_creation_input_tokens',
      'cacheWriteTokens',
      'cacheWrite',
    ]),
  );

  const explicitReasoning = getFirstByPaths(usage, [
    'reasoning_tokens',
    'thinking_tokens',
    'reasoningTokens',
    'reasoning',
    'thoughtsTokenCount',
  ]);
  const nestedReasoning = getFirstByPaths(usage, [
    'output_tokens_details.reasoning_tokens',
    'completion_tokens_details.reasoning_tokens',
  ]);
  const reasoning = parseTokenCount(explicitReasoning ?? nestedReasoning);

  const totalRaw = getFirstByPaths(usage, [
    'total_tokens',
    'totalTokens',
    'totalTokenCount',
    'total',
  ]);
  const totalParsed = totalRaw !== undefined && totalRaw !== '' ? parseTokenCount(totalRaw) : undefined;

  if (
    inputRaw === null ||
    outputRaw === null ||
    cacheRead === null ||
    cacheWrite === null ||
    reasoning === null ||
    totalParsed === null
  ) {
    diagnostics.skippedCount++;
    diagnostics.warnings.push(
      makeError('ERR_INVALID_TOKENS', `Negative or invalid token count in record ${idx + 1}`, {
        index: idx,
      }),
    );
    return undefined;
  }

  let inputIncludesCacheRead = false;
  let outputIncludesReasoning = false;

  if (
    nestedCached !== undefined &&
    nestedCached !== '' &&
    explicitCacheRead === undefined
  ) {
    // OpenAI prompt_tokens_details.cached_tokens / input_tokens_details.cached_tokens
    // or flat cached_tokens when total_tokens equals input + output
    if (
      getFirstByPaths(usage, [
        'input_tokens_details.cached_tokens',
        'prompt_tokens_details.cached_tokens',
      ]) !== undefined ||
      (totalParsed !== undefined &&
        inputRaw + outputRaw + reasoning === totalParsed &&
        inputRaw >= cacheRead)
    ) {
      inputIncludesCacheRead = true;
    }
  }

  if (nestedReasoning !== undefined && nestedReasoning !== '') {
    outputIncludesReasoning = true;
  } else if (
    totalParsed !== undefined &&
    reasoning > 0 &&
    inputRaw + outputRaw + cacheRead + cacheWrite + reasoning > totalParsed &&
    outputRaw >= reasoning
  ) {
    outputIncludesReasoning = true;
  }

  const tokens = buildTokens({
    input: inputRaw,
    output: outputRaw,
    cacheRead,
    cacheWrite,
    reasoning,
    total: totalParsed,
    inputIncludesCacheRead,
    outputIncludesReasoning,
  });

  const model = normalizeModelName(
    getFirstByPaths(item, ['model', 'model_name', 'modelName', 'modelVersion']),
  );
  const sourceVal = getFirstByPaths(item, ['sourceId', 'source_id', 'source']);
  const sourceId =
    options.sourceId ??
    (typeof sourceVal === 'string' && sourceVal.trim()
      ? sourceVal.trim()
      : 'file-import');
  const providerVal = getFirstByPaths(item, ['provider', 'vendor']);
  const provider =
    typeof providerVal === 'string' && providerVal.trim()
      ? providerVal.trim()
      : options.provider ?? inferProviderFromModel(model);
  const accountVal = getFirstByPaths(item, [
    'accountLabel',
    'account_label',
    'account',
    'api_key_name',
  ]);
  const accountLabel =
    typeof accountVal === 'string' && accountVal.trim()
      ? accountVal.trim()
      : undefined;
  const sessionVal = getFirstByPaths(item, ['sessionId', 'session_id']);
  const sessionId =
    typeof sessionVal === 'string' && sessionVal.trim()
      ? sessionVal.trim()
      : undefined;
  const projectVal = getFirstByPaths(item, ['project', 'workspace', 'cwd']);
  const project =
    typeof projectVal === 'string' && projectVal.trim()
      ? projectVal.trim()
      : undefined;

  const costOverride = parseOptionalCostUsd(
    getFirstByPaths(item, ['costOverrideUsd', 'cost_usd', 'costUsd', 'cost']),
  );
  if (costOverride === null) {
    diagnostics.skippedCount++;
    diagnostics.warnings.push(
      makeError('ERR_INVALID_COST', `Invalid cost value in record ${idx + 1}`, {
        index: idx,
      }),
    );
    return undefined;
  }

  const rawIdVal = getFirstByPaths(item, ['recordId', 'eventId', 'id']);
  const rawRecordId = typeof rawIdVal === 'string' ? rawIdVal : undefined;

  return {
    id: computeDeterministicRecordId({
      sourceId,
      rawRecordId,
      timestamp,
      model,
      sessionId,
      provider,
      tokens,
      costOverrideUsd: costOverride,
    }),
    timestamp,
    sourceId,
    sourceType: options.sourceType ?? 'file-import',
    provider,
    model,
    accountLabel,
    sessionId,
    project,
    tokens,
    costOverrideUsd: costOverride,
    currency: 'USD',
  };
}

function parseHermes(content: string, options: ParseUsageOptions): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const sourceId = options.sourceId ?? 'hermes-agent';
  const sourceType: SourceType = options.sourceType ?? 'hermes';

  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return finalizeResult(records, diagnostics);
  }

  let items: unknown[] = [];
  let rootSessionId: string | undefined;
  let rootProject: string | undefined;
  let rootModel: unknown;
  let rootTimestamp: unknown;

  const lowerPath = options.filePath?.toLowerCase() ?? '';
  const preferJsonl = lowerPath.endsWith('.jsonl') || lowerPath.endsWith('.ndjson');

  if (!preferJsonl && (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        items = parsed;
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        rootSessionId =
          typeof rec.session_id === 'string'
            ? rec.session_id
            : typeof rec.sessionId === 'string'
              ? rec.sessionId
              : typeof rec.id === 'string'
                ? rec.id
                : undefined;
        rootProject =
          typeof rec.cwd === 'string'
            ? rec.cwd
            : typeof rec.workspace === 'string'
              ? rec.workspace
              : typeof rec.project === 'string'
                ? rec.project
                : undefined;
        rootModel = rec.model ?? rec.model_name;
        rootTimestamp = rec.timestamp ?? rec.created_at ?? rec.createdAt ?? rec.started_at ?? rec.time;
        const arr = rec.sessions ?? rec.messages ?? rec.turns ?? rec.events ?? rec.records;
        items = Array.isArray(arr) ? arr : [rec];
      }
    } catch {
      items = parseJsonLines(trimmed, diagnostics).map((x) => x.data);
    }
  } else {
    items = parseJsonLines(trimmed, diagnostics).map((x) => x.data);
  }

  const flattened: unknown[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      flattened.push(item);
      continue;
    }
    const rec = item as Record<string, unknown>;
    const nested = rec.turns ?? rec.messages ?? rec.events;
    if (Array.isArray(nested) && !rec.usage && !rec.token_usage && !rec.tokens) {
      const pSession =
        typeof rec.session_id === 'string'
          ? rec.session_id
          : typeof rec.sessionId === 'string'
            ? rec.sessionId
            : typeof rec.id === 'string'
              ? rec.id
              : rootSessionId;
      const pProject =
        typeof rec.cwd === 'string'
          ? rec.cwd
          : typeof rec.workspace === 'string'
            ? rec.workspace
            : typeof rec.project === 'string'
              ? rec.project
              : rootProject;
      const pModel = rec.model ?? rec.model_name ?? rootModel;
      const pTs =
        rec.timestamp ?? rec.created_at ?? rec.createdAt ?? rec.started_at ?? rec.time ?? rootTimestamp;

      for (const child of nested) {
        if (child && typeof child === 'object' && !Array.isArray(child)) {
          flattened.push({
            session_id: pSession,
            cwd: pProject,
            model: pModel,
            timestamp: pTs,
            ...(child as Record<string, unknown>),
          });
        }
      }
    } else {
      flattened.push(item);
    }
  }

  const fallbackSessionId = extractBasenameSessionId(options.filePath);

  for (let idx = 0; idx < flattened.length; idx++) {
    const raw = flattened[idx];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      diagnostics.skippedCount++;
      continue;
    }
    const rec = raw as Record<string, unknown>;
    const usageObj =
      (rec.usage && typeof rec.usage === 'object' && !Array.isArray(rec.usage)
        ? (rec.usage as Record<string, unknown>)
        : undefined) ??
      (rec.token_usage && typeof rec.token_usage === 'object' && !Array.isArray(rec.token_usage)
        ? (rec.token_usage as Record<string, unknown>)
        : undefined) ??
      (rec.tokens && typeof rec.tokens === 'object' && !Array.isArray(rec.tokens)
        ? (rec.tokens as Record<string, unknown>)
        : undefined) ??
      rec;

    const hasUsageField =
      usageObj !== rec ||
      getFirstByPaths(rec, [
        'input_tokens',
        'prompt_tokens',
        'inputTokens',
        'input',
        'output_tokens',
        'completion_tokens',
        'outputTokens',
        'output',
        'total_tokens',
        'totalTokens',
        'total',
      ]) !== undefined;

    if (!hasUsageField) {
      diagnostics.skippedCount++;
      continue;
    }

    const timestamp = toIsoUtc(
      getFirstByPaths(rec, ['timestamp', 'created_at', 'createdAt', 'started_at', 'time']) ??
        rootTimestamp,
    );
    if (!timestamp) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TIMESTAMP', `Missing or invalid timestamp in Hermes record ${idx + 1}`, {
          index: idx,
        }),
      );
      continue;
    }

    const input = parseTokenCount(
      getFirstByPaths(usageObj, ['input_tokens', 'prompt_tokens', 'inputTokens', 'input']),
    );
    const output = parseTokenCount(
      getFirstByPaths(usageObj, ['output_tokens', 'completion_tokens', 'outputTokens', 'output']),
    );
    const cacheRead = parseTokenCount(
      getFirstByPaths(usageObj, [
        'cache_read_tokens',
        'cache_read_input_tokens',
        'cached_tokens',
        'cacheRead',
        'cacheReadTokens',
      ]),
    );
    const cacheWrite = parseTokenCount(
      getFirstByPaths(usageObj, [
        'cache_write_tokens',
        'cache_creation_input_tokens',
        'cacheWrite',
        'cacheWriteTokens',
      ]),
    );
    const reasoning = parseTokenCount(
      getFirstByPaths(usageObj, [
        'reasoning_tokens',
        'thinking_tokens',
        'reasoning',
        'reasoningTokens',
      ]),
    );
    const totalRaw = getFirstByPaths(usageObj, ['total_tokens', 'totalTokens', 'total']);
    const totalParsed =
      totalRaw !== undefined && totalRaw !== '' ? parseTokenCount(totalRaw) : undefined;

    if (
      input === null ||
      output === null ||
      cacheRead === null ||
      cacheWrite === null ||
      reasoning === null ||
      totalParsed === null
    ) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_TOKENS', `Invalid token count in Hermes record ${idx + 1}`, {
          index: idx,
        }),
      );
      continue;
    }

    const tokens = buildTokens({
      input,
      output,
      cacheRead,
      cacheWrite,
      reasoning,
      total: totalParsed,
    });

    const model = normalizeModelName(
      getFirstByPaths(rec, ['model', 'model_name', 'metadata.model']) ?? rootModel,
    );
    const inferredProvider = inferProviderFromModel(model);
    const provider =
      typeof rec.provider === 'string' && rec.provider.trim()
        ? rec.provider.trim()
        : options.provider ??
          (inferredProvider !== 'unknown' ? inferredProvider : 'hermes');

    const sessionVal = getFirstByPaths(rec, ['session_id', 'sessionId']);
    const sessionId =
      typeof sessionVal === 'string' && sessionVal.trim()
        ? sessionVal.trim()
        : rootSessionId ?? fallbackSessionId;

    const projectVal = getFirstByPaths(rec, ['cwd', 'workspace', 'project']);
    const project =
      typeof projectVal === 'string' && projectVal.trim()
        ? projectVal.trim()
        : rootProject;

    const costOverride = parseOptionalCostUsd(
      getFirstByPaths(rec, ['cost_usd', 'total_cost', 'costUsd']),
    );
    if (costOverride === null) {
      diagnostics.skippedCount++;
      diagnostics.warnings.push(
        makeError('ERR_INVALID_COST', `Invalid cost override in Hermes record ${idx + 1}`, {
          index: idx,
        }),
      );
      continue;
    }

    const rawIdVal = getFirstByPaths(rec, ['id', 'record_id', 'event_id']);
    const rawRecordId =
      typeof rawIdVal === 'string' || typeof rawIdVal === 'number'
        ? String(rawIdVal)
        : undefined;

    records.push({
      id: computeDeterministicRecordId({
        sourceId,
        rawRecordId,
        timestamp,
        model,
        sessionId,
        provider,
        tokens,
        costOverrideUsd: costOverride,
      }),
      timestamp,
      sourceId,
      sourceType,
      provider,
      model,
      sessionId,
      project,
      tokens,
      costOverrideUsd: costOverride,
      currency: 'USD',
    });
  }

  return finalizeResult(records, diagnostics);
}

function parseGenericJson(
  content: string,
  options: ParseUsageOptions,
): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return finalizeResult(records, diagnostics);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    diagnostics.errors.push(
      makeError('ERR_INVALID_JSON', 'Invalid JSON content'),
    );
    return finalizeResult(records, diagnostics);
  }

  let items: unknown[];
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const rec = parsed as Record<string, unknown>;
    const candidate = rec.records ?? rec.data ?? rec.items ?? rec.events ?? rec.usage;
    items = Array.isArray(candidate) ? candidate : [rec];
  } else {
    diagnostics.errors.push(
      makeError('ERR_INVALID_JSON', 'Expected JSON object or array'),
    );
    return finalizeResult(records, diagnostics);
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      diagnostics.skippedCount++;
      continue;
    }
    const normalized = normalizeGenericItem(
      item as Record<string, unknown>,
      i,
      options,
      diagnostics,
    );
    if (normalized) records.push(normalized);
  }

  return finalizeResult(records, diagnostics);
}

function parseGenericJsonl(
  content: string,
  options: ParseUsageOptions,
): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const items = parseJsonLines(content, diagnostics);
  for (let i = 0; i < items.length; i++) {
    const normalized = normalizeGenericItem(
      items[i].data,
      items[i].lineNumber - 1,
      options,
      diagnostics,
    );
    if (normalized) records.push(normalized);
  }
  return finalizeResult(records, diagnostics);
}

function parseGenericCsv(
  content: string,
  options: ParseUsageOptions,
): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const csv = parseCsv(content);
  if (csv.error) {
    diagnostics.errors.push(csv.error);
    return finalizeResult(records, diagnostics);
  }
  for (let i = 0; i < csv.rows.length; i++) {
    const normalized = normalizeGenericItem(
      csv.rows[i],
      i,
      options,
      diagnostics,
    );
    if (normalized) records.push(normalized);
  }
  return finalizeResult(records, diagnostics);
}

export function parseUsageContent(
  content: string,
  options: ParseUsageOptions = {},
): ParseResult {
  const format =
    !options.format || options.format === 'auto'
      ? detectFormat(content, options.filePath)
      : options.format;

  switch (format) {
    case 'antigravity':
      return parseAntigravity(content, options);
    case 'claude':
      return parseClaude(content, options);
    case 'codex':
      return parseCodex(content, options);
    case 'hermes':
      return parseHermes(content, options);
    case 'json':
      return parseGenericJson(content, options);
    case 'jsonl':
      return parseGenericJsonl(content, options);
    case 'csv':
      return parseGenericCsv(content, options);
  }
}

export function parseWithSourceConfig(
  raw: string | unknown,
  config: CustomSourceConfig,
  runtimeOptions?: { filePath?: string },
): ParseResult {
  const diagnostics = emptyDiagnostics();
  const records: UsageRecord[] = [];
  const sourceId = config.id;
  const sourceType: SourceType = config.sourceType ?? 'custom';
  const skipInvalid = config.extract?.skipInvalidRecords ?? true;

  let parsedRoot: unknown = raw;

  if (typeof raw === 'string') {
    const trimmed = raw.replace(/^\uFEFF/, '').trim();
    if (!trimmed) {
      return finalizeResult(records, diagnostics);
    }

    const inputFormat =
      config.input.kind === 'file' || config.input.kind === 'directory'
        ? config.input.format ?? 'auto'
        : 'json';

    // Delegate directly to built-in session parsers if directory source explicitly specifies them
    if (
      inputFormat === 'antigravity' ||
      inputFormat === 'claude' ||
      inputFormat === 'codex' ||
      inputFormat === 'hermes'
    ) {
      return parseUsageContent(raw, {
        format: inputFormat,
        sourceId,
        sourceType,
        provider: config.provider,
        filePath: runtimeOptions?.filePath,
      });
    }

    const detected =
      inputFormat === 'auto'
        ? detectFormat(
            trimmed,
            runtimeOptions?.filePath ??
              (config.input.kind === 'file' ? config.input.path : undefined),
          )
        : inputFormat;

    if (detected === 'csv') {
      const csv = parseCsv(trimmed, config.extract?.csvDelimiter ?? ',');
      if (csv.error) {
        diagnostics.errors.push(csv.error);
        return finalizeResult(records, diagnostics);
      }
      parsedRoot = csv.rows;
    } else if (detected === 'jsonl') {
      const lines = parseJsonLines(trimmed, diagnostics);
      parsedRoot = lines.map((l) => l.data);
    } else {
      try {
        parsedRoot = JSON.parse(trimmed);
      } catch {
        // Fallback to JSONL if multi-line JSON objects
        const lines = parseJsonLines(trimmed, diagnostics);
        if (lines.length === 0) {
          diagnostics.errors.push(
            makeError('ERR_INVALID_JSON', 'Failed to parse source content as JSON'),
          );
          return finalizeResult(records, diagnostics);
        }
        parsedRoot = lines.map((l) => l.data);
      }
    }
  }

  let extracted: unknown = parsedRoot;
  if (config.extract?.recordsPath) {
    extracted = getByPath(parsedRoot, config.extract.recordsPath);
    if (extracted === undefined || extracted === null) {
      return finalizeResult(records, diagnostics);
    }
  }

  let items: unknown[];
  if (Array.isArray(extracted)) {
    items = extracted;
  } else if (extracted && typeof extracted === 'object') {
    items = [extracted];
  } else {
    diagnostics.errors.push(
      makeError('ERR_INVALID_RECORDS_ROOT', 'Extracted records root is not an object or array'),
    );
    return finalizeResult(records, diagnostics);
  }

  if (config.extract?.flattenPath) {
    const flattened: unknown[] = [];
    for (const parentItem of items) {
      const children = getByPath(parentItem, config.extract.flattenPath);
      if (Array.isArray(children)) {
        for (const child of children) {
          if (child && typeof child === 'object' && !Array.isArray(child)) {
            flattened.push({
              ...(child as Record<string, unknown>),
              $parent: parentItem,
            });
          } else {
            flattened.push({ value: child, $parent: parentItem });
          }
        }
      }
    }
    items = flattened;
  }

  const filterCfg = config.extract?.filter;
  const mapping = config.mapping;

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item || typeof item !== 'object') {
      diagnostics.skippedCount++;
      continue;
    }

    if (filterCfg) {
      const fVal = getByPath(item, filterCfg.field);
      if (filterCfg.exists === true && (fVal === undefined || fVal === null || fVal === '')) {
        diagnostics.skippedCount++;
        continue;
      }
      if (filterCfg.exists === false && fVal !== undefined && fVal !== null && fVal !== '') {
        diagnostics.skippedCount++;
        continue;
      }
      if (filterCfg.equals !== undefined && fVal !== filterCfg.equals) {
        diagnostics.skippedCount++;
        continue;
      }
    }

    const tsRaw = getFirstByPaths(item, mapping.timestamp);
    const timestamp = toIsoUtc(tsRaw, mapping.timestampFormat ?? 'auto');
    if (!timestamp) {
      diagnostics.skippedCount++;
      const err = makeError(
        'ERR_INVALID_TIMESTAMP',
        `Invalid or missing timestamp in mapped record ${idx + 1}`,
        { index: idx },
      );
      if (skipInvalid) diagnostics.warnings.push(err);
      else diagnostics.errors.push(err);
      continue;
    }

    const inputRaw = parseTokenCount(getFirstByPaths(item, mapping.inputTokens));
    const outputRaw = parseTokenCount(getFirstByPaths(item, mapping.outputTokens));
    const cacheRead = parseTokenCount(getFirstByPaths(item, mapping.cacheReadTokens));
    const cacheWrite = parseTokenCount(getFirstByPaths(item, mapping.cacheWriteTokens));
    const reasoning = parseTokenCount(getFirstByPaths(item, mapping.reasoningTokens));
    const totalVal = getFirstByPaths(item, mapping.totalTokens);
    const totalParsed =
      totalVal !== undefined && totalVal !== '' ? parseTokenCount(totalVal) : undefined;

    if (
      inputRaw === null ||
      outputRaw === null ||
      cacheRead === null ||
      cacheWrite === null ||
      reasoning === null ||
      totalParsed === null
    ) {
      diagnostics.skippedCount++;
      const err = makeError(
        'ERR_INVALID_TOKENS',
        `Invalid token count in mapped record ${idx + 1}`,
        { index: idx },
      );
      if (skipInvalid) diagnostics.warnings.push(err);
      else diagnostics.errors.push(err);
      continue;
    }

    const tokens = buildTokens({
      input: inputRaw,
      output: outputRaw,
      cacheRead,
      cacheWrite,
      reasoning,
      total: totalParsed,
      inputIncludesCacheRead: mapping.inputIncludesCacheRead,
      outputIncludesReasoning: mapping.outputIncludesReasoning,
    });

    const modelVal = getFirstByPaths(item, mapping.model);
    const model = normalizeModelName(modelVal ?? mapping.defaults?.model);

    const providerVal = getFirstByPaths(item, mapping.provider);
    const inferred = inferProviderFromModel(model);
    const provider =
      typeof providerVal === 'string' && providerVal.trim()
        ? providerVal.trim()
        : mapping.defaults?.provider ??
          config.provider ??
          (inferred !== 'unknown' ? inferred : 'custom');

    const accountVal = getFirstByPaths(item, mapping.accountLabel);
    const accountLabel =
      typeof accountVal === 'string' && accountVal.trim()
        ? accountVal.trim()
        : mapping.defaults?.accountLabel;

    const sessionVal = getFirstByPaths(item, mapping.sessionId);
    const sessionId =
      typeof sessionVal === 'string' && sessionVal.trim()
        ? sessionVal.trim()
        : undefined;

    const projectVal = getFirstByPaths(item, mapping.project);
    const project =
      typeof projectVal === 'string' && projectVal.trim()
        ? projectVal.trim()
        : mapping.defaults?.project;

    const costOverride = parseOptionalCostUsd(
      getFirstByPaths(item, mapping.costUsd),
    );
    if (costOverride === null) {
      diagnostics.skippedCount++;
      const err = makeError(
        'ERR_INVALID_COST',
        `Invalid cost value in mapped record ${idx + 1}`,
        { index: idx },
      );
      if (skipInvalid) diagnostics.warnings.push(err);
      else diagnostics.errors.push(err);
      continue;
    }

    const rawIdVal = getFirstByPaths(item, mapping.recordId);
    const rawRecordId =
      typeof rawIdVal === 'string' || typeof rawIdVal === 'number'
        ? String(rawIdVal)
        : undefined;

    records.push({
      id: computeDeterministicRecordId({
        sourceId,
        rawRecordId,
        timestamp,
        model,
        sessionId,
        provider,
        tokens,
        costOverrideUsd: costOverride,
      }),
      timestamp,
      sourceId,
      sourceType,
      provider,
      model,
      accountLabel,
      sessionId,
      project,
      tokens,
      costOverrideUsd: costOverride,
      currency: 'USD',
    });
  }

  return finalizeResult(records, diagnostics);
}
