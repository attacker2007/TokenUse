import { describe, expect, it } from 'vitest';
import {
  REDACTED_VALUE,
  breakdownUsage,
  filterUsageRecords,
  mergePricingCatalog,
  parseCsv,
  parseUsageContent,
  parseWithSourceConfig,
  picoUsdToUsd,
  priceRecord,
  redactSourceConfig,
  resolveModelPricing,
  summarizeUsage,
  type BreakdownBy,
  type CustomSourceConfig,
  type PricingConfigFile,
  type UsageRecord,
} from '../src/index.js';

function makeRecord(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: overrides.id ?? 'rec-1',
    timestamp: overrides.timestamp ?? '2026-01-01T00:00:00.000Z',
    sourceId: overrides.sourceId ?? 'src-1',
    sourceType: overrides.sourceType ?? 'api',
    provider: overrides.provider ?? 'openai',
    model: overrides.model ?? 'gpt-4o',
    accountLabel: overrides.accountLabel,
    sessionId: overrides.sessionId,
    project: overrides.project,
    tokens: overrides.tokens ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 0,
    },
    costOverrideUsd: overrides.costOverrideUsd,
    currency: 'USD',
  };
}

describe('Challenger: Codex JSONL boundary cases', () => {
  it('handles counter resets, duplicate total_token_usage snapshots, and mixed last_token_usage + total_token_usage', () => {
    const jsonl = [
      // 1. Turn 1: mixed last_token_usage + total_token_usage establishes baseline (6000 in, 2000 cached, 1000 out, 300 reasoning)
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T10:00:00.000Z',
        session_id: 'sess-mix',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            last_token_usage: {
              input_tokens: 6000,
              input_tokens_details: { cached_tokens: 2000 },
              output_tokens: 1000,
              output_tokens_details: { reasoning_tokens: 300 },
              total_tokens: 7000,
            },
            total_token_usage: {
              input_tokens: 6000,
              input_tokens_details: { cached_tokens: 2000 },
              output_tokens: 1000,
              output_tokens_details: { reasoning_tokens: 300 },
              total_tokens: 7000,
            },
          },
        },
      }),
      // 2. Duplicate total_token_usage snapshot (different timestamp, 0 delta) -> skipped
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T10:00:05.000Z',
        session_id: 'sess-mix',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            total_token_usage: {
              input_tokens: 6000,
              input_tokens_details: { cached_tokens: 2000 },
              output_tokens: 1000,
              output_tokens_details: { reasoning_tokens: 300 },
              total_tokens: 7000,
            },
          },
        },
      }),
      // 3. Turn 2: cumulative only -> delta: input 2500 (cached 1000 -> non-cached 1500), output 500 (reasoning 100 -> non-reasoning 400)
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T10:01:00.000Z',
        session_id: 'sess-mix',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            total_token_usage: {
              input_tokens: 8500,
              input_tokens_details: { cached_tokens: 3000 },
              output_tokens: 1500,
              output_tokens_details: { reasoning_tokens: 400 },
              total_tokens: 10000,
            },
          },
        },
      }),
      // 4. Turn 3: counter reset (total_token_usage drops below baseline) -> full snapshot counted as new baseline
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T10:02:00.000Z',
        session_id: 'sess-mix',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            total_token_usage: {
              input_tokens: 900,
              input_tokens_details: { cached_tokens: 200 },
              output_tokens: 400,
              output_tokens_details: { reasoning_tokens: 150 },
              total_tokens: 1300,
            },
          },
        },
      }),
      // 5. Turn 4: another session in the same file has an independent baseline
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T10:03:00.000Z',
        session_id: 'sess-other',
        payload: {
          type: 'token_count',
          info: {
            model: 'o4-mini',
            total_token_usage: {
              input_tokens: 500,
              output_tokens: 100,
              total_tokens: 600,
            },
          },
        },
      }),
    ].join('\n');

    const res = parseUsageContent(jsonl, { format: 'codex', sourceId: 'codex-edge' });
    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.diagnostics.skippedCount).toBe(1); // duplicate snapshot skipped
    expect(res.records).toHaveLength(4);

    expect(res.records[0].tokens).toEqual({
      input: 4000,
      output: 700,
      cacheRead: 2000,
      cacheWrite: 0,
      reasoning: 300,
      total: 7000,
    });
    expect(res.records[1].tokens).toEqual({
      input: 1500,
      output: 400,
      cacheRead: 1000,
      cacheWrite: 0,
      reasoning: 100,
      total: 3000,
    });
    expect(res.records[2].tokens).toEqual({
      input: 700,
      output: 250,
      cacheRead: 200,
      cacheWrite: 0,
      reasoning: 150,
      total: 1300,
    });
    expect(res.records[3].sessionId).toBe('sess-other');
    expect(res.records[3].tokens).toEqual({
      input: 500,
      output: 100,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 600,
    });
  });

  it('clamps input < cached and output < reasoning at zero without negative counts', () => {
    const jsonl = [
      // Direct last_token_usage with cached > input and reasoning > output
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T12:00:00.000Z',
        session_id: 's-clamp',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            last_token_usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 250 },
              output_tokens: 50,
              output_tokens_details: { reasoning_tokens: 120 },
            },
            total_token_usage: {
              input_tokens: 500,
              input_tokens_details: { cached_tokens: 250 },
              output_tokens: 300,
              output_tokens_details: { reasoning_tokens: 120 },
              total_tokens: 800,
            },
          },
        },
      }),
      // Cumulative delta where deltaCached > deltaInput and deltaReasoning > deltaOutput
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-01T12:01:00.000Z',
        session_id: 's-clamp',
        payload: {
          type: 'token_count',
          info: {
            model: 'gpt-5',
            total_token_usage: {
              input_tokens: 520, // deltaInput = 20
              input_tokens_details: { cached_tokens: 350 }, // deltaCached = 100
              output_tokens: 310, // deltaOutput = 10
              output_tokens_details: { reasoning_tokens: 170 }, // deltaReasoning = 50
              total_tokens: 830,
            },
          },
        },
      }),
    ].join('\n');

    const res = parseUsageContent(jsonl, { format: 'codex' });
    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.records).toHaveLength(2);

    expect(res.records[0].tokens).toEqual({
      input: 0,
      output: 0,
      cacheRead: 250,
      cacheWrite: 0,
      reasoning: 120,
      total: 370,
    });
    expect(res.records[1].tokens).toEqual({
      input: 0,
      output: 0,
      cacheRead: 100,
      cacheWrite: 0,
      reasoning: 50,
      total: 150,
    });
  });
});

describe('Challenger: RFC-4180 CSV & literal header mappings', () => {
  it('parses CRLF, BOM, embedded commas, escaped quotes, multiline quoted fields, and skips empty rows', () => {
    const csv =
      '\uFEFF' +
      [
        'timestamp,model,project,notes,input_tokens,output_tokens,cost_usd',
        '2026-03-01T00:00:00Z,gpt-4o,"Platform, Core","Line 1\r\n""Quoted"" Line 2",100,25,',
        ',,,,,,',
        '',
        '2026-03-01T01:00:00Z,gpt-4o-mini,Search,"Multi\n\nBlankLine",200,50,0',
      ].join('\r\n') +
      '\r\n';

    const parsed = parseCsv(csv);
    expect(parsed.error).toBeUndefined();
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].project).toBe('Platform, Core');
    expect(parsed.rows[0].notes).toBe('Line 1\r\n"Quoted" Line 2');
    expect(parsed.rows[1].notes).toBe('Multi\n\nBlankLine');
    expect(parsed.rows[1].cost_usd).toBe('0');

    const normalized = parseUsageContent(csv, { format: 'csv' });
    expect(normalized.diagnostics.errors).toHaveLength(0);
    expect(normalized.records).toHaveLength(2);
    expect(normalized.records[0].project).toBe('Platform, Core');
    expect(normalized.records[1].costOverrideUsd).toBe(0);
  });

  it('rejects unclosed quoted CSV fields with ERR_INVALID_CSV', () => {
    const res = parseUsageContent('timestamp,model\n2026-03-01T00:00:00Z,"unclosed', {
      format: 'csv',
    });
    expect(res.records).toHaveLength(0);
    expect(res.diagnostics.errors).toHaveLength(1);
    expect(res.diagnostics.errors[0].code).toBe('ERR_INVALID_CSV');
  });

  it('maps literal CSV column headers containing spaces and dots via parseWithSourceConfig', () => {
    const csv = [
      'Event Timestamp (UTC);Model.Name;Usage.Input Tokens;Usage.Output Tokens;Cache.Read Tokens;Billing.Cost USD',
      '2026-03-10T08:00:00Z;gpt-4o;1200;300;400;0',
      '2026-03-10T09:00:00Z;gpt-4o-mini;5000;1000;;',
    ].join('\r\n');

    const cfg: CustomSourceConfig = {
      id: 'csv-literal-headers',
      name: 'CSV Literal Headers',
      input: { kind: 'file', path: './report.csv', format: 'csv' },
      extract: { csvDelimiter: ';' },
      mapping: {
        timestamp: 'Event Timestamp (UTC)',
        model: 'Model.Name',
        inputTokens: 'Usage.Input Tokens',
        outputTokens: 'Usage.Output Tokens',
        cacheReadTokens: 'Cache.Read Tokens',
        costUsd: 'Billing.Cost USD',
      },
    };

    const res = parseWithSourceConfig(csv, cfg);
    expect(res.diagnostics.errors).toHaveLength(0);
    expect(res.records).toHaveLength(2);
    expect(res.records[0]).toMatchObject({
      sourceId: 'csv-literal-headers',
      model: 'gpt-4o',
      costOverrideUsd: 0,
      tokens: {
        input: 1200,
        output: 300,
        cacheRead: 400,
        cacheWrite: 0,
        reasoning: 0,
        total: 1900,
      },
    });
    expect(res.records[1].costOverrideUsd).toBeUndefined();
    expect(res.records[1].tokens.cacheRead).toBe(0);
  });
});

describe('Challenger: Pricing precision, tie-breaking, costOverrideUsd=0 & UTC parity', () => {
  it('handles 0 tokens, huge token counts (100M+), fractional rates, and costOverrideUsd=0 vs undefined', () => {
    const catalog = mergePricingCatalog({
      version: 1,
      replaceDefaults: false,
      models: [
        {
          id: 'fractional-model',
          inputPer1M: 0.075,
          outputPer1M: 0.025,
          cacheReadPer1M: 0.0125,
          cacheWritePer1M: 0.3125,
          reasoningPer1M: 0.05,
        },
      ],
    });

    // Zero tokens
    const zeroRec = priceRecord(makeRecord({ id: 'z', model: 'fractional-model' }), catalog);
    expect(zeroRec.pricingStatus).toBe('priced');
    expect(zeroRec.costPicoUsd).toBe('0');
    expect(zeroRec.costUsd).toBe(0);

    // Huge tokens: 120_000_000 input * 0.075 + 250_000_000 output * 0.025 + 400_000_000 cacheRead * 0.0125
    // = 9.0 + 6.25 + 5.0 = 20.25 USD = 20_250_000_000_000 picoUSD
    const hugeRec = priceRecord(
      makeRecord({
        id: 'huge',
        model: 'fractional-model',
        tokens: {
          input: 120_000_000,
          output: 250_000_000,
          cacheRead: 400_000_000,
          cacheWrite: 0,
          reasoning: 0,
          total: 770_000_000,
        },
      }),
      catalog,
    );
    expect(hugeRec.pricingStatus).toBe('priced');
    expect(hugeRec.costPicoUsd).toBe('20250000000000');
    expect(hugeRec.costUsd).toBe(20.25);

    // costOverrideUsd = 0 must be treated as 'override' with 0 cost, unlike undefined
    const zeroOverride = priceRecord(
      makeRecord({
        id: 'ovr-0',
        model: 'gpt-4o',
        costOverrideUsd: 0,
        tokens: {
          input: 1_000_000,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          total: 1_000_000,
        },
      }),
      catalog,
    );
    expect(zeroOverride.pricingStatus).toBe('override');
    expect(zeroOverride.costUsd).toBe(0);
    expect(zeroOverride.costPicoUsd).toBe('0');
    expect(zeroOverride.calculatedCostUsd).toBe(2.5);

    const noOverride = priceRecord(
      makeRecord({
        id: 'no-ovr',
        model: 'gpt-4o',
        costOverrideUsd: undefined,
        tokens: {
          input: 1_000_000,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          total: 1_000_000,
        },
      }),
      catalog,
    );
    expect(noOverride.pricingStatus).toBe('priced');
    expect(noOverride.costUsd).toBe(2.5);
  });

  it('breaks glob specificity ties deterministically and honors replaceDefaults', () => {
    const config: PricingConfigFile = {
      version: 1,
      replaceDefaults: true,
      models: [
        { id: 'acme-*-v2', inputPer1M: 10, outputPer1M: 10 },
        { id: 'acme-*-v2-pro', inputPer1M: 20, outputPer1M: 20 },
        { id: 'acme-fast-*', inputPer1M: 30, outputPer1M: 30 },
        { id: 'tie-?-end', inputPer1M: 40, outputPer1M: 40 },
        { id: 'tie-*-end', inputPer1M: 50, outputPer1M: 50 },
      ],
    };
    const catalog = mergePricingCatalog(config);

    // Longest literal prefix wins: 'acme-fast-' (10) beats 'acme-' (5)
    expect(resolveModelPricing('acme-fast-v2-pro', catalog)?.id).toBe('acme-fast-*');
    // Equal prefix ('acme-', 5): higher literalCount wins ('acme-*-v2-pro' = 11 > 'acme-*-v2' = 7)
    expect(resolveModelPricing('acme-slow-v2-pro', catalog)?.id).toBe('acme-*-v2-pro');
    // Equal prefix and literalCount: declaration order wins ('tie-?-end' declared before 'tie-*-end')
    expect(resolveModelPricing('tie-x-end', catalog)?.id).toBe('tie-?-end');
    // replaceDefaults: true excludes bundled gpt-4o
    expect(resolveModelPricing('gpt-4o', catalog)).toBeUndefined();
  });

  it('keeps exact costPicoUsd parity across all 8 breakdown dimensions over UTC midnight & year boundaries', () => {
    const catalog = mergePricingCatalog();
    const records: UsageRecord[] = [
      makeRecord({
        id: 'ny-1',
        timestamp: '2025-12-31T23:59:59.999Z',
        sourceId: 'src-a',
        provider: 'openai',
        model: 'gpt-4o-mini',
        accountLabel: undefined,
        project: undefined,
        tokens: { input: 1234, output: 567, cacheRead: 89, cacheWrite: 0, reasoning: 0, total: 1890 },
      }),
      makeRecord({
        id: 'ny-2',
        timestamp: '2026-01-01T00:00:00.000Z',
        sourceId: 'src-b',
        provider: 'google',
        model: 'gemini-2.5-flash',
        accountLabel: 'ops',
        project: 'billing',
        tokens: { input: 4321, output: 876, cacheRead: 111, cacheWrite: 0, reasoning: 222, total: 5530 },
      }),
      makeRecord({
        id: 'ny-3',
        timestamp: '2021-01-01T00:00:00.000Z', // ISO week 2020-W53
        sourceId: 'src-a',
        provider: 'openai',
        model: 'gpt-4o',
        costOverrideUsd: 0,
        tokens: { input: 999, output: 111, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1110 },
      }),
      makeRecord({
        id: 'ny-4',
        timestamp: '2023-01-01T00:00:00.000Z', // ISO week 2022-W52
        sourceId: 'src-c',
        provider: 'custom',
        model: 'unpriced-model-x',
        tokens: { input: 777, output: 333, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1110 },
      }),
    ];

    const summary = summarizeUsage(records, catalog);
    const dims: BreakdownBy[] = [
      'model',
      'source',
      'provider',
      'day',
      'week',
      'month',
      'account',
      'project',
    ];

    for (const dim of dims) {
      const rows = breakdownUsage(records, catalog, dim);
      const sumPico = rows.reduce((acc, r) => acc + BigInt(r.costPicoUsd), 0n);
      const sumTokens = rows.reduce((acc, r) => acc + r.tokens.total, 0);
      expect(sumPico).toBe(BigInt(summary.costPicoUsd));
      expect(sumTokens).toBe(summary.tokens.total);
    }

    const weeks = breakdownUsage(records, catalog, 'week').map((r) => r.key);
    expect(weeks).toEqual(['2020-W53', '2022-W52', '2026-W01']);

    const days = breakdownUsage(records, catalog, 'day').map((r) => r.key);
    expect(days).toEqual(['2021-01-01', '2023-01-01', '2025-12-31', '2026-01-01']);

    const months = breakdownUsage(records, catalog, 'month').map((r) => r.key);
    expect(months).toEqual(['2021-01', '2023-01', '2025-12', '2026-01']);

    // Date-only filter boundary: 2025-12-31 includes 23:59:59.999Z, excludes 2026-01-01T00:00:00.000Z
    const dec31 = filterUsageRecords(records, { from: '2025-12-31', to: '2025-12-31' });
    expect(dec31.map((r) => r.id)).toEqual(['ny-1']);
  });
});

describe('Challenger: Credential redaction edge cases', () => {
  it('redacts userinfo, query api_key/token, and headers without leaking raw secrets', () => {
    const src: CustomSourceConfig = {
      id: 'cred-edge',
      name: 'Cred Edge',
      input: {
        kind: 'api',
        url: 'https://user:secret@example.com/usage?api_key=xyz&limit=10&token=t123&env=${KEEP_ME}',
        auth: { mode: 'header', headerName: 'X-Secret', token: 'plain-secret' },
        headers: {
          'Proxy-Authorization': 'Basic abcdef',
          'X-Trace': 'ok',
        },
        queryParams: {
          api_key: 'xyz',
          client_secret: 'cs-999',
          env_token: '${ENV_SECRET}',
        },
      },
      mapping: { timestamp: 'ts' },
    };

    const redacted = redactSourceConfig(src);
    expect(redacted.input.kind).toBe('api');
    if (redacted.input.kind === 'api') {
      expect(redacted.input.url).toBe(
        `https://user:${REDACTED_VALUE}@example.com/usage?api_key=${REDACTED_VALUE}&limit=10&token=${REDACTED_VALUE}&env=\${KEEP_ME}`,
      );
      expect(redacted.input.auth).toEqual({
        mode: 'header',
        headerName: 'X-Secret',
        token: REDACTED_VALUE,
      });
      expect(redacted.input.headers?.['Proxy-Authorization']).toBe(REDACTED_VALUE);
      expect(redacted.input.headers?.['X-Trace']).toBe('ok');
      expect(redacted.input.queryParams?.api_key).toBe(REDACTED_VALUE);
      expect(redacted.input.queryParams?.client_secret).toBe(REDACTED_VALUE);
      expect(redacted.input.queryParams?.env_token).toBe('${ENV_SECRET}');
    }
    expect(picoUsdToUsd(0n)).toBe(0);
  });
});
