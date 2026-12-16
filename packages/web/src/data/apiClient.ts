import type {
  BreakdownBy,
  BreakdownRow,
  CustomSourceConfig,
  IngestionDiagnostic,
  ModelPricingRate,
  PricedUsageRecord,
  PricingConfigFile,
  SourcesConfigFile,
  StructuredError,
  UsageFilter,
  UsageSummary,
} from '@tokenuse/core';

export interface MetaResponse {
  watchEnabled: boolean;
  authRequired: boolean;
  lastRefreshedAt: string;
  hasConfiguredSources: boolean;
}

export interface RefreshResponse {
  ok: boolean;
  refreshedAt: string;
  summary: UsageSummary;
  diagnostics: IngestionDiagnostic;
}

const API_TOKEN_STORAGE_KEY = 'tokenuse.apiToken';

export function getStoredApiToken(): string {
  try {
    return window.sessionStorage.getItem(API_TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setStoredApiToken(token: string): void {
  try {
    const trimmed = token.trim();
    if (trimmed) {
      window.sessionStorage.setItem(API_TOKEN_STORAGE_KEY, trimmed);
    } else {
      window.sessionStorage.removeItem(API_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
export interface HealthResponse {
  ok: boolean;
  version: string;
  recordCount: number;
  webUiAvailable: boolean;
}

export interface BreakdownResponse {
  by: BreakdownBy;
  items: BreakdownRow[];
  summary: UsageSummary;
}

export interface RecordsResponse {
  total: number;
  limit: number;
  offset: number;
  records: PricedUsageRecord[];
}

export interface SourcesResponse {
  sources: CustomSourceConfig[];
  activeInputs: string[];
}

export interface DiscoveredAppEntry {
  source: CustomSourceConfig;
  exists: boolean;
  fileCount: number;
}

export interface DiscoverSourcesResponse {
  available: boolean;
  apps: DiscoveredAppEntry[];
}

export interface PricingResponse {
  defaults: ModelPricingRate[];
  overrides: ModelPricingRate[];
  effective: ModelPricingRate[];
  replaceDefaults: boolean;
}

export interface IngestResponse {
  summary: UsageSummary;
  diagnostics: IngestionDiagnostic;
}

export interface PutSourcesResponse {
  sources: CustomSourceConfig[];
  summary: UsageSummary;
  diagnostics: IngestionDiagnostic;
}

export interface PutPricingResponse {
  defaults: ModelPricingRate[];
  overrides: ModelPricingRate[];
  effective: ModelPricingRate[];
  replaceDefaults: boolean;
  summary: UsageSummary;
}

export class ApiRequestError extends Error {
  readonly structured: StructuredError;
  readonly status: number;

  constructor(structured: StructuredError, status = 0) {
    super(structured.message);
    this.structured = structured;
    this.status = status;
  }
}

export function buildFilterSearchParams(
  filter?: UsageFilter,
  extra?: Record<string, string | number | undefined>,
): string {
  const params = new URLSearchParams();
  if (filter?.from) params.set('from', filter.from);
  if (filter?.to) params.set('to', filter.to);
  if (filter?.sources?.length) {
    for (const s of filter.sources) {
      params.append('source', s);
    }
  }
  if (filter?.providers?.length) {
    for (const p of filter.providers) {
      params.append('provider', p);
    }
  }
  if (filter?.models?.length) {
    for (const m of filter.models) {
      params.append('model', m);
    }
  }
  if (filter?.search) params.set('search', filter.search);

  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== '') {
        params.set(k, String(v));
      }
    }
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getStoredApiToken();
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiRequestError(
      {
        code: 'ERR_NETWORK',
        message: 'Network error while contacting server',
      },
      0,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    if (
      body &&
      typeof body === 'object' &&
      'error' in body &&
      body.error &&
      typeof body.error === 'object'
    ) {
      const err = body.error as Partial<StructuredError>;
      throw new ApiRequestError(
        {
          code: typeof err.code === 'string' ? err.code : 'ERR_API_FAILED',
          params: err.params ?? { status: response.status },
          message:
            typeof err.message === 'string'
              ? err.message
              : `HTTP ${response.status}`,
        },
        response.status,
      );
    }
    throw new ApiRequestError(
      {
        code: 'ERR_API_FAILED',
        params: { status: response.status },
        message: `Request failed with status ${response.status}`,
      },
      response.status,
    );
  }

  return body as T;
}

export const apiClient = {
  health(): Promise<HealthResponse> {
    return requestJson<HealthResponse>('/api/health');
  },
  getMeta(): Promise<MetaResponse> {
    return requestJson<MetaResponse>('/api/meta');
  },
  refresh(): Promise<RefreshResponse> {
    return requestJson<RefreshResponse>('/api/refresh', {
      method: 'POST',
    });
  },
  getSummary(filter?: UsageFilter): Promise<UsageSummary> {
    return requestJson<UsageSummary>(
      `/api/usage/summary${buildFilterSearchParams(filter)}`,
    );
  },
  getBreakdown(
    by: BreakdownBy,
    filter?: UsageFilter,
  ): Promise<BreakdownResponse> {
    return requestJson<BreakdownResponse>(
      `/api/usage/breakdown${buildFilterSearchParams(filter, { by })}`,
    );
  },
  getRecords(
    filter: UsageFilter | undefined,
    limit: number,
    offset: number,
  ): Promise<RecordsResponse> {
    return requestJson<RecordsResponse>(
      `/api/usage/records${buildFilterSearchParams(filter, { limit, offset })}`,
    );
  },
  ingestUsage(payload: {
    format?: string;
    content: string;
    sourceId?: string;
    filePath?: string;
    sourceConfig?: CustomSourceConfig;
    replace?: boolean;
  }): Promise<IngestResponse> {
    return requestJson<IngestResponse>('/api/usage/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getSources(): Promise<SourcesResponse> {
    return requestJson<SourcesResponse>('/api/sources');
  },
  discoverSources(): Promise<DiscoverSourcesResponse> {
    return requestJson<DiscoverSourcesResponse>('/api/sources/discover');
  },
  putSources(config: SourcesConfigFile): Promise<PutSourcesResponse> {
    return requestJson<PutSourcesResponse>('/api/sources', {
      method: 'PUT',
      body: JSON.stringify(config),
    });
  },
  getPricing(): Promise<PricingResponse> {
    return requestJson<PricingResponse>('/api/pricing');
  },
  putPricing(config: PricingConfigFile): Promise<PutPricingResponse> {
    return requestJson<PutPricingResponse>('/api/pricing', {
      method: 'PUT',
      body: JSON.stringify(config),
    });
  },
};
