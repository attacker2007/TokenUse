import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  REDACTED_VALUE,
  computeDeterministicRecordId,
  deduplicateUsageRecords,
  fnv1a64Hex,
  parseCsv,
  parseUsageContent,
  parseWithSourceConfig,
  redactSourceConfig,
  type CustomSourceConfig,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.resolve(__dirname, '../../../fixtures');

describe('@tokenuse/core pure entrypoint safety', () => {
  it('contains zero node:* imports in packages/core/src pure modules', () => {
    const srcDir = path.resolve(__dirname, '../src');
    const pureFiles = fs
      .readdirSync(srcDir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => path.join(srcDir, f));

    expect(pureFiles.length).toBeGreaterThan(0);
    for (const file of pureFiles) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text).not.toMatch(/from\s+['"]node:/);
      expect(text).not.toMatch(/require\s*\(\s*['"]node:/);
    }
  });
});

describe('FNV-1a IDs & deduplication', () => {
  it('produces deterministic 64-bit FNV-1a hex IDs', () => {
    const h1 = fnv1a64Hex('tokenuse|test|123');
    const h2 = fnv1a64Hex('tokenuse|test|123');
    const h3 = fnv1a64Hex('tokenuse|test|124');
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const idA = computeDeterministicRecordId({
      sourceId: 'src-a',
      timestamp: '2026-03-01T00:00:00.000Z',
      model: 'gpt-4o',
      provider: 'openai',
      tokens: {
        input: 100,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 150,
      },
    });
    const idB = computeDeterministicRecordId({
      sourceId: 'src-a',
      rawRecordId: 'evt-99',
      timestamp: '2026-03-01T00:00:00.000Z',
      model: 'gpt-4o',
      provider: 'openai',
      tokens: {
        input: 100,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 150,
      },
    });
    expect(idA).toMatch(/^[0-9a-f]{16}$/);
    expect(idB).toBe('src-a:evt-99');
  });

  it('deduplicates records idempotently preserving first occurrence', () => {
    const content = fs.readFileSync(
      path.join(fixturesDir, 'import-usage.json'),
      'utf8',
    );
    const parsed = parseUsageContent(content, { format: 'json' });
    const combined = [...parsed.records, ...parsed.records];
    const deduped = deduplicateUsageRecords(combined);
    expect(deduped.records).toHaveLength(parsed.records.length);
    expect(deduped.duplicateCount).toBe(parsed.records.length);
  });
});

describe('Built-in format parsers', () => {
  it('parses Antigravity session JSON and prevents double-counting cached input', () => {
    const content = fs.readFileSync(
      path.join(fixturesDir, 'antigravity-sessions.json'),
      'utf8',
    );
    const res = parseUsageContent(content, {
      format: 'antigravity',
      sourceId: 'antigravity-local',
    });

    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.records).toHaveLength(3);

    const first = res.records[0];
    expect(first.id).toBe('antigravity-local:ag-evt-1');
    expect(first.model).toBe('gemini-2.5-pro');
    expect(first.provider).toBe('google');
    expect(first.sessionId).toBe('ag-sess-001');
    expect(first.project).toBe('tokenuse-core');
    expect(first.tokens).toEqual({
      input: 8000,
      output: 1500,
      cacheRead: 4000,
      cacheWrite: 0,
      reasoning: 500,
      total: 14000,
    });
  });

  it('parses Claude Code JSONL cleanly skipping non-usage lines', () => {
    const content = fs.readFileSync(
      path.join(fixturesDir, 'claude-session.jsonl'),
      'utf8',
    );
    const res = parseUsageContent(content, {
      format: 'claude',
      sourceId: 'claude-local',
    });

    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.records).toHaveLength(2);
    expect(res.diagnostics.skippedCount).toBe(2); // summary + user line

    expect(res.records[0].model).toBe('claude-sonnet-4-20250514');
    expect(res.records[0].tokens).toEqual({
      input: 3500,
      output: 1200,
      cacheRead: 10000,
      cacheWrite: 2000,
      reasoning: 0,
      total: 16700,
    });

    expect(res.records[1].model).toBe('claude-3-5-haiku-20241022');
    expect(res.records[1].tokens.reasoning).toBe(300);
  });

  it('parses Codex CLI JSONL with cumulative monotonic deltas and double-counting deduction', () => {
    const content = fs.readFileSync(
      path.join(fixturesDir, 'codex-session.jsonl'),
      'utf8',
    );
    const res = parseUsageContent(content, {
      format: 'codex',
      sourceId: 'codex-local',
    });

    expect(res.diagnostics.errors).toHaveLength(0);
    // 4 real usage events: cx-evt-1 (last), cx-evt-2 (cumul), cx-evt-3 (cumul), cx-resp-1 (response.completed)
    // cx-evt-3-dup has 0 delta so it is skipped!
    expect(res.records).toHaveLength(4);

    // Event 1: last_token_usage (input 6000 incl 2000 cached -> 4000 non-cached; output 1400 incl 400 reasoning -> 1000)
    expect(res.records[0].model).toBe('gpt-5');
    expect(res.records[0].sessionId).toBe('cx-sess-201');
    expect(res.records[0].tokens).toEqual({
      input: 4000,
      output: 1000,
      cacheRead: 2000,
      cacheWrite: 0,
      reasoning: 400,
      total: 7400,
    });

    // Event 2: cumulative 10000 - 6000 = 4000 input (cached 5000 - 2000 = 3000 -> non-cached 1000);
    // output 2500 - 1400 = 1100 (reasoning 500 - 400 = 100 -> non-reasoning 1000)
    expect(res.records[1].tokens).toEqual({
      input: 1000,
      output: 1000,
      cacheRead: 3000,
      cacheWrite: 0,
      reasoning: 100,
      total: 5100,
    });

    // Event 3: cumulative 14000 - 10000 = 4000 input (cached 7000 - 5000 = 2000 -> non-cached 2000);
    // output 3300 - 2500 = 800 (reasoning 700 - 500 = 200 -> non-reasoning 600)
    expect(res.records[2].tokens).toEqual({
      input: 2000,
      output: 600,
      cacheRead: 2000,
      cacheWrite: 0,
      reasoning: 200,
      total: 4800,
    });

    // Event 4: response.completed o4-mini
    expect(res.records[3].model).toBe('o4-mini');
    expect(res.records[3].tokens).toEqual({
      input: 2000,
      output: 600,
      cacheRead: 1000,
      cacheWrite: 0,
      reasoning: 300,
      total: 3900,
    });
  });

  it('handles Codex counter reset without producing negative deltas', () => {
    const jsonl = [
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T00:00:00Z',
        session_id: 's1',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 5000,
              output_tokens: 1000,
              total_tokens: 6000,
            },
          },
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T00:05:00Z',
        session_id: 's1',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 1200,
              output_tokens: 300,
              total_tokens: 1500,
            },
          },
        },
      }),
    ].join('\n');

    const res = parseUsageContent(jsonl, { format: 'codex' });
    expect(res.records).toHaveLength(2);
    expect(res.records[1].tokens.input).toBe(1200);
    expect(res.records[1].tokens.output).toBe(300);
  });

  it('parses RFC-4180 CSV with quoted commas and escaped quotes', () => {
    const csvContent = fs.readFileSync(
      path.join(fixturesDir, 'import-usage.csv'),
      'utf8',
    );
    const parsedCsv = parseCsv(csvContent);
    expect(parsedCsv.error).toBeUndefined();
    expect(parsedCsv.rows).toHaveLength(3);
    expect(parsedCsv.rows[0].project).toBe('Billing, Core');
    expect(parsedCsv.rows[1].project).toBe('Search "v2"');

    const normalized = parseUsageContent(csvContent, {
      format: 'auto',
      filePath: 'import-usage.csv',
    });
    expect(normalized.records).toHaveLength(3);
    expect(normalized.records[0].sourceType).toBe('file-import');
    expect(normalized.records[0].project).toBe('Billing, Core');
  });

  it('auto-detects JSON imports and deducts OpenAI nested cached tokens', () => {
    const jsonContent = fs.readFileSync(
      path.join(fixturesDir, 'import-usage.json'),
      'utf8',
    );
    const res = parseUsageContent(jsonContent, { format: 'auto' });
    expect(res.records).toHaveLength(2);
    expect(res.records[0].tokens).toEqual({
      input: 15000,
      output: 4000,
      cacheRead: 5000,
      cacheWrite: 0,
      reasoning: 0,
      total: 24000,
    });
  });

  it('rejects negative/invalid token counts with warnings and skips malformed records', () => {
    const badJson = JSON.stringify([
      {
        timestamp: '2026-03-01T00:00:00Z',
        model: 'gpt-4o',
        input_tokens: -50,
        output_tokens: 100,
      },
      {
        timestamp: '2026-03-01T00:00:00Z',
        model: 'gpt-4o',
        input_tokens: 100,
        output_tokens: 50,
      },
    ]);
    const res = parseUsageContent(badJson, { format: 'json' });
    expect(res.records).toHaveLength(1);
    expect(res.diagnostics.skippedCount).toBe(1);
    expect(res.diagnostics.warnings[0].code).toBe('ERR_INVALID_TOKENS');
  });
});

describe('Declarative parseWithSourceConfig & credential redaction', () => {
  it('ingests arbitrary nested formats via CustomSourceConfig without code changes', () => {
    const config: CustomSourceConfig = {
      id: 'nested-gateway',
      name: 'Nested Gateway',
      sourceType: 'custom',
      provider: 'acme',
      input: {
        kind: 'api',
        url: 'https://example.invalid/usage',
      },
      extract: {
        recordsPath: 'payload.buckets',
        flattenPath: 'entries',
        filter: { field: 'status', equals: 'billed' },
      },
      mapping: {
        recordId: 'id',
        timestamp: '$parent.window_start',
        timestampFormat: 'unix-s',
        model: '$.meta.model',
        inputTokens: 'usage.prompt',
        outputTokens: 'usage.completion',
        cacheReadTokens: 'usage.cached',
        reasoningTokens: 'usage.thinking',
        inputIncludesCacheRead: true,
        outputIncludesReasoning: true,
        defaults: {
          project: 'core-infra',
        },
      },
    };

    const rawPayload = {
      payload: {
        buckets: [
          {
            window_start: 1772539200,
            entries: [
              {
                id: 'e1',
                status: 'billed',
                meta: { model: 'acme-llm-v1' },
                usage: {
                  prompt: 1000,
                  completion: 500,
                  cached: 300,
                  thinking: 100,
                },
              },
              {
                id: 'e2',
                status: 'ignored',
                meta: { model: 'acme-llm-v1' },
                usage: { prompt: 500, completion: 100 },
              },
            ],
          },
        ],
      },
    };

    const res = parseWithSourceConfig(rawPayload, config);
    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.diagnostics.skippedCount).toBe(1);
    expect(res.records).toHaveLength(1);
    expect(res.records[0]).toMatchObject({
      id: 'nested-gateway:e1',
      timestamp: '2026-03-03T12:00:00.000Z',
      sourceId: 'nested-gateway',
      provider: 'acme',
      model: 'acme-llm-v1',
      project: 'core-infra',
      tokens: {
        input: 700,
        output: 400,
        cacheRead: 300,
        cacheWrite: 0,
        reasoning: 100,
        total: 1500,
      },
    });
  });

  it('masks inline credentials while preserving ${ENV_VAR} placeholders', () => {
    const cfg: CustomSourceConfig = {
      id: 'api-test',
      name: 'API Test',
      input: {
        kind: 'api',
        url: 'https://user:inlinepass@api.example.com/usage?api_key=secret123&env_key=${MY_ENV_KEY}&limit=50',
        auth: {
          mode: 'bearer',
          token: 'sk-live-secret-token',
        },
        headers: {
          Authorization: 'Bearer ${MY_BEARER_ENV}',
          'X-Api-Key': 'raw-secret-header',
          'X-Org-Id': 'org-123',
        },
        queryParams: {
          token: 'raw-query-token',
          region: 'us-east',
        },
      },
      mapping: { timestamp: 'timestamp' },
    };

    const redacted = redactSourceConfig(cfg);
    expect(redacted.input.kind).toBe('api');
    if (redacted.input.kind === 'api') {
      expect(redacted.input.auth).toEqual({
        mode: 'bearer',
        token: REDACTED_VALUE,
      });
      expect(redacted.input.headers?.Authorization).toBe('Bearer ${MY_BEARER_ENV}');
      expect(redacted.input.headers?.['X-Api-Key']).toBe(REDACTED_VALUE);
      expect(redacted.input.headers?.['X-Org-Id']).toBe('org-123');
      expect(redacted.input.queryParams?.token).toBe(REDACTED_VALUE);
      expect(redacted.input.queryParams?.region).toBe('us-east');
      expect(redacted.input.url).toContain(`user:${REDACTED_VALUE}@`);
      expect(redacted.input.url).toContain(`api_key=${REDACTED_VALUE}`);
      expect(redacted.input.url).toContain('env_key=${MY_ENV_KEY}');
      expect(redacted.input.url).toContain('limit=50');
    }

    // Original object must not be mutated
    if (cfg.input.kind === 'api' && cfg.input.auth?.mode === 'bearer') {
      expect(cfg.input.auth.token).toBe('sk-live-secret-token');
    }
  });
});

describe('Native Antigravity transcript.jsonl & multi-line Claude Code logs', () => {
  it('auto-detects and parses Antigravity transcript.jsonl with sessionId from path and zero warnings', () => {
    const transcript = [
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-15T12:00:18Z',
        content: 'hello',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-15T12:00:19Z',
        model: 'gemini-4-neon-high',
        input_tokens: 22859,
        cache_read_tokens: 1000,
        output_tokens: 659,
      }),
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'GENERIC',
        status: 'DONE',
        created_at: '2026-12-15T12:00:26Z',
        content: 'tool result',
      }),
      JSON.stringify({
        step_index: 3,
        source: 'SYSTEM',
        type: 'SYSTEM_MESSAGE',
        status: 'DONE',
        created_at: '2026-12-15T12:00:40Z',
        content: 'sys notice',
      }),
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-15T12:00:19Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 5000,
        cache_read_tokens: 200,
        output_tokens: 150,
      }),
    ];

    const conv1Path =
      'C:\\Users\\Test\\.gemini\\antigravity\\brain\\conv-aaa-111\\.system_generated\\logs\\transcript.jsonl';
    const conv2Path =
      'C:\\Users\\Test\\.gemini\\antigravity\\brain\\conv-bbb-222\\.system_generated\\logs\\transcript.jsonl';

    const res1 = parseUsageContent(transcript.slice(0, 4).join('\n'), {
      filePath: conv1Path,
    });
    expect(res1.diagnostics.errors).toHaveLength(0);
    expect(res1.diagnostics.warnings).toHaveLength(0);
    expect(res1.diagnostics.skippedCount).toBe(3);
    expect(res1.records).toHaveLength(1);
    expect(res1.records[0]).toMatchObject({
      id: 'antigravity:conv-aaa-111:step:1',
      sourceType: 'antigravity',
      provider: 'google',
      model: 'gemini-4-neon-high',
      sessionId: 'conv-aaa-111',
      tokens: {
        input: 22859,
        output: 659,
        cacheRead: 1000,
        cacheWrite: 0,
        reasoning: 0,
        total: 24518,
      },
    });

    // Different conversation at same step_index & timestamp keeps a distinct ID
    const res2 = parseUsageContent(transcript[4], {
      filePath: conv2Path,
    });
    expect(res2.records).toHaveLength(1);
    expect(res2.records[0].id).toBe('antigravity:conv-bbb-222:step:1');
    expect(res2.records[0].id).not.toBe(res1.records[0].id);
  });

  it('auto-detects Claude Code JSONL after >15 metadata lines and infers gemma provider + reasoning', () => {
    const metadataLines = Array.from({ length: 18 }, (_, i) =>
      JSON.stringify({
        type: i === 0 ? 'file-history-snapshot' : 'attachment',
        timestamp: `2026-10-04T06:00:${String(i).padStart(2, '0')}Z`,
        uuid: `meta-${i}`,
      }),
    );
    const assistantLine = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-10-04T06:05:00Z',
      uuid: 'ast-1',
      cwd: 'C:\\repo',
      message: {
        id: 'msg_1',
        model: 'gemma4:31b',
        usage: {
          input_tokens: 400,
          output_tokens: 120,
          cache_read_input_tokens: 50,
          cache_creation_input_tokens: 25,
          output_tokens_details: {
            reasoning_tokens: 30,
          },
        },
      },
    });

    const content = [...metadataLines, assistantLine].join('\n');
    const res = parseUsageContent(content, {
      filePath: 'C:\\Users\\Test\\.claude\\projects\\proj\\c3a638d7-75b5-4ecb-bd9e-3b9a87231648.jsonl',
    });

    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.diagnostics.warnings).toHaveLength(0);
    expect(res.diagnostics.skippedCount).toBe(18);
    expect(res.records).toHaveLength(1);
    expect(res.records[0]).toMatchObject({
      sourceType: 'claude',
      provider: 'google',
      model: 'gemma4:31b',
      sessionId: 'c3a638d7-75b5-4ecb-bd9e-3b9a87231648',
      project: 'C:\\repo',
      tokens: {
        input: 400,
        output: 120,
        cacheRead: 50,
        cacheWrite: 25,
        reasoning: 30,
        total: 625,
      },
    });
  });

  it('skips Claude <synthetic> 0-token placeholder entries while keeping real records', () => {
    const syntheticLine = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-10-04T06:00:00Z',
      uuid: 'syn-1',
      message: {
        id: 'msg_syn',
        model: '<synthetic>',
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    });
    const realLine = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-10-04T06:01:00Z',
      uuid: 'real-1',
      message: {
        id: 'msg_real',
        model: 'claude-sonnet-4-6',
        usage: { input_tokens: 150, output_tokens: 45 },
      },
    });

    const res = parseUsageContent(`${syntheticLine}\n${realLine}`, {
      format: 'claude',
    });
    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.diagnostics.warnings).toHaveLength(0);
    expect(res.diagnostics.skippedCount).toBe(1);
    expect(res.records).toHaveLength(1);
    expect(res.records[0].model).toBe('claude-sonnet-4-6');
  });

  it('parses Hermes Agent JSONL with explicit format and .hermes path auto-detection', () => {
    const hermesContent = [
      JSON.stringify({
        type: 'user_message',
        timestamp: '2026-12-15T10:00:00Z',
        content: 'hello',
      }),
      JSON.stringify({
        id: 'hermes-turn-1',
        timestamp: '2026-12-15T10:00:05Z',
        model: 'claude-sonnet-4-20250514',
        cwd: '/workspace/demo',
        cost_usd: 0.015,
        usage: {
          prompt_tokens: 1200,
          completion_tokens: 300,
          cache_read_input_tokens: 400,
          reasoning_tokens: 50,
        },
      }),
    ].join('\n');

    const explicitRes = parseUsageContent(hermesContent, {
      format: 'hermes',
      sourceId: 'hermes-agent',
    });
    expect(explicitRes.diagnostics.errors).toHaveLength(0);
    expect(explicitRes.diagnostics.skippedCount).toBe(1);
    expect(explicitRes.records).toHaveLength(1);
    expect(explicitRes.records[0]).toMatchObject({
      id: 'hermes-agent:hermes-turn-1',
      sourceType: 'hermes',
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      project: '/workspace/demo',
      costOverrideUsd: 0.015,
      tokens: {
        input: 1200,
        output: 300,
        cacheRead: 400,
        cacheWrite: 0,
        reasoning: 50,
        total: 1950,
      },
    });

    const autoRes = parseUsageContent(hermesContent, {
      format: 'auto',
      filePath: 'C:\\Users\\Test\\.hermes\\sessions\\sess-42.jsonl',
    });
    expect(autoRes.records).toHaveLength(1);
    expect(autoRes.records[0].sourceType).toBe('hermes');
    expect(autoRes.records[0].sessionId).toBe('sess-42');
  });
});
