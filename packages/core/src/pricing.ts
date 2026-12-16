import type {
  ModelPricingRate,
  PricedUsageRecord,
  PricingCatalog,
  PricingConfigFile,
  UsageRecord,
} from './types.js';
import {
  hasGlobWildcard,
  matchGlob,
  stripProviderPrefix,
} from './utils.js';

export const DEFAULT_PRICING_MODELS: ModelPricingRate[] = [
  // Anthropic
  {
    id: 'claude-opus-4*',
    provider: 'anthropic',
    match: ['claude-opus-4', 'claude-opus-4-*', 'claude-opus-4.*'],
    inputPer1M: 15,
    outputPer1M: 75,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
    notes: 'Anthropic Claude Opus 4 family',
  },
  {
    id: 'claude-sonnet-4*',
    provider: 'anthropic',
    match: ['claude-sonnet-4', 'claude-sonnet-4-*', 'claude-sonnet-4.*'],
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    notes: 'Anthropic Claude Sonnet 4 family',
  },
  {
    id: 'claude-3-7-sonnet*',
    provider: 'anthropic',
    match: ['claude-3-7-sonnet', 'claude-3-7-sonnet-*'],
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    notes: 'Anthropic Claude 3.7 Sonnet',
  },
  {
    id: 'claude-3-5-sonnet*',
    provider: 'anthropic',
    match: ['claude-3-5-sonnet', 'claude-3-5-sonnet-*'],
    inputPer1M: 3,
    outputPer1M: 15,
    cacheReadPer1M: 0.3,
    cacheWritePer1M: 3.75,
    notes: 'Anthropic Claude 3.5 Sonnet',
  },
  {
    id: 'claude-3-5-haiku*',
    provider: 'anthropic',
    match: ['claude-3-5-haiku', 'claude-3-5-haiku-*'],
    inputPer1M: 0.8,
    outputPer1M: 4,
    cacheReadPer1M: 0.08,
    cacheWritePer1M: 1,
    notes: 'Anthropic Claude 3.5 Haiku',
  },
  {
    id: 'claude-haiku-4*',
    provider: 'anthropic',
    match: ['claude-haiku-4', 'claude-haiku-4-*', 'claude-haiku-4.*'],
    inputPer1M: 1,
    outputPer1M: 5,
    cacheReadPer1M: 0.1,
    cacheWritePer1M: 1.25,
    notes: 'Anthropic Claude Haiku 4 family',
  },
  {
    id: 'claude-3-opus*',
    provider: 'anthropic',
    match: ['claude-3-opus', 'claude-3-opus-*'],
    inputPer1M: 15,
    outputPer1M: 75,
    cacheReadPer1M: 1.5,
    cacheWritePer1M: 18.75,
    notes: 'Anthropic Claude 3 Opus',
  },

  // OpenAI / Codex
  {
    id: 'gpt-4o',
    provider: 'openai',
    match: ['gpt-4o-*'],
    inputPer1M: 2.5,
    outputPer1M: 10,
    cacheReadPer1M: 1.25,
    notes: 'OpenAI GPT-4o',
  },
  {
    id: 'gpt-4o-mini',
    provider: 'openai',
    match: ['gpt-4o-mini-*'],
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    cacheReadPer1M: 0.075,
    notes: 'OpenAI GPT-4o Mini',
  },
  {
    id: 'gpt-4.1',
    provider: 'openai',
    match: ['gpt-4.1-*'],
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    notes: 'OpenAI GPT-4.1',
  },
  {
    id: 'gpt-4.1-mini',
    provider: 'openai',
    match: ['gpt-4.1-mini-*'],
    inputPer1M: 0.4,
    outputPer1M: 1.6,
    cacheReadPer1M: 0.1,
    notes: 'OpenAI GPT-4.1 Mini',
  },
  {
    id: 'gpt-4.1-nano',
    provider: 'openai',
    match: ['gpt-4.1-nano-*'],
    inputPer1M: 0.1,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.025,
    notes: 'OpenAI GPT-4.1 Nano',
  },
  {
    id: 'o3',
    provider: 'openai',
    match: ['o3-20*'],
    inputPer1M: 2,
    outputPer1M: 8,
    cacheReadPer1M: 0.5,
    notes: 'OpenAI o3',
  },
  {
    id: 'o3-mini',
    provider: 'openai',
    match: ['o3-mini-*'],
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.55,
    notes: 'OpenAI o3-mini',
  },
  {
    id: 'o4-mini',
    provider: 'openai',
    match: ['o4-mini-*'],
    inputPer1M: 1.1,
    outputPer1M: 4.4,
    cacheReadPer1M: 0.275,
    notes: 'OpenAI o4-mini',
  },
  {
    id: 'codex-mini*',
    provider: 'openai',
    match: ['codex-mini', 'codex-mini-*'],
    inputPer1M: 1.5,
    outputPer1M: 6,
    cacheReadPer1M: 0.375,
    notes: 'OpenAI Codex Mini',
  },
  {
    id: 'gpt-5*',
    provider: 'openai',
    match: ['gpt-5', 'gpt-5-*', 'gpt-5.*'],
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.125,
    notes: 'OpenAI GPT-5 family',
  },

  // Google / Gemini / Antigravity
  {
    id: 'gemini-2.5-pro*',
    provider: 'google',
    match: ['gemini-2.5-pro', 'gemini-2.5-pro-*'],
    inputPer1M: 1.25,
    outputPer1M: 10,
    cacheReadPer1M: 0.31,
    notes: 'Google Gemini 2.5 Pro',
  },
  {
    id: 'gemini-2.5-flash*',
    provider: 'google',
    match: ['gemini-2.5-flash', 'gemini-2.5-flash-*'],
    inputPer1M: 0.3,
    outputPer1M: 2.5,
    cacheReadPer1M: 0.075,
    notes: 'Google Gemini 2.5 Flash',
  },
  {
    id: 'gemini-2.0-flash*',
    provider: 'google',
    match: ['gemini-2.0-flash', 'gemini-2.0-flash-*'],
    inputPer1M: 0.1,
    outputPer1M: 0.4,
    cacheReadPer1M: 0.025,
    notes: 'Google Gemini 2.0 Flash',
  },
  {
    id: 'gemini-1.5-pro*',
    provider: 'google',
    match: ['gemini-1.5-pro', 'gemini-1.5-pro-*'],
    inputPer1M: 1.25,
    outputPer1M: 5,
    cacheReadPer1M: 0.3125,
    notes: 'Google Gemini 1.5 Pro',
  },

  // DeepSeek
  {
    id: 'deepseek-chat*',
    provider: 'deepseek',
    match: ['deepseek-chat', 'deepseek-v3*'],
    inputPer1M: 0.27,
    outputPer1M: 1.1,
    cacheReadPer1M: 0.07,
    notes: 'DeepSeek Chat (V3)',
  },
  {
    id: 'deepseek-reasoner*',
    provider: 'deepseek',
    match: ['deepseek-reasoner', 'deepseek-r1*'],
    inputPer1M: 0.55,
    outputPer1M: 2.19,
    cacheReadPer1M: 0.14,
    notes: 'DeepSeek Reasoner (R1)',
  },
];

export function mergePricingCatalog(config?: PricingConfigFile): PricingCatalog {
  const defaults = DEFAULT_PRICING_MODELS.map((m) => ({
    ...m,
    match: m.match ? [...m.match] : undefined,
  }));
  const overrides = (config?.models ?? []).map((m) => ({
    ...m,
    match: m.match ? [...m.match] : undefined,
  }));
  const replaceDefaults = Boolean(config?.replaceDefaults);

  if (replaceDefaults) {
    return {
      defaults,
      overrides,
      effective: [...overrides],
      replaceDefaults: true,
    };
  }

  const overrideIds = new Set(overrides.map((m) => m.id.toLowerCase()));
  const remainingDefaults = defaults.filter(
    (d) => !overrideIds.has(d.id.toLowerCase()),
  );

  return {
    defaults,
    overrides,
    effective: [...overrides, ...remainingDefaults],
    replaceDefaults: false,
  };
}

function globSpecificity(pattern: string): {
  prefixLen: number;
  literalCount: number;
} {
  let prefixLen = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*' || pattern[i] === '?') break;
    prefixLen++;
  }
  const literalCount = pattern.replace(/[*?]/g, '').length;
  return { prefixLen, literalCount };
}

function resolveInTier(
  model: string,
  rules: ModelPricingRate[],
): ModelPricingRate | undefined {
  const rawLower = model.trim().toLowerCase();
  const unprefixedLower = stripProviderPrefix(model.trim()).toLowerCase();
  if (!rawLower) return undefined;

  // 1. Exact match on id (non-glob)
  for (const rule of rules) {
    const idPattern = rule.id.trim().toLowerCase();
    if (!hasGlobWildcard(idPattern)) {
      const idUnprefixed = stripProviderPrefix(idPattern);
      if (
        idPattern === rawLower ||
        idPattern === unprefixedLower ||
        idUnprefixed === rawLower ||
        idUnprefixed === unprefixedLower
      ) {
        return rule;
      }
    }
  }

  // 2. Exact match in match[] (non-glob)
  for (const rule of rules) {
    for (const alias of rule.match ?? []) {
      const aliasLower = alias.trim().toLowerCase();
      if (!hasGlobWildcard(aliasLower)) {
        const aliasUnprefixed = stripProviderPrefix(aliasLower);
        if (
          aliasLower === rawLower ||
          aliasLower === unprefixedLower ||
          aliasUnprefixed === rawLower ||
          aliasUnprefixed === unprefixedLower
        ) {
          return rule;
        }
      }
    }
  }

  // 3. Glob matches across id and match[], sorted by specificity then declaration order
  const candidates: Array<{
    rule: ModelPricingRate;
    prefixLen: number;
    literalCount: number;
    order: number;
  }> = [];

  for (let idx = 0; idx < rules.length; idx++) {
    const rule = rules[idx];
    const patterns = [rule.id, ...(rule.match ?? [])];
    for (const p of patterns) {
      const trimmed = p.trim();
      if (!hasGlobWildcard(trimmed)) continue;
      if (
        matchGlob(trimmed, model.trim(), false) ||
        matchGlob(trimmed, stripProviderPrefix(model.trim()), false)
      ) {
        const spec = globSpecificity(trimmed);
        candidates.push({
          rule,
          prefixLen: spec.prefixLen,
          literalCount: spec.literalCount,
          order: idx,
        });
      }
    }
  }

  if (candidates.length === 0) return undefined;

  candidates.sort((a, b) => {
    if (b.prefixLen !== a.prefixLen) return b.prefixLen - a.prefixLen;
    if (b.literalCount !== a.literalCount) return b.literalCount - a.literalCount;
    return a.order - b.order;
  });

  return candidates[0].rule;
}

export function resolveModelPricing(
  model: string,
  catalog: PricingCatalog,
): ModelPricingRate | undefined {
  const fromOverrides = resolveInTier(model, catalog.overrides);
  if (fromOverrides) return fromOverrides;
  if (catalog.replaceDefaults) return undefined;
  return resolveInTier(model, catalog.defaults);
}

function rateToMicroPer1M(rateUsdPer1M: number): bigint {
  return BigInt(Math.round(rateUsdPer1M * 1_000_000));
}

export function picoUsdToUsd(pico: bigint): number {
  if (pico === 0n) return 0;
  const negative = pico < 0n;
  const abs = negative ? -pico : pico;
  const roundedMicro = (abs + 500_000n) / 1_000_000n;
  const val = Number(roundedMicro) / 1_000_000;
  return negative ? -val : val;
}

export function calculateTokensCostPico(
  record: UsageRecord,
  rule: ModelPricingRate,
): bigint {
  const inputPico =
    BigInt(record.tokens.input) * rateToMicroPer1M(rule.inputPer1M);
  const outputPico =
    BigInt(record.tokens.output) * rateToMicroPer1M(rule.outputPer1M);
  const cacheReadPico =
    BigInt(record.tokens.cacheRead) *
    rateToMicroPer1M(rule.cacheReadPer1M ?? 0);
  const cacheWritePico =
    BigInt(record.tokens.cacheWrite) *
    rateToMicroPer1M(rule.cacheWritePer1M ?? 0);
  const reasoningPico =
    BigInt(record.tokens.reasoning) *
    rateToMicroPer1M(rule.reasoningPer1M ?? rule.outputPer1M);

  return (
    inputPico +
    outputPico +
    cacheReadPico +
    cacheWritePico +
    reasoningPico
  );
}

export function priceRecordWithRule(
  record: UsageRecord,
  rule: ModelPricingRate | undefined,
): PricedUsageRecord {
  const calculatedPico = rule ? calculateTokensCostPico(record, rule) : 0n;
  const calculatedCostUsd = picoUsdToUsd(calculatedPico);

  if (
    record.costOverrideUsd !== undefined &&
    Number.isFinite(record.costOverrideUsd) &&
    record.costOverrideUsd >= 0
  ) {
    const overridePico = BigInt(
      Math.round(record.costOverrideUsd * 1_000_000_000_000),
    );
    return {
      ...record,
      costUsd: picoUsdToUsd(overridePico),
      calculatedCostUsd,
      costPicoUsd: overridePico.toString(),
      pricingStatus: 'override',
      matchedRuleId: rule?.id,
    };
  }

  if (rule) {
    return {
      ...record,
      costUsd: calculatedCostUsd,
      calculatedCostUsd,
      costPicoUsd: calculatedPico.toString(),
      pricingStatus: 'priced',
      matchedRuleId: rule.id,
    };
  }

  return {
    ...record,
    costUsd: 0,
    calculatedCostUsd: 0,
    costPicoUsd: '0',
    pricingStatus: 'unpriced',
  };
}

export function priceRecord(
  record: UsageRecord,
  catalog: PricingCatalog,
): PricedUsageRecord {
  return priceRecordWithRule(record, resolveModelPricing(record.model, catalog));
}
