import { picoUsdToUsd, priceRecordWithRule, resolveModelPricing } from './pricing.js';
import type {
  BreakdownBy,
  BreakdownRow,
  ModelPricingRate,
  PricedUsageRecord,
  PricingCatalog,
  TokenBreakdown,
  UsageFilter,
  UsageRecord,
  UsageSummary,
} from './types.js';
import {
  compareCodeUnits,
  hasGlobWildcard,
  matchGlob,
  toIsoUtc,
} from './utils.js';

function expandFromBound(from: string): number | undefined {
  const trimmed = from.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const iso = toIsoUtc(trimmed);
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

function expandToBound(to: string): number | undefined {
  const trimmed = to.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T23:59:59.999Z`);
    return Number.isFinite(ms) ? ms : undefined;
  }
  const iso = toIsoUtc(trimmed);
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : undefined;
}

export function filterUsageRecords(
  records: UsageRecord[],
  filter?: UsageFilter,
): UsageRecord[] {
  if (!filter) return records.slice();

  const fromMs = filter.from ? expandFromBound(filter.from) : undefined;
  const toMs = filter.to ? expandToBound(filter.to) : undefined;
  const sourceSet =
    filter.sources && filter.sources.length > 0
      ? new Set(filter.sources.map((s) => s.trim()).filter(Boolean))
      : undefined;
  const providerSet =
    filter.providers && filter.providers.length > 0
      ? new Set(filter.providers.map((p) => p.trim().toLowerCase()).filter(Boolean))
      : undefined;
  const modelPatterns =
    filter.models && filter.models.length > 0
      ? filter.models.map((m) => m.trim()).filter(Boolean)
      : undefined;
  const searchLower = filter.search?.trim().toLowerCase() || undefined;

  return records.filter((record) => {
    if (fromMs !== undefined || toMs !== undefined) {
      const tsMs = Date.parse(record.timestamp);
      if (!Number.isFinite(tsMs)) return false;
      if (fromMs !== undefined && tsMs < fromMs) return false;
      if (toMs !== undefined && tsMs > toMs) return false;
    }

    if (sourceSet && sourceSet.size > 0) {
      if (!sourceSet.has(record.sourceId.trim())) return false;
    }

    if (providerSet && providerSet.size > 0) {
      if (!providerSet.has(record.provider.trim().toLowerCase())) return false;
    }

    if (modelPatterns && modelPatterns.length > 0) {
      const matched = modelPatterns.some((pattern) =>
        hasGlobWildcard(pattern)
          ? matchGlob(pattern, record.model, false)
          : pattern.toLowerCase() === record.model.toLowerCase(),
      );
      if (!matched) return false;
    }

    if (searchLower) {
      const haystacks = [
        record.model,
        record.sourceId,
        record.provider,
        record.accountLabel ?? '',
        record.project ?? '',
        record.sessionId ?? '',
      ];
      if (!haystacks.some((h) => h.toLowerCase().includes(searchLower))) {
        return false;
      }
    }

    return true;
  });
}

function emptyTokens(): TokenBreakdown {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
  };
}

function addTokens(target: TokenBreakdown, src: TokenBreakdown): void {
  target.input += src.input;
  target.output += src.output;
  target.cacheRead += src.cacheRead;
  target.cacheWrite += src.cacheWrite;
  target.reasoning += src.reasoning;
  target.total += src.total;
}

export function summarizeUsage(
  records: UsageRecord[],
  catalog: PricingCatalog,
  filter?: UsageFilter,
): UsageSummary {
  const filtered = filterUsageRecords(records, filter);
  const tokens = emptyTokens();
  let totalPico = 0n;
  let calculatedPico = 0n;
  let overridePico = 0n;
  let pricedCount = 0;
  let unpricedCount = 0;
  let overrideCount = 0;
  let unpricedTokens = 0;

  const unpricedModelsSet = new Set<string>();
  const modelsSet = new Set<string>();
  const sourcesSet = new Set<string>();
  const providersSet = new Set<string>();
  let minTs: string | undefined;
  let maxTs: string | undefined;
  const ruleCache = new Map<string, ModelPricingRate | undefined>();

  for (const rec of filtered) {
    let rule: ModelPricingRate | undefined;
    if (ruleCache.has(rec.model)) {
      rule = ruleCache.get(rec.model);
    } else {
      rule = resolveModelPricing(rec.model, catalog);
      ruleCache.set(rec.model, rule);
    }
    const priced = priceRecordWithRule(rec, rule);
    addTokens(tokens, priced.tokens);

    const pPico = BigInt(priced.costPicoUsd);
    totalPico += pPico;

    if (priced.pricingStatus === 'override') {
      overrideCount++;
      overridePico += pPico;
    } else if (priced.pricingStatus === 'priced') {
      pricedCount++;
      calculatedPico += pPico;
    } else {
      unpricedCount++;
      unpricedTokens += priced.tokens.total;
      unpricedModelsSet.add(priced.model);
    }

    modelsSet.add(priced.model);
    sourcesSet.add(priced.sourceId);
    providersSet.add(priced.provider);

    if (minTs === undefined || priced.timestamp < minTs) {
      minTs = priced.timestamp;
    }
    if (maxTs === undefined || priced.timestamp > maxTs) {
      maxTs = priced.timestamp;
    }
  }

  return {
    recordCount: filtered.length,
    tokens,
    totalCostUsd: picoUsdToUsd(totalPico),
    calculatedCostUsd: picoUsdToUsd(calculatedPico),
    overrideCostUsd: picoUsdToUsd(overridePico),
    costPicoUsd: totalPico.toString(),
    calculatedCostPicoUsd: calculatedPico.toString(),
    overrideCostPicoUsd: overridePico.toString(),
    pricedCount,
    unpricedCount,
    overrideCount,
    unpricedTokens,
    unpricedModels: Array.from(unpricedModelsSet).sort(compareCodeUnits),
    distinctModels: Array.from(modelsSet).sort(compareCodeUnits),
    distinctSources: Array.from(sourcesSet).sort(compareCodeUnits),
    distinctProviders: Array.from(providersSet).sort(compareCodeUnits),
    dateRange: minTs !== undefined ? { min: minTs, max: maxTs } : {},
  };
}

function getUtcDayKey(timestamp: string): string {
  const d = new Date(timestamp);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getUtcMonthKey(timestamp: string): string {
  const d = new Date(timestamp);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function getUtcIsoWeekKey(timestamp: string): string {
  const d = new Date(timestamp);
  const target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const isoYear = target.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const weekNo = Math.ceil(((target.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

function getBucketKey(record: PricedUsageRecord, by: BreakdownBy): {
  key: string;
  label: string;
} {
  switch (by) {
    case 'model':
      return { key: record.model, label: record.model };
    case 'source':
      return { key: record.sourceId, label: record.sourceId };
    case 'provider':
      return { key: record.provider, label: record.provider };
    case 'day': {
      const k = getUtcDayKey(record.timestamp);
      return { key: k, label: k };
    }
    case 'week': {
      const k = getUtcIsoWeekKey(record.timestamp);
      return { key: k, label: k };
    }
    case 'month': {
      const k = getUtcMonthKey(record.timestamp);
      return { key: k, label: k };
    }
    case 'account': {
      const k = record.accountLabel?.trim() || 'unassigned';
      return { key: k, label: k };
    }
    case 'project': {
      const k = record.project?.trim() || 'unassigned';
      return { key: k, label: k };
    }
  }
}

export function breakdownUsage(
  records: UsageRecord[],
  catalog: PricingCatalog,
  by: BreakdownBy,
  filter?: UsageFilter,
): BreakdownRow[] {
  const filtered = filterUsageRecords(records, filter);
  const buckets = new Map<
    string,
    {
      key: string;
      label: string;
      recordCount: number;
      tokens: TokenBreakdown;
      costPico: bigint;
      pricedCount: number;
      unpricedCount: number;
      overrideCount: number;
    }
  >();

  let grandTotalPico = 0n;
  let grandTotalTokens = 0;
  const ruleCache = new Map<string, ModelPricingRate | undefined>();

  for (const rec of filtered) {
    let rule: ModelPricingRate | undefined;
    if (ruleCache.has(rec.model)) {
      rule = ruleCache.get(rec.model);
    } else {
      rule = resolveModelPricing(rec.model, catalog);
      ruleCache.set(rec.model, rule);
    }
    const priced = priceRecordWithRule(rec, rule);
    const { key, label } = getBucketKey(priced, by);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        label,
        recordCount: 0,
        tokens: emptyTokens(),
        costPico: 0n,
        pricedCount: 0,
        unpricedCount: 0,
        overrideCount: 0,
      };
      buckets.set(key, bucket);
    }

    bucket.recordCount++;
    addTokens(bucket.tokens, priced.tokens);
    const pPico = BigInt(priced.costPicoUsd);
    bucket.costPico += pPico;
    grandTotalPico += pPico;
    grandTotalTokens += priced.tokens.total;

    if (priced.pricingStatus === 'override') {
      bucket.overrideCount++;
    } else if (priced.pricingStatus === 'priced') {
      bucket.pricedCount++;
    } else {
      bucket.unpricedCount++;
    }
  }

  const rows: BreakdownRow[] = Array.from(buckets.values()).map((b) => {
    let sharePct = 0;
    if (grandTotalPico > 0n) {
      sharePct = Number((b.costPico * 10_000n) / grandTotalPico) / 100;
    } else if (grandTotalTokens > 0) {
      sharePct = Math.round((b.tokens.total / grandTotalTokens) * 10_000) / 100;
    }

    return {
      key: b.key,
      label: b.label,
      recordCount: b.recordCount,
      tokens: b.tokens,
      totalCostUsd: picoUsdToUsd(b.costPico),
      costPicoUsd: b.costPico.toString(),
      pricedCount: b.pricedCount,
      unpricedCount: b.unpricedCount,
      overrideCount: b.overrideCount,
      sharePct,
    };
  });

  const isTimeBucket = by === 'day' || by === 'week' || by === 'month';
  if (isTimeBucket) {
    rows.sort((a, b) => compareCodeUnits(a.key, b.key));
  } else {
    rows.sort((a, b) => {
      const aPico = BigInt(a.costPicoUsd);
      const bPico = BigInt(b.costPicoUsd);
      if (bPico !== aPico) return bPico > aPico ? 1 : -1;
      if (b.tokens.total !== a.tokens.total) return b.tokens.total - a.tokens.total;
      return compareCodeUnits(a.key, b.key);
    });
  }

  return rows;
}
