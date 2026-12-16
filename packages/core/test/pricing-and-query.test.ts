import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRICING_MODELS,
  breakdownUsage,
  filterUsageRecords,
  mergePricingCatalog,
  picoUsdToUsd,
  priceRecord,
  resolveModelPricing,
  summarizeUsage,
  type BreakdownBy,
  type PricingConfigFile,
  type UsageRecord,
} from '../src/index.js';

function makeRecord(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: overrides.id ?? 'rec-1',
    timestamp: overrides.timestamp ?? '2026-03-01T12:00:00.000Z',
    sourceId: overrides.sourceId ?? 'src-1',
    sourceType: overrides.sourceType ?? 'api',
    provider: overrides.provider ?? 'openai',
    model: overrides.model ?? 'gpt-4o',
    accountLabel: overrides.accountLabel,
    sessionId: overrides.sessionId,
    project: overrides.project,
    tokens: overrides.tokens ?? {
      input: 1_000_000,
      output: 500_000,
      cacheRead: 200_000,
      cacheWrite: 0,
      reasoning: 0,
      total: 1_700_000,
    },
    costOverrideUsd: overrides.costOverrideUsd,
    currency: 'USD',
  };
}

describe('Exact BigInt pricing engine & catalog matching', () => {
  it('computes exact BigInt pico-USD costs against default catalog', () => {
    const catalog = mergePricingCatalog();
    // gpt-4o: input 2.5, output 10, cacheRead 1.25
    // 1M * 2.5 + 0.5M * 10 + 0.2M * 1.25 = 2.5 + 5.0 + 0.25 = 7.75 USD
    const rec = makeRecord({ model: 'gpt-4o' });
    const priced = priceRecord(rec, catalog);
    expect(priced.pricingStatus).toBe('priced');
    expect(priced.costUsd).toBe(7.75);
    expect(priced.costPicoUsd).toBe('7750000000000');

    // Anthropic model with cacheWrite + reasoning fallback to outputPer1M
    const claudeRec = makeRecord({
      id: 'rec-claude',
      provider: 'anthropic',
      model: 'anthropic/claude-sonnet-4-20250514',
      tokens: {
        input: 100_000,
        output: 20_000,
        cacheRead: 500_000,
        cacheWrite: 100_000,
        reasoning: 10_000,
        total: 730_000,
      },
    });
    const pricedClaude = priceRecord(claudeRec, catalog);
    // 0.1*3 + 0.02*15 + 0.5*0.3 + 0.1*3.75 + 0.01*15 = 0.3 + 0.3 + 0.15 + 0.375 + 0.15 = 1.275
    expect(pricedClaude.pricingStatus).toBe('priced');
    expect(pricedClaude.costUsd).toBe(1.275);
    expect(pricedClaude.matchedRuleId).toBe('claude-sonnet-4*');
  });

  it('applies user overrides, replaceDefaults, costOverrideUsd, and unpriced tracking', () => {
    const overrideConfig: PricingConfigFile = {
      version: 1,
      replaceDefaults: false,
      models: [
        {
          id: 'gpt-4o',
          inputPer1M: 5,
          outputPer1M: 15,
          cacheReadPer1M: 2.5,
        },
        {
          id: 'acme-llm-v1',
          inputPer1M: 2,
          outputPer1M: 8,
        },
      ],
    };

    const catalog = mergePricingCatalog(overrideConfig);
    expect(catalog.defaults.length).toBe(DEFAULT_PRICING_MODELS.length);
    expect(resolveModelPricing('gpt-4o', catalog)?.inputPer1M).toBe(5);
    expect(resolveModelPricing('acme-llm-v1', catalog)?.outputPer1M).toBe(8);

    const r1 = makeRecord({ id: 'r1', model: 'gpt-4o' }); // 5 + 7.5 + 0.5 = 13.0
    const r2 = makeRecord({
      id: 'r2',
      model: 'acme-llm-v1',
      costOverrideUsd: 0.42,
    });
    const r3 = makeRecord({
      id: 'r3',
      model: 'mystery-local-70b',
      tokens: {
        input: 1000,
        output: 500,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 1500,
      },
    });

    const summary = summarizeUsage([r1, r2, r3], catalog);
    expect(summary.pricedCount).toBe(1);
    expect(summary.overrideCount).toBe(1);
    expect(summary.unpricedCount).toBe(1);
    expect(summary.unpricedTokens).toBe(1500);
    expect(summary.unpricedModels).toEqual(['mystery-local-70b']);
    expect(summary.calculatedCostUsd).toBe(13);
    expect(summary.overrideCostUsd).toBe(0.42);
    expect(summary.totalCostUsd).toBe(13.42);

    // replaceDefaults: true hides bundled models
    const strictCatalog = mergePricingCatalog({
      version: 1,
      replaceDefaults: true,
      models: [{ id: 'acme-llm-v1', inputPer1M: 2, outputPer1M: 8 }],
    });
    expect(resolveModelPricing('gpt-4o', strictCatalog)).toBeUndefined();
    expect(resolveModelPricing('acme-llm-v1', strictCatalog)).toBeDefined();
  });

  it('rounds picoUsd half-up to 6 decimal places deterministically', () => {
    expect(picoUsdToUsd(1_234_567_500_000n)).toBe(1.234568);
    expect(picoUsdToUsd(1_234_567_499_999n)).toBe(1.234567);
    expect(picoUsdToUsd(0n)).toBe(0);
  });
});

describe('Filtering, UTC bucketing & strict summation invariants', () => {
  const sampleRecords: UsageRecord[] = [
    makeRecord({
      id: 'u1',
      timestamp: '2025-12-31T23:30:00.000Z',
      sourceId: 'src-a',
      provider: 'openai',
      model: 'gpt-4o',
      accountLabel: 'prod',
      project: 'alpha',
      tokens: {
        input: 123_456,
        output: 78_901,
        cacheRead: 11_111,
        cacheWrite: 0,
        reasoning: 0,
        total: 213_468,
      },
    }),
    makeRecord({
      id: 'u2',
      timestamp: '2026-01-01T00:30:00.000Z',
      sourceId: 'src-b',
      provider: 'openai',
      model: 'gpt-4o-mini',
      accountLabel: 'dev',
      project: 'beta',
      tokens: {
        input: 987_654,
        output: 321_098,
        cacheRead: 50_000,
        cacheWrite: 0,
        reasoning: 0,
        total: 1_358_752,
      },
    }),
    makeRecord({
      id: 'u3',
      timestamp: '2026-01-05T15:00:00.000Z',
      sourceId: 'src-a',
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      accountLabel: 'prod',
      project: 'alpha',
      tokens: {
        input: 55_555,
        output: 22_222,
        cacheRead: 33_333,
        cacheWrite: 4_444,
        reasoning: 1_111,
        total: 116_665,
      },
    }),
  ];

  it('filters by date range, exact/glob models (not unanchored substring), and search', () => {
    // 'gpt-4o' should NOT match 'gpt-4o-mini'
    const exactModel = filterUsageRecords(sampleRecords, { models: ['gpt-4o'] });
    expect(exactModel.map((r) => r.id)).toEqual(['u1']);

    // glob 'gpt-4o*' matches both
    const globModel = filterUsageRecords(sampleRecords, { models: ['gpt-4o*'] });
    expect(globModel.map((r) => r.id)).toEqual(['u1', 'u2']);

    // date-only range expansion
    const ranged = filterUsageRecords(sampleRecords, {
      from: '2026-01-01',
      to: '2026-01-01',
    });
    expect(ranged.map((r) => r.id)).toEqual(['u2']);

    // search substring matches project/account/model
    const searched = filterUsageRecords(sampleRecords, { search: 'mini' });
    expect(searched.map((r) => r.id)).toEqual(['u2']);
  });

  it('buckets day/week/month strictly in UTC', () => {
    const catalog = mergePricingCatalog();
    const days = breakdownUsage(sampleRecords, catalog, 'day');
    expect(days.map((d) => d.key)).toEqual([
      '2025-12-31',
      '2026-01-01',
      '2026-01-05',
    ]);

    const weeks = breakdownUsage(sampleRecords, catalog, 'week');
    // 2025-12-31 (Wed) and 2026-01-01 (Thu) both belong to ISO week 2026-W01!
    // 2026-01-05 (Mon) is 2026-W02.
    expect(weeks.map((w) => w.key)).toEqual(['2026-W01', '2026-W02']);

    const months = breakdownUsage(sampleRecords, catalog, 'month');
    expect(months.map((m) => m.key)).toEqual(['2025-12', '2026-01']);
  });

  it('maintains exact BigInt costPicoUsd and token summation invariants across all breakdown dimensions', () => {
    const catalog = mergePricingCatalog();
    const summary = summarizeUsage(sampleRecords, catalog);
    const dimensions: BreakdownBy[] = [
      'model',
      'source',
      'provider',
      'day',
      'week',
      'month',
      'account',
      'project',
    ];

    for (const dim of dimensions) {
      const rows = breakdownUsage(sampleRecords, catalog, dim);
      const sumPico = rows.reduce((acc, r) => acc + BigInt(r.costPicoUsd), 0n);
      const sumInput = rows.reduce((acc, r) => acc + r.tokens.input, 0);
      const sumOutput = rows.reduce((acc, r) => acc + r.tokens.output, 0);
      const sumCacheRead = rows.reduce((acc, r) => acc + r.tokens.cacheRead, 0);
      const sumCacheWrite = rows.reduce((acc, r) => acc + r.tokens.cacheWrite, 0);
      const sumReasoning = rows.reduce((acc, r) => acc + r.tokens.reasoning, 0);
      const sumTotal = rows.reduce((acc, r) => acc + r.tokens.total, 0);

      expect(sumPico).toBe(BigInt(summary.costPicoUsd));
      expect(sumInput).toBe(summary.tokens.input);
      expect(sumOutput).toBe(summary.tokens.output);
      expect(sumCacheRead).toBe(summary.tokens.cacheRead);
      expect(sumCacheWrite).toBe(summary.tokens.cacheWrite);
      expect(sumReasoning).toBe(summary.tokens.reasoning);
      expect(sumTotal).toBe(summary.tokens.total);
    }
  });
});
