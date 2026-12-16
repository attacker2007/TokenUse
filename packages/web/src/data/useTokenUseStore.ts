import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  breakdownUsage,
  compareCodeUnits,
  deduplicateUsageRecords,
  filterUsageRecords,
  mergePricingCatalog,
  parseUsageContent,
  parseWithSourceConfig,
  priceRecord,
  redactSourceConfig,
  summarizeUsage,
  validatePricingConfig,
  validateSourcesConfig,
  type BreakdownBy,
  type BreakdownRow,
  type BuiltinFormat,
  type CustomSourceConfig,
  type IngestionDiagnostic,
  type PricedUsageRecord,
  type PricingCatalog,
  type PricingConfigFile,
  type SourcesConfigFile,
  type StructuredError,
  type UsageFilter,
  type UsageRecord,
  type UsageSummary,
} from '@tokenuse/core';
import {
  apiClient,
  ApiRequestError,
  getStoredApiToken,
  setStoredApiToken,
  type DiscoveredAppEntry,
} from './apiClient.js';
import { createSampleDataset } from './sampleData.js';

export type AppMode = 'server' | 'local';
export type TimeGranularity = 'day' | 'week' | 'month';

export interface FilterState {
  from: string;
  to: string;
  source: string;
  provider: string;
  model: string;
  search: string;
}

export const EMPTY_FILTERS: FilterState = {
  from: '',
  to: '',
  source: '',
  provider: '',
  model: '',
  search: '',
};

const EMPTY_SUMMARY: UsageSummary = {
  recordCount: 0,
  tokens: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    total: 0,
  },
  totalCostUsd: 0,
  calculatedCostUsd: 0,
  overrideCostUsd: 0,
  costPicoUsd: '0',
  calculatedCostPicoUsd: '0',
  overrideCostPicoUsd: '0',
  pricedCount: 0,
  unpricedCount: 0,
  overrideCount: 0,
  unpricedTokens: 0,
  unpricedModels: [],
  distinctModels: [],
  distinctSources: [],
  distinctProviders: [],
  dateRange: {},
};

export interface StoreOptions {
  initialMode?: AppMode;
  initialRecords?: UsageRecord[];
  initialPricingConfig?: PricingConfigFile;
  initialSources?: CustomSourceConfig[];
  pageSize?: number;
}

function toUsageFilter(f: FilterState): UsageFilter {
  return {
    from: f.from.trim() || undefined,
    to: f.to.trim() || undefined,
    sources: f.source ? [f.source] : undefined,
    providers: f.provider ? [f.provider] : undefined,
    models: f.model ? [f.model] : undefined,
    search: f.search.trim() || undefined,
  };
}

export function toStructuredError(err: unknown): StructuredError {
  if (err instanceof ApiRequestError) {
    return err.structured;
  }
  if (
    err &&
    typeof err === 'object' &&
    'code' in err &&
    typeof (err as StructuredError).code === 'string'
  ) {
    return err as StructuredError;
  }
  return {
    code: 'UNKNOWN',
    message: err instanceof Error ? err.message : 'Unexpected error',
  };
}

export function useTokenUseStore(options: StoreOptions = {}) {
  const pageSize = options.pageSize ?? 25;

  const [mode, setMode] = useState<AppMode>(options.initialMode ?? 'local');
  const [probingServer, setProbingServer] = useState<boolean>(
    options.initialMode === undefined,
  );
  const [loading, setLoading] = useState<boolean>(
    options.initialMode === undefined || options.initialMode === 'server',
  );
  const [mutating, setMutating] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [liveConnected, setLiveConnected] = useState<boolean>(false);
  const [authRequired, setAuthRequired] = useState<boolean>(false);
  const [apiToken, setApiTokenState] = useState<string>(() => getStoredApiToken());
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);
  const [budgetUsd, setBudgetUsdState] = useState<number | null>(() => {
    try {
      const raw = window.localStorage.getItem('tokenuse.budgetUsd');
      if (!raw) return null;
      const num = Number(raw);
      return Number.isFinite(num) && num > 0 ? num : null;
    } catch {
      return null;
    }
  });
  const [error, setError] = useState<StructuredError | null>(null);
  const [lastDiagnostic, setLastDiagnostic] =
    useState<IngestionDiagnostic | null>(null);
  const [pricingSavedFlag, setPricingSavedFlag] = useState<boolean>(false);

  const [filters, setFiltersState] = useState<FilterState>(EMPTY_FILTERS);
  const [timeGranularity, setTimeGranularity] =
    useState<TimeGranularity>('day');
  const [page, setPage] = useState<number>(1);

  // Local mode state
  const [localRecords, setLocalRecords] = useState<UsageRecord[]>(
    () => options.initialRecords ?? [],
  );
  const [localPricingConfig, setLocalPricingConfig] =
    useState<PricingConfigFile>(
      () =>
        options.initialPricingConfig ?? {
          version: 1,
          replaceDefaults: false,
          models: [],
        },
    );
  const [localSources, setLocalSources] = useState<CustomSourceConfig[]>(() =>
    (options.initialSources ?? []).map(redactSourceConfig),
  );

  // Server mode state
  const [serverSummary, setServerSummary] =
    useState<UsageSummary>(EMPTY_SUMMARY);
  const [serverTimeBreakdown, setServerTimeBreakdown] = useState<
    BreakdownRow[]
  >([]);
  const [serverModelBreakdown, setServerModelBreakdown] = useState<
    BreakdownRow[]
  >([]);
  const [serverSourceBreakdown, setServerSourceBreakdown] = useState<
    BreakdownRow[]
  >([]);
  const [serverRecords, setServerRecords] = useState<PricedUsageRecord[]>([]);
  const [serverTotalRecords, setServerTotalRecords] = useState<number>(0);
  const [serverPricingCatalog, setServerPricingCatalog] =
    useState<PricingCatalog>(() => mergePricingCatalog());
  const [serverSources, setServerSources] = useState<CustomSourceConfig[]>([]);
  const [serverActiveInputs, setServerActiveInputs] = useState<string[]>([]);
  const [serverAllRecordsCount, setServerAllRecordsCount] = useState<number>(0);
  const [serverUnfilteredDateRange, setServerUnfilteredDateRange] = useState<{
    min?: string;
    max?: string;
  }>({});
  const [discoveredApps, setDiscoveredApps] = useState<DiscoveredAppEntry[]>([]);
  const [discoverAvailable, setDiscoverAvailable] = useState<boolean>(false);
  const [discoveringApps, setDiscoveringApps] = useState<boolean>(false);
  const hasLoadedOnceRef = useRef<boolean>(false);

  // Track known options across filter changes in server mode
  const [knownServerOptions, setKnownServerOptions] = useState<{
    sources: string[];
    providers: string[];
    models: string[];
  }>({ sources: [], providers: [], models: [] });

  const usageFilter = useMemo(() => toUsageFilter(filters), [filters]);
  const filtersRef = useRef(usageFilter);
  filtersRef.current = usageFilter;

  const granularityRef = useRef(timeGranularity);
  granularityRef.current = timeGranularity;

  const pageRef = useRef(page);
  pageRef.current = page;

  const fetchServerAll = useCallback(
    async (
      activeFilter: UsageFilter,
      granularity: TimeGranularity,
      activePage: number,
      includeConfig = false,
      silent = false,
    ) => {
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const offset = Math.max(0, (activePage - 1) * pageSize);
        const [summaryRes, timeRes, modelRes, sourceRes, recordsRes] =
          await Promise.all([
            apiClient.getSummary(activeFilter),
            apiClient.getBreakdown(granularity, activeFilter),
            apiClient.getBreakdown('model', activeFilter),
            apiClient.getBreakdown('source', activeFilter),
            apiClient.getRecords(activeFilter, pageSize, offset),
          ]);

        setServerSummary(summaryRes);
        setServerTimeBreakdown(timeRes.items);
        setServerModelBreakdown(modelRes.items);
        setServerSourceBreakdown(sourceRes.items);
        setServerRecords(recordsRes.records);
        setServerTotalRecords(recordsRes.total);
        hasLoadedOnceRef.current = true;

        const isUnfiltered =
          !activeFilter.from &&
          !activeFilter.to &&
          !activeFilter.sources?.length &&
          !activeFilter.providers?.length &&
          !activeFilter.models?.length &&
          !activeFilter.search;

        if (isUnfiltered) {
          setKnownServerOptions({
            sources: [...summaryRes.distinctSources].sort((a, b) =>
              a.localeCompare(b),
            ),
            providers: [...summaryRes.distinctProviders].sort((a, b) =>
              a.localeCompare(b),
            ),
            models: [...summaryRes.distinctModels].sort((a, b) =>
              a.localeCompare(b),
            ),
          });
          setServerAllRecordsCount(summaryRes.recordCount);
          setServerUnfilteredDateRange(summaryRes.dateRange ?? {});
        } else {
          setKnownServerOptions((prev) => ({
            sources: Array.from(
              new Set([...prev.sources, ...summaryRes.distinctSources]),
            ).sort((a, b) => a.localeCompare(b)),
            providers: Array.from(
              new Set([...prev.providers, ...summaryRes.distinctProviders]),
            ).sort((a, b) => a.localeCompare(b)),
            models: Array.from(
              new Set([...prev.models, ...summaryRes.distinctModels]),
            ).sort((a, b) => a.localeCompare(b)),
          }));
        }

        if (includeConfig) {
          const [sourcesRes, pricingRes, metaRes] = await Promise.all([
            apiClient.getSources(),
            apiClient.getPricing(),
            apiClient.getMeta().catch(() => null),
          ]);
          setServerSources(sourcesRes.sources.map(redactSourceConfig));
          setServerActiveInputs(sourcesRes.activeInputs);
          setServerPricingCatalog({
            defaults: pricingRes.defaults,
            overrides: pricingRes.overrides,
            effective: pricingRes.effective,
            replaceDefaults: pricingRes.replaceDefaults,
          });
          if (metaRes) {
            setAuthRequired(Boolean(metaRes.authRequired));
            setLastRefreshedAt(metaRes.lastRefreshedAt);
          }
          void apiClient
            .discoverSources()
            .then((discoverRes) => {
              setDiscoverAvailable(Boolean(discoverRes.available));
              setDiscoveredApps(discoverRes.apps ?? []);
            })
            .catch(() => null);
        }
      } catch (err) {
        setError(toStructuredError(err));
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [pageSize],
  );

  // Probe server health on mount unless initialMode is explicitly set
  useEffect(() => {
    if (options.initialMode === 'local') {
      setProbingServer(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const health = await apiClient.health();
        if (cancelled) return;
        if (health && health.ok) {
          setMode('server');
          setServerAllRecordsCount(health.recordCount ?? 0);
          setProbingServer(false);
          await fetchServerAll(
            filtersRef.current,
            granularityRef.current,
            pageRef.current,
            true,
          );
          return;
        }
      } catch {
        // Server not reachable; switch smoothly to standalone local mode
      }
      if (cancelled) return;
      if (options.initialMode === 'server') {
        setError({
          code: 'ERR_NETWORK',
          message: 'Server unreachable',
        });
      } else {
        setMode('local');
      }
      setProbingServer(false);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [options.initialMode, fetchServerAll]);

  // Re-fetch when filters, granularity, or page change in server mode
  useEffect(() => {
    if (mode !== 'server' || probingServer) return;
    void fetchServerAll(
      usageFilter,
      timeGranularity,
      page,
      false,
      hasLoadedOnceRef.current,
    );
  }, [mode, probingServer, usageFilter, timeGranularity, page, fetchServerAll]);

  // Subscribe to SSE live updates when in server mode
  useEffect(() => {
    if (
      mode !== 'server' ||
      probingServer ||
      typeof EventSource === 'undefined'
    ) {
      setLiveConnected(false);
      return;
    }

    const es = new EventSource('/api/events');
    const handleOpen = () => setLiveConnected(true);
    const handleError = () => setLiveConnected(false);
    const handleUsageUpdated = (evt: MessageEvent) => {
      try {
        const data = JSON.parse(String(evt.data)) as { refreshedAt?: string };
        if (data.refreshedAt) {
          setLastRefreshedAt(data.refreshedAt);
        }
      } catch {
        // ignore parse error
      }
      void fetchServerAll(
        filtersRef.current,
        granularityRef.current,
        pageRef.current,
        true,
        true,
      );
    };

    es.addEventListener('open', handleOpen);
    es.addEventListener('error', handleError);
    es.addEventListener('usage-updated', handleUsageUpdated as EventListener);

    return () => {
      es.removeEventListener('open', handleOpen);
      es.removeEventListener('error', handleError);
      es.removeEventListener('usage-updated', handleUsageUpdated as EventListener);
      es.close();
      setLiveConnected(false);
    };
  }, [mode, probingServer, fetchServerAll]);

  // Local mode derived computations using @tokenuse/core
  const localPricingCatalog = useMemo(
    () => mergePricingCatalog(localPricingConfig),
    [localPricingConfig],
  );

  const localUnfilteredSummary = useMemo(
    () => summarizeUsage(localRecords, localPricingCatalog),
    [localRecords, localPricingCatalog],
  );

  const localSummary = useMemo(
    () => summarizeUsage(localRecords, localPricingCatalog, usageFilter),
    [localRecords, localPricingCatalog, usageFilter],
  );

  const localTimeBreakdown = useMemo(
    () =>
      breakdownUsage(
        localRecords,
        localPricingCatalog,
        timeGranularity as BreakdownBy,
        usageFilter,
      ),
    [localRecords, localPricingCatalog, timeGranularity, usageFilter],
  );

  const localModelBreakdown = useMemo(
    () =>
      breakdownUsage(localRecords, localPricingCatalog, 'model', usageFilter),
    [localRecords, localPricingCatalog, usageFilter],
  );

  const localSourceBreakdown = useMemo(
    () =>
      breakdownUsage(localRecords, localPricingCatalog, 'source', usageFilter),
    [localRecords, localPricingCatalog, usageFilter],
  );

  const localFilteredPricedRecords = useMemo<PricedUsageRecord[]>(() => {
    const filtered = filterUsageRecords(localRecords, usageFilter);
    return filtered
      .map((rec) => priceRecord(rec, localPricingCatalog))
      .sort((a, b) => {
        if (b.timestamp !== a.timestamp) {
          return compareCodeUnits(b.timestamp, a.timestamp);
        }
        return compareCodeUnits(a.id, b.id);
      });
  }, [localRecords, localPricingCatalog, usageFilter]);

  const localPagedRecords = useMemo(() => {
    const start = Math.max(0, (page - 1) * pageSize);
    return localFilteredPricedRecords.slice(start, start + pageSize);
  }, [localFilteredPricedRecords, page, pageSize]);

  // Active values unified across Server & Local modes
  const summary = mode === 'server' ? serverSummary : localSummary;
  const timeBreakdown =
    mode === 'server' ? serverTimeBreakdown : localTimeBreakdown;
  const modelBreakdown =
    mode === 'server' ? serverModelBreakdown : localModelBreakdown;
  const sourceBreakdown =
    mode === 'server' ? serverSourceBreakdown : localSourceBreakdown;
  const pagedRecords = mode === 'server' ? serverRecords : localPagedRecords;
  const totalRecords =
    mode === 'server' ? serverTotalRecords : localFilteredPricedRecords.length;
  const pricingCatalog =
    mode === 'server' ? serverPricingCatalog : localPricingCatalog;
  const sources = mode === 'server' ? serverSources : localSources;

  const hasAnyData =
    mode === 'server'
      ? Math.max(serverAllRecordsCount, serverSummary.recordCount) > 0
      : localRecords.length > 0;

  const hasActiveFilters = Boolean(
    filters.from ||
      filters.to ||
      filters.source ||
      filters.provider ||
      filters.model ||
      filters.search.trim(),
  );

  const filterOptions = useMemo(() => {
    if (mode === 'local') {
      return {
        sources: localUnfilteredSummary.distinctSources,
        providers: localUnfilteredSummary.distinctProviders,
        models: localUnfilteredSummary.distinctModels,
      };
    }
    return knownServerOptions;
  }, [mode, localUnfilteredSummary, knownServerOptions]);

  // Metadata lookup maps for Breakdown tables
  const modelProviders = useMemo(() => {
    const map: Record<string, string> = {};
    for (const rule of pricingCatalog.effective) {
      if (rule.provider && !rule.id.includes('*') && !rule.id.includes('?')) {
        map[rule.id] = rule.provider;
      }
    }
    const sourceRecords =
      mode === 'server' ? serverRecords : localFilteredPricedRecords;
    for (const rec of sourceRecords) {
      if (rec.model && rec.provider) {
        map[rec.model] = rec.provider;
      }
    }
    return map;
  }, [pricingCatalog.effective, mode, serverRecords, localFilteredPricedRecords]);

  const sourceTypes = useMemo(() => {
    const map: Record<string, string> = {};
    for (const src of sources) {
      if (src.id && src.sourceType) {
        map[src.id] = src.sourceType;
      }
    }
    const sourceRecords =
      mode === 'server' ? serverRecords : localFilteredPricedRecords;
    for (const rec of sourceRecords) {
      if (rec.sourceId && rec.sourceType) {
        map[rec.sourceId] = rec.sourceType;
      }
    }
    return map;
  }, [sources, mode, serverRecords, localFilteredPricedRecords]);

  // Actions
  const updateFilters = useCallback((patch: Partial<FilterState>) => {
    setPage(1);
    setFiltersState((prev) => ({ ...prev, ...patch }));
  }, []);

  const resetFilters = useCallback(() => {
    setPage(1);
    setFiltersState(EMPTY_FILTERS);
  }, []);

  const dismissError = useCallback(() => {
    setError(null);
  }, []);

  const retry = useCallback(async () => {
    if (mode === 'server') {
      await fetchServerAll(usageFilter, timeGranularity, page, true);
    } else {
      setError(null);
    }
  }, [mode, fetchServerAll, usageFilter, timeGranularity, page]);

  const switchToLocalMode = useCallback(() => {
    setMode('local');
    setError(null);
    setPage(1);
  }, []);

  const reconnectServer = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const health = await apiClient.health();
      if (health && health.ok) {
        setMode('server');
        setServerAllRecordsCount(health.recordCount ?? 0);
        await fetchServerAll(usageFilter, timeGranularity, 1, true);
        setPage(1);
      }
    } catch (err) {
      setError(toStructuredError(err));
      setLoading(false);
    }
  }, [fetchServerAll, usageFilter, timeGranularity]);

  const loadSampleData = useCallback(() => {
    const sample = createSampleDataset();
    setMode('local');
    setLocalRecords(sample.records);
    setLocalSources(sample.sources.map(redactSourceConfig));
    setLocalPricingConfig(sample.pricing);
    setError(null);
    setLastDiagnostic(null);
    setPage(1);
  }, []);

  const setApiToken = useCallback((token: string) => {
    setStoredApiToken(token);
    setApiTokenState(token.trim());
  }, []);

  const setBudgetUsd = useCallback((nextBudget: number | null) => {
    const valid =
      nextBudget !== null && Number.isFinite(nextBudget) && nextBudget > 0
        ? nextBudget
        : null;
    setBudgetUsdState(valid);
    try {
      if (valid !== null) {
        window.localStorage.setItem('tokenuse.budgetUsd', String(valid));
      } else {
        window.localStorage.removeItem('tokenuse.budgetUsd');
      }
    } catch {
      // ignore storage failures
    }
  }, []);

  const refreshServerData = useCallback(async (): Promise<boolean> => {
    if (mode !== 'server') return false;
    setRefreshing(true);
    setError(null);
    try {
      const res = await apiClient.refresh();
      setLastRefreshedAt(res.refreshedAt);
      setLastDiagnostic(res.diagnostics);
      await fetchServerAll(usageFilter, timeGranularity, page, true, true);
      return true;
    } catch (err) {
      setError(toStructuredError(err));
      return false;
    } finally {
      setRefreshing(false);
    }
  }, [mode, fetchServerAll, usageFilter, timeGranularity, page]);

  const clearLocalData = useCallback(() => {
    setLocalRecords([]);
    setLocalSources([]);
    setLocalPricingConfig({ version: 1, replaceDefaults: false, models: [] });
    setFiltersState(EMPTY_FILTERS);
    setError(null);
    setLastDiagnostic(null);
    setPage(1);
  }, []);

  const ingestContent = useCallback(
    async (payload: {
      format?: BuiltinFormat;
      content: string;
      sourceId?: string;
      filePath?: string;
      sourceConfig?: CustomSourceConfig;
      replace?: boolean;
    }): Promise<boolean> => {
      setError(null);
      setPricingSavedFlag(false);
      if (mode === 'server') {
        setMutating(true);
        try {
          const res = await apiClient.ingestUsage({
            format: payload.format,
            content: payload.content,
            sourceId: payload.sourceId,
            filePath: payload.filePath,
            sourceConfig: payload.sourceConfig,
            replace: payload.replace,
          });
          setLastDiagnostic(res.diagnostics);
          if (
            res.diagnostics.parsedCount === 0 &&
            res.diagnostics.errors.length > 0
          ) {
            setError(res.diagnostics.errors[0]);
            return false;
          }
          await fetchServerAll(usageFilter, timeGranularity, 1, true);
          setPage(1);
          return true;
        } catch (err) {
          setError(toStructuredError(err));
          return false;
        } finally {
          setMutating(false);
        }
      }

      const result = payload.sourceConfig
        ? parseWithSourceConfig(payload.content, payload.sourceConfig)
        : parseUsageContent(payload.content, {
            format: payload.format ?? 'auto',
            sourceId: payload.sourceId?.trim() || undefined,
            filePath: payload.filePath,
          });

      if (result.records.length === 0) {
        if (result.diagnostics.errors.length > 0) {
          setError(result.diagnostics.errors[0]);
        } else if (result.diagnostics.warnings.length > 0) {
          setError(result.diagnostics.warnings[0]);
        } else {
          setError({
            code: 'ERR_NO_RECORDS_FOUND',
            message: 'No valid usage records found',
          });
        }
        return false;
      }

      const combined = payload.replace
        ? result.records
        : [...localRecords, ...result.records];
      const deduped = deduplicateUsageRecords(combined);
      setLocalRecords(deduped.records);
      setLastDiagnostic({
        ...result.diagnostics,
        parsedCount: result.records.length,
        duplicateCount:
          result.diagnostics.duplicateCount + deduped.duplicateCount,
      });
      setPage(1);
      return true;
    },
    [mode, fetchServerAll, usageFilter, timeGranularity, localRecords],
  );

  const savePricingConfig = useCallback(
    async (config: PricingConfigFile): Promise<boolean> => {
      setError(null);
      setPricingSavedFlag(false);
      const validation = validatePricingConfig(config);
      if (!validation.valid || !validation.value) {
        setError(
          validation.errors[0] ?? {
            code: 'ERR_INVALID_PRICING_CONFIG',
            message: 'Invalid pricing configuration',
          },
        );
        return false;
      }

      if (mode === 'server') {
        setMutating(true);
        try {
          await apiClient.putPricing(validation.value);
          await fetchServerAll(usageFilter, timeGranularity, page, true);
          setPricingSavedFlag(true);
          return true;
        } catch (err) {
          setError(toStructuredError(err));
          return false;
        } finally {
          setMutating(false);
        }
      }

      setLocalPricingConfig(validation.value);
      setPricingSavedFlag(true);
      return true;
    },
    [mode, fetchServerAll, usageFilter, timeGranularity, page],
  );

  const saveSourcesConfig = useCallback(
    async (config: SourcesConfigFile): Promise<boolean> => {
      setError(null);
      const validation = validateSourcesConfig(config);
      if (!validation.valid || !validation.value) {
        setError(
          validation.errors[0] ?? {
            code: 'ERR_INVALID_SOURCES_CONFIG',
            message: 'Invalid sources configuration',
          },
        );
        return false;
      }

      if (mode === 'server') {
        setMutating(true);
        try {
          const res = await apiClient.putSources(validation.value);
          setLastDiagnostic(res.diagnostics);
          await fetchServerAll(usageFilter, timeGranularity, 1, true);
          setPage(1);
          return true;
        } catch (err) {
          setError(toStructuredError(err));
          return false;
        } finally {
          setMutating(false);
        }
      }

      setLocalSources(validation.value.sources.map(redactSourceConfig));
      return true;
    },
    [mode, fetchServerAll, usageFilter, timeGranularity],
  );

  const refreshDiscoveredApps = useCallback(async (): Promise<void> => {
    if (mode !== 'server') return;
    setDiscoveringApps(true);
    try {
      const res = await apiClient.discoverSources();
      setDiscoverAvailable(Boolean(res.available));
      setDiscoveredApps(res.apps ?? []);
    } catch {
      // Ignore discovery errors so UI stays resilient
    } finally {
      setDiscoveringApps(false);
    }
  }, [mode]);

  const toggleAgenticApp = useCallback(
    async (presetSource: CustomSourceConfig): Promise<boolean> => {
      const existing = sources.find((s) => s.id === presetSource.id);
      const nextSources = existing
        ? sources.map((s) =>
            s.id === presetSource.id
              ? { ...s, enabled: existing.enabled === false }
              : s,
          )
        : [...sources, { ...structuredClone(presetSource), enabled: true }];
      return saveSourcesConfig({ version: 1, sources: nextSources });
    },
    [sources, saveSourcesConfig],
  );

  const enableDetectedApps = useCallback(async (): Promise<boolean> => {
    const detected = discoveredApps.filter((d) => d.exists && d.fileCount > 0);
    if (detected.length === 0) return true;
    const detectedMap = new Map(detected.map((d) => [d.source.id, d.source]));
    const updatedExisting = sources.map((s) =>
      detectedMap.has(s.id) ? { ...s, enabled: true } : s,
    );
    const existingIds = new Set(updatedExisting.map((s) => s.id));
    const additions = detected
      .filter((d) => !existingIds.has(d.source.id))
      .map((d) => ({ ...structuredClone(d.source), enabled: true }));
    return saveSourcesConfig({
      version: 1,
      sources: [...updatedExisting, ...additions],
    });
  }, [discoveredApps, sources, saveSourcesConfig]);

  const toggleSourceEnabled = useCallback(
    async (id: string): Promise<boolean> => {
      const nextSources = sources.map((s) =>
        s.id === id ? { ...s, enabled: s.enabled === false } : s,
      );
      return saveSourcesConfig({ version: 1, sources: nextSources });
    },
    [sources, saveSourcesConfig],
  );

  const removeSource = useCallback(
    async (id: string): Promise<boolean> => {
      const nextSources = sources.filter((s) => s.id !== id);
      return saveSourcesConfig({ version: 1, sources: nextSources });
    },
    [sources, saveSourcesConfig],
  );

  const getAllFilteredRecordsForExport = useCallback(async (): Promise<
    PricedUsageRecord[]
  > => {
    if (mode === 'local') {
      return localFilteredPricedRecords;
    }
    const chunkLimit = 1000;
    const collected: PricedUsageRecord[] = [];
    let offset = 0;
    let total = serverTotalRecords;
    do {
      const res = await apiClient.getRecords(usageFilter, chunkLimit, offset);
      total = res.total;
      collected.push(...res.records);
      if (res.records.length === 0) {
        break;
      }
      offset += res.records.length;
    } while (collected.length < total);
    return collected;
  }, [mode, localFilteredPricedRecords, serverTotalRecords, usageFilter]);

  const currentPricingConfig: PricingConfigFile = useMemo(
    () => ({
      version: 1,
      replaceDefaults: pricingCatalog.replaceDefaults,
      models: pricingCatalog.overrides,
    }),
    [pricingCatalog],
  );

  const usedModels = useMemo(
    () =>
      mode === 'local'
        ? localUnfilteredSummary.distinctModels
        : knownServerOptions.models,
    [mode, localUnfilteredSummary.distinctModels, knownServerOptions.models],
  );

  const unpricedModels = summary.unpricedModels;
  const unfilteredDateRange =
    mode === 'local'
      ? localUnfilteredSummary.dateRange
      : serverUnfilteredDateRange;

  return {
    mode,
    loading,
    mutating,
    refreshing,
    liveConnected,
    authRequired,
    apiToken,
    lastRefreshedAt,
    budgetUsd,
    error,
    lastDiagnostic,
    pricingSavedFlag,
    filters,
    timeGranularity,
    page,
    pageSize,
    summary,
    timeBreakdown,
    modelBreakdown,
    sourceBreakdown,
    pagedRecords,
    totalRecords,
    pricingCatalog,
    currentPricingConfig,
    sources,
    activeInputs: serverActiveInputs,
    discoveredApps,
    discoverAvailable,
    discoveringApps,
    usedModels,
    unpricedModels,
    unfilteredDateRange,
    hasAnyData,
    hasActiveFilters,
    filterOptions,
    modelProviders,
    sourceTypes,
    setTimeGranularity,
    setPage,
    updateFilters,
    resetFilters,
    dismissError,
    retry,
    switchToLocalMode,
    reconnectServer,
    loadSampleData,
    clearLocalData,
    ingestContent,
    savePricingConfig,
    saveSourcesConfig,
    refreshDiscoveredApps,
    toggleAgenticApp,
    enableDetectedApps,
    toggleSourceEnabled,
    removeSource,
    getAllFilteredRecordsForExport,
    refreshServerData,
    setApiToken,
    setBudgetUsd,
    setError,
  };
}
