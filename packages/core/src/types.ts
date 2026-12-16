export type SourceType =
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'hermes'
  | 'api'
  | 'file-import'
  | 'custom';

export interface TokenBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
}

export interface UsageRecord {
  id: string;
  timestamp: string;
  sourceId: string;
  sourceType: SourceType;
  provider: string;
  model: string;
  accountLabel?: string;
  sessionId?: string;
  project?: string;
  tokens: TokenBreakdown;
  costOverrideUsd?: number;
  currency: 'USD';
  metadata?: Record<string, unknown>;
}

export interface PricedUsageRecord extends UsageRecord {
  costUsd: number;
  calculatedCostUsd: number;
  costPicoUsd: string;
  pricingStatus: 'priced' | 'override' | 'unpriced';
  matchedRuleId?: string;
}

export interface StructuredError {
  code: string;
  params?: Record<string, string | number>;
  message: string;
}

export interface IngestionDiagnostic {
  parsedCount: number;
  skippedCount: number;
  duplicateCount: number;
  errors: StructuredError[];
  warnings: StructuredError[];
  unpricedModels: string[];
}

export interface ParseResult {
  records: UsageRecord[];
  diagnostics: IngestionDiagnostic;
}

export type BuiltinFormat =
  | 'auto'
  | 'antigravity'
  | 'claude'
  | 'codex'
  | 'hermes'
  | 'json'
  | 'jsonl'
  | 'csv';

export interface ParseUsageOptions {
  format?: BuiltinFormat;
  sourceId?: string;
  sourceType?: SourceType;
  provider?: string;
  filePath?: string;
}

export type ApiAuthConfig =
  | { mode: 'none' }
  | { mode: 'bearer'; token: string }
  | { mode: 'header'; headerName: string; token: string }
  | { mode: 'query'; paramName: string; token: string };

export type ApiPaginationConfig =
  | { mode: 'none' }
  | {
      mode: 'cursor';
      cursorParam?: string;
      cursorPath: string;
      hasMorePath?: string;
      maxPages?: number;
    }
  | {
      mode: 'next-url';
      nextUrlPath: string;
      maxPages?: number;
    }
  | {
      mode: 'page';
      pageParam?: string;
      startPage?: number;
      limitParam?: string;
      limit?: number;
      hasMorePath?: string;
      maxPages?: number;
    }
  | {
      mode: 'offset';
      offsetParam?: string;
      limitParam?: string;
      limit?: number;
      totalPath?: string;
      hasMorePath?: string;
      maxPages?: number;
    };

export type CustomSourceInput =
  | {
      kind: 'file';
      path: string;
      format?: 'json' | 'jsonl' | 'csv' | 'auto';
    }
  | {
      kind: 'directory';
      path: string;
      pattern?: string;
      recursive?: boolean;
      format?: BuiltinFormat;
    }
  | {
      kind: 'api';
      url: string;
      method?: 'GET' | 'POST';
      headers?: Record<string, string>;
      queryParams?: Record<string, string>;
      body?: unknown;
      auth?: ApiAuthConfig;
      pagination?: ApiPaginationConfig;
      preset?:
        | 'openai-usage'
        | 'anthropic-usage'
        | 'openrouter-usage'
        | 'litellm-usage'
        | 'generic-json';
    };

export interface CustomSourceExtractConfig {
  recordsPath?: string;
  flattenPath?: string;
  csvDelimiter?: string;
  skipInvalidRecords?: boolean;
  filter?: {
    field: string;
    equals?: unknown;
    exists?: boolean;
  };
}

export interface CustomSourceMappingConfig {
  timestamp: string | string[];
  timestampFormat?: 'iso' | 'unix-s' | 'unix-ms' | 'auto';
  recordId?: string | string[];
  model?: string | string[];
  provider?: string | string[];
  accountLabel?: string | string[];
  sessionId?: string | string[];
  project?: string | string[];
  inputTokens?: string | string[];
  outputTokens?: string | string[];
  cacheReadTokens?: string | string[];
  cacheWriteTokens?: string | string[];
  reasoningTokens?: string | string[];
  totalTokens?: string | string[];
  costUsd?: string | string[];
  inputIncludesCacheRead?: boolean;
  outputIncludesReasoning?: boolean;
  defaults?: {
    model?: string;
    provider?: string;
    accountLabel?: string;
    project?: string;
  };
}

export interface CustomSourceConfig {
  id: string;
  name: string;
  enabled?: boolean;
  sourceType?: SourceType;
  provider?: string;
  input: CustomSourceInput;
  extract?: CustomSourceExtractConfig;
  mapping: CustomSourceMappingConfig;
}

export interface SourcesConfigFile {
  version: 1;
  sources: CustomSourceConfig[];
}

export interface ModelPricingRate {
  id: string;
  provider?: string;
  match?: string[];
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M?: number;
  cacheWritePer1M?: number;
  reasoningPer1M?: number;
  notes?: string;
}

export interface PricingConfigFile {
  version: 1;
  replaceDefaults?: boolean;
  models: ModelPricingRate[];
}

export interface PricingCatalog {
  defaults: ModelPricingRate[];
  overrides: ModelPricingRate[];
  effective: ModelPricingRate[];
  replaceDefaults: boolean;
}

export interface UsageFilter {
  from?: string;
  to?: string;
  sources?: string[];
  providers?: string[];
  models?: string[];
  search?: string;
}

export interface UsageSummary {
  recordCount: number;
  tokens: TokenBreakdown;
  totalCostUsd: number;
  calculatedCostUsd: number;
  overrideCostUsd: number;
  costPicoUsd: string;
  calculatedCostPicoUsd: string;
  overrideCostPicoUsd: string;
  pricedCount: number;
  unpricedCount: number;
  overrideCount: number;
  unpricedTokens: number;
  unpricedModels: string[];
  distinctModels: string[];
  distinctSources: string[];
  distinctProviders: string[];
  dateRange: {
    min?: string;
    max?: string;
  };
}

export type BreakdownBy =
  | 'model'
  | 'source'
  | 'provider'
  | 'day'
  | 'week'
  | 'month'
  | 'account'
  | 'project';

export interface BreakdownRow {
  key: string;
  label: string;
  recordCount: number;
  tokens: TokenBreakdown;
  totalCostUsd: number;
  costPicoUsd: string;
  pricedCount: number;
  unpricedCount: number;
  overrideCount: number;
  sharePct: number;
}

export interface UnifiedConfigFile {
  version?: 1;
  sourcesConfigPath?: string;
  pricingConfigPath?: string;
  sources?: CustomSourceConfig[];
  pricing?: PricingConfigFile;
  inputs?: string[];
}
