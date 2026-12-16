import { useMemo, useRef, useState } from 'react';
import {
  BUILTIN_AGENTIC_APPS,
  validateSourcesConfig,
  type BuiltinFormat,
  type CustomSourceConfig,
  type IngestionDiagnostic,
  type SourcesConfigFile,
  type StructuredError,
} from '@tokenuse/core';
import type { DiscoveredAppEntry } from '../data/apiClient.js';
import type { AppMode } from '../data/useTokenUseStore.js';
import { useI18n } from '../i18n/I18nContext.js';
import { InfoTip } from './InfoTip.js';

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const DEFAULT_CUSTOM_JSON = JSON.stringify(
  {
    id: 'custom-gateway',
    name: 'Custom LLM Gateway',
    enabled: true,
    sourceType: 'custom',
    provider: 'custom',
    input: { kind: 'file', path: 'custom.jsonl', format: 'jsonl' },
    mapping: {
      timestamp: 'timestamp',
      timestampFormat: 'auto',
      model: 'model',
      inputTokens: 'input_tokens',
      outputTokens: 'output_tokens',
      cacheReadTokens: 'cached_tokens',
      costUsd: 'cost_usd',
    },
  },
  null,
  2,
);

export function SourcesImportPanel({
  mode = 'local',
  sources,
  discoveredApps = [],
  discoverAvailable = false,
  discoveringApps = false,
  lastDiagnostic,
  onIngestContent,
  onSaveSources,
  onRefreshDiscover,
  onToggleAgenticApp,
  onEnableDetectedApps,
  onToggleSourceEnabled,
  onRemoveSource,
  onError,
  disabled,
}: {
  mode?: AppMode;
  sources: CustomSourceConfig[];
  discoveredApps?: DiscoveredAppEntry[];
  discoverAvailable?: boolean;
  discoveringApps?: boolean;
  lastDiagnostic: IngestionDiagnostic | null;
  onIngestContent: (payload: {
    format?: BuiltinFormat;
    content: string;
    sourceId?: string;
    filePath?: string;
    sourceConfig?: CustomSourceConfig;
    replace?: boolean;
  }) => Promise<boolean>;
  onSaveSources: (config: SourcesConfigFile) => Promise<boolean>;
  onRefreshDiscover?: () => Promise<void>;
  onToggleAgenticApp?: (source: CustomSourceConfig) => Promise<boolean>;
  onEnableDetectedApps?: () => Promise<boolean>;
  onToggleSourceEnabled?: (id: string) => Promise<boolean>;
  onRemoveSource?: (id: string) => Promise<boolean>;
  onError: (err: StructuredError) => void;
  disabled?: boolean;
}) {
  const { t, formatNumber } = useI18n();
  const usageFileRef = useRef<HTMLInputElement | null>(null);
  const sourcesFileRef = useRef<HTMLInputElement | null>(null);

  const [dragActive, setDragActive] = useState(false);
  const [format, setFormat] = useState<BuiltinFormat>('auto');
  const [sourceId, setSourceId] = useState('');
  const [pasteContent, setPasteContent] = useState('');
  const [replaceDataset, setReplaceDataset] = useState(false);
  const [selectedLocalAppId, setSelectedLocalAppId] = useState<string | null>(
    null,
  );

  const agenticAppEntries = useMemo<DiscoveredAppEntry[]>(() => {
    if (mode === 'server' && discoverAvailable && discoveredApps.length > 0) {
      return discoveredApps;
    }
    return BUILTIN_AGENTIC_APPS.map((preset) => ({
      source: preset.source,
      exists: false,
      fileCount: 0,
    }));
  }, [mode, discoverAvailable, discoveredApps]);

  const configuredMap = useMemo(
    () => new Map(sources.map((s) => [s.id, s])),
    [sources],
  );

  const hasEnableableDetected =
    mode === 'server' &&
    discoverAvailable &&
    agenticAppEntries.some((entry) => {
      if (!entry.exists || entry.fileCount <= 0) return false;
      const existing = configuredMap.get(entry.source.id);
      return !existing || existing.enabled === false;
    });

  // Custom declarative source form + JSON
  const [customId, setCustomId] = useState('custom-gateway');
  const [customName, setCustomName] = useState('Custom LLM Gateway');
  const [customFormat, setCustomFormat] = useState<'json' | 'jsonl' | 'csv'>(
    'jsonl',
  );
  const [customRecordsPath, setCustomRecordsPath] = useState('');
  const [customTimestampPath, setCustomTimestampPath] = useState('timestamp');
  const [customTimestampFormat, setCustomTimestampFormat] = useState<
    'auto' | 'iso' | 'unix-s' | 'unix-ms'
  >('auto');
  const [customModelPath, setCustomModelPath] = useState('model');
  const [customInputPath, setCustomInputPath] = useState('input_tokens');
  const [customOutputPath, setCustomOutputPath] = useState('output_tokens');
  const [customCacheReadPath, setCustomCacheReadPath] =
    useState('cached_tokens');
  const [customCostPath, setCustomCostPath] = useState('cost_usd');
  const [customJson, setCustomJson] = useState(DEFAULT_CUSTOM_JSON);
  const [customSamplePayload, setCustomSamplePayload] = useState('');

  const syncFormToJson = (next: {
    id?: string;
    name?: string;
    format?: 'json' | 'jsonl' | 'csv';
    recordsPath?: string;
    timestamp?: string;
    timestampFormat?: 'auto' | 'iso' | 'unix-s' | 'unix-ms';
    model?: string;
    inputTokens?: string;
    outputTokens?: string;
    cacheReadTokens?: string;
    costUsd?: string;
  }) => {
    const cfg: CustomSourceConfig = {
      id: (next.id ?? customId).trim() || 'custom-source',
      name: (next.name ?? customName).trim() || 'Custom Source',
      enabled: true,
      sourceType: 'custom',
      provider: 'custom',
      input: {
        kind: 'file',
        path: `custom.${next.format ?? customFormat}`,
        format: next.format ?? customFormat,
      },
      extract: (next.recordsPath ?? customRecordsPath).trim()
        ? { recordsPath: (next.recordsPath ?? customRecordsPath).trim() }
        : undefined,
      mapping: {
        timestamp: (next.timestamp ?? customTimestampPath).trim() || 'timestamp',
        timestampFormat: next.timestampFormat ?? customTimestampFormat,
        model: (next.model ?? customModelPath).trim() || undefined,
        inputTokens: (next.inputTokens ?? customInputPath).trim() || undefined,
        outputTokens:
          (next.outputTokens ?? customOutputPath).trim() || undefined,
        cacheReadTokens:
          (next.cacheReadTokens ?? customCacheReadPath).trim() || undefined,
        costUsd: (next.costUsd ?? customCostPath).trim() || undefined,
      },
    };
    setCustomJson(JSON.stringify(cfg, null, 2));
  };

  const handleUsageFile = async (file: File) => {
    const text = await file.text();
    setPasteContent(text);
    await onIngestContent({
      format,
      content: text,
      sourceId: sourceId.trim() || undefined,
      filePath: file.name,
      replace: replaceDataset,
    });
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    if (disabled) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleUsageFile(file);
    }
  };

  const handleIngestPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteContent.trim()) return;
    await onIngestContent({
      format,
      content: pasteContent,
      sourceId: sourceId.trim() || undefined,
      replace: replaceDataset,
    });
  };

  const handleImportSourcesConfig = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const validation = validateSourcesConfig(parsed);
      if (!validation.valid || !validation.value) {
        onError(
          validation.errors[0] ?? {
            code: 'ERR_INVALID_SOURCES_CONFIG',
            message: 'Invalid sources configuration',
          },
        );
        return;
      }
      await onSaveSources(validation.value);
    } catch {
      onError({
        code: 'ERR_INVALID_JSON',
        message: 'Invalid JSON file',
      });
    } finally {
      e.target.value = '';
    }
  };

  const parseCustomConfigFromJson = (): CustomSourceConfig | null => {
    try {
      const parsed = JSON.parse(customJson) as CustomSourceConfig;
      const candidate: SourcesConfigFile = {
        version: 1,
        sources: [parsed],
      };
      const validation = validateSourcesConfig(candidate);
      if (!validation.valid || !validation.value) {
        onError(
          validation.errors[0] ?? {
            code: 'ERR_INVALID_SOURCES_CONFIG',
            message: 'Invalid custom source configuration',
          },
        );
        return null;
      }
      return validation.value.sources[0];
    } catch {
      onError({
        code: 'ERR_INVALID_JSON',
        message: 'Invalid JSON in custom source editor',
      });
      return null;
    }
  };

  const handleSaveCustomSource = async () => {
    const cfg = parseCustomConfigFromJson();
    if (!cfg) return;
    const nextSources = [
      ...sources.filter((s) => s.id !== cfg.id),
      cfg,
    ];
    await onSaveSources({ version: 1, sources: nextSources });
  };

  const handleTestCustomIngest = async () => {
    const cfg = parseCustomConfigFromJson();
    if (!cfg || !customSamplePayload.trim()) return;
    await onIngestContent({
      content: customSamplePayload,
      sourceConfig: cfg,
      replace: replaceDataset,
    });
  };

  return (
    <div className="panel-stack" data-testid="sources-panel">
      <section className="card panel-stack" data-testid="agentic-apps-card">
        <div className="card-header">
          <div>
            <h2 className="card-title">{t('sources.appsTitle')}</h2>
            <p className="card-subtitle">
              {mode === 'server' && discoverAvailable
                ? t('sources.appsSubtitleServer')
                : t('sources.appsSubtitleLocal')}
            </p>
          </div>
          {mode === 'server' && discoverAvailable && (
            <div className="inline-actions">
              {onEnableDetectedApps && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => void onEnableDetectedApps()}
                  disabled={disabled || !hasEnableableDetected}
                  data-testid="enable-detected-apps-btn"
                >
                  {t('sources.enableDetected')}
                </button>
              )}
              {onRefreshDiscover && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void onRefreshDiscover()}
                  disabled={disabled || discoveringApps}
                  data-testid="rescan-apps-btn"
                >
                  {t('sources.rescanApps')}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="agentic-apps-grid">
          {agenticAppEntries.map((entry) => {
            const appSource = entry.source;
            const configured = configuredMap.get(appSource.id);
            const isEnabled = Boolean(configured && configured.enabled !== false);
            const isSelectedLocal = selectedLocalAppId === appSource.id;
            const isActive =
              mode === 'server' && discoverAvailable
                ? isEnabled
                : isSelectedLocal;
            const appFormat: BuiltinFormat =
              appSource.input.kind === 'directory' || appSource.input.kind === 'file'
                ? appSource.input.format ?? 'auto'
                : 'auto';
            const appPath =
              appSource.input.kind === 'directory' || appSource.input.kind === 'file'
                ? appSource.input.path
                : '';

            return (
              <article
                key={appSource.id}
                className={`agentic-app-card ${isActive ? 'active' : ''}`}
                data-testid={`agentic-app-${appSource.id}`}
              >
                <div className="agentic-app-header">
                  <strong>{appSource.name}</strong>
                  {mode === 'server' && discoverAvailable ? (
                    <span
                      className={`badge ${
                        entry.exists && entry.fileCount > 0
                          ? 'badge-priced'
                          : 'badge-neutral'
                      }`}
                    >
                      {entry.exists && entry.fileCount > 0
                        ? t('sources.detectedFiles', {
                            count: formatNumber(entry.fileCount),
                          })
                        : entry.exists
                          ? t('sources.folderFound')
                          : t('sources.notDetected')}
                    </span>
                  ) : (
                    <span className="badge badge-neutral">
                      {appFormat.toUpperCase()}
                    </span>
                  )}
                </div>

                {appPath && (
                  <code className="agentic-app-path mono">{appPath}</code>
                )}

                <div className="agentic-app-actions">
                  {mode === 'server' && discoverAvailable && onToggleAgenticApp ? (
                    <button
                      type="button"
                      className={`btn btn-sm ${isEnabled ? 'btn-primary' : ''}`}
                      onClick={() => void onToggleAgenticApp(appSource)}
                      disabled={disabled}
                      aria-pressed={isEnabled}
                      data-testid={`toggle-app-${appSource.id}`}
                    >
                      {isEnabled ? t('sources.appEnabled') : t('sources.appEnable')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`btn btn-sm ${isSelectedLocal ? 'btn-primary' : ''}`}
                      onClick={() => {
                        setSelectedLocalAppId(appSource.id);
                        setFormat(appFormat);
                        setSourceId(appSource.id);
                      }}
                      disabled={disabled}
                      aria-pressed={isSelectedLocal}
                      data-testid={`select-app-${appSource.id}`}
                    >
                      {isSelectedLocal
                        ? t('sources.appSelected')
                        : t('sources.appSelect')}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="card panel-stack">
        <div>
          <h2 className="card-title">{t('sources.title')}</h2>
          <p className="card-subtitle">{t('sources.subtitle')}</p>
        </div>

        <h3 className="card-title">{t('sources.uploadTitle')}</h3>
        <div
          className={`dropzone ${dragActive ? 'active' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => void handleDrop(e)}
          onClick={() => usageFileRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              usageFileRef.current?.click();
            }
          }}
        >
          <p style={{ margin: '0 0 0.6rem' }}>{t('sources.dropHint')}</p>
          <input
            ref={usageFileRef}
            type="file"
            accept=".json,.jsonl,.ndjson,.csv,.txt"
            className="sr-only"
            aria-label={t('sources.chooseFile')}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleUsageFile(file);
              e.target.value = '';
            }}
          />
          <span className="btn btn-sm">{t('sources.chooseFile')}</span>
        </div>

        <form onSubmit={(e) => void handleIngestPaste(e)} className="panel-stack">
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="ingest-format">
                {t('sources.formatLabel')}
              </label>
              <select
                id="ingest-format"
                className="select"
                value={format}
                onChange={(e) => setFormat(e.target.value as BuiltinFormat)}
                disabled={disabled}
              >
                <option value="auto">{t('sources.formatAuto')}</option>
                <option value="antigravity">{t('sources.formatAntigravity')}</option>
                <option value="claude">{t('sources.formatClaude')}</option>
                <option value="codex">{t('sources.formatCodex')}</option>
                <option value="hermes">{t('sources.formatHermes')}</option>
                <option value="json">{t('sources.formatJson')}</option>
                <option value="jsonl">{t('sources.formatJsonl')}</option>
                <option value="csv">{t('sources.formatCsv')}</option>
              </select>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="ingest-source-id">
                {t('sources.sourceIdLabel')}
              </label>
              <input
                id="ingest-source-id"
                type="text"
                className="input"
                placeholder={t('sources.sourceIdPlaceholder')}
                value={sourceId}
                onChange={(e) => setSourceId(e.target.value)}
                disabled={disabled}
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="ingest-paste">
              {t('sources.pasteLabel')}
            </label>
            <textarea
              id="ingest-paste"
              rows={5}
              className="textarea"
              placeholder={t('sources.pastePlaceholder')}
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              disabled={disabled}
              data-testid="ingest-textarea"
            />
          </div>

          <div className="toolbar-row">
            <div className="inline-actions" style={{ gap: '0.35rem' }}>
              <label className="inline-actions" style={{ cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={replaceDataset}
                  onChange={(e) => setReplaceDataset(e.target.checked)}
                  disabled={disabled}
                />
                <span>{t('sources.replaceDataset')}</span>
              </label>
              <InfoTip text={t('tips.replaceDataset')} />
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={disabled || !pasteContent.trim()}
              data-testid="ingest-submit-btn"
            >
              {t('sources.ingestAction')}
            </button>
          </div>
        </form>

        {lastDiagnostic && (
          <div className="alert-banner alert-banner-info" role="status">
            <span>
              {t('sources.ingestResult', {
                parsed: formatNumber(lastDiagnostic.parsedCount),
                duplicates: formatNumber(lastDiagnostic.duplicateCount),
                skipped: formatNumber(lastDiagnostic.skippedCount),
              })}
            </span>
          </div>
        )}
      </section>

      <section className="card panel-stack">
        <div className="card-header">
          <h3 className="card-title">
            {t('sources.configuredTitle', { count: sources.length })}
          </h3>
          <div className="inline-actions">
            <input
              ref={sourcesFileRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(e) => void handleImportSourcesConfig(e)}
              aria-label={t('sources.importConfig')}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => sourcesFileRef.current?.click()}
              disabled={disabled}
            >
              {t('sources.importConfig')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                downloadJson('sources.config.json', { version: 1, sources })
              }
              disabled={disabled}
            >
              {t('sources.exportConfig')}
            </button>
          </div>
        </div>

        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('sources.customId')}</th>
                <th>{t('sources.customName')}</th>
                <th>{t('tables.type')}</th>
                <th>{t('tables.provider')}</th>
                <th>{t('tables.status')}</th>
                {(onToggleSourceEnabled || onRemoveSource) && (
                  <th>{t('tables.actions')}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {sources.map((src) => (
                <tr key={src.id}>
                  <td className="mono">{src.id}</td>
                  <td>{src.name}</td>
                  <td>
                    <span className="badge badge-neutral">
                      {src.input.kind === 'file'
                        ? t('sources.kindFile')
                        : src.input.kind === 'directory'
                          ? t('sources.kindDirectory')
                          : t('sources.kindApi')}
                    </span>
                  </td>
                  <td>{src.provider ?? '—'}</td>
                  <td>
                    <span
                      className={`badge ${src.enabled === false ? 'badge-unpriced' : 'badge-priced'}`}
                    >
                      {src.enabled === false
                        ? t('status.disabled')
                        : t('status.enabled')}
                    </span>
                  </td>
                  {(onToggleSourceEnabled || onRemoveSource) && (
                    <td>
                      <div className="inline-actions">
                        {onToggleSourceEnabled && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void onToggleSourceEnabled(src.id)}
                            disabled={disabled}
                            data-testid={`toggle-source-${src.id}`}
                          >
                            {src.enabled === false
                              ? t('sources.toggleEnable')
                              : t('sources.toggleDisable')}
                          </button>
                        )}
                        {onRemoveSource && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void onRemoveSource(src.id)}
                            disabled={disabled}
                            data-testid={`remove-source-${src.id}`}
                          >
                            {t('sources.removeSource')}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card panel-stack">
        <h3 className="card-title">{t('sources.customTitle')}</h3>

        <div className="form-grid">
          <div className="field">
            <label className="field-label" htmlFor="custom-id">
              {t('sources.customId')}
            </label>
            <input
              id="custom-id"
              type="text"
              className="input"
              value={customId}
              onChange={(e) => {
                setCustomId(e.target.value);
                syncFormToJson({ id: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="custom-name">
              {t('sources.customName')}
            </label>
            <input
              id="custom-name"
              type="text"
              className="input"
              value={customName}
              onChange={(e) => {
                setCustomName(e.target.value);
                syncFormToJson({ name: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="custom-format">
              {t('sources.customFormat')}
            </label>
            <select
              id="custom-format"
              className="select"
              value={customFormat}
              onChange={(e) => {
                const next = e.target.value as 'json' | 'jsonl' | 'csv';
                setCustomFormat(next);
                syncFormToJson({ format: next });
              }}
              disabled={disabled}
            >
              <option value="jsonl">{t('sources.formatJsonl')}</option>
              <option value="json">{t('sources.formatJson')}</option>
              <option value="csv">{t('sources.formatCsv')}</option>
            </select>
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-records-path">
                {t('sources.customRecordsPath')}
              </label>
              <InfoTip text={t('tips.recordsPath')} />
            </div>
            <input
              id="custom-records-path"
              type="text"
              className="input mono"
              value={customRecordsPath}
              onChange={(e) => {
                setCustomRecordsPath(e.target.value);
                syncFormToJson({ recordsPath: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-ts-path">
                {t('sources.customTimestampPath')}
              </label>
              <InfoTip text={t('tips.timestampPath')} />
            </div>
            <input
              id="custom-ts-path"
              type="text"
              className="input mono"
              value={customTimestampPath}
              onChange={(e) => {
                setCustomTimestampPath(e.target.value);
                syncFormToJson({ timestamp: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-ts-format">
                {t('sources.customTimestampFormat')}
              </label>
              <InfoTip text={t('tips.timestampFormat')} />
            </div>
            <select
              id="custom-ts-format"
              className="select"
              value={customTimestampFormat}
              onChange={(e) => {
                const next = e.target.value as
                  | 'auto'
                  | 'iso'
                  | 'unix-s'
                  | 'unix-ms';
                setCustomTimestampFormat(next);
                syncFormToJson({ timestampFormat: next });
              }}
              disabled={disabled}
            >
              <option value="auto">{t('sources.formatAuto')}</option>
              <option value="iso">{t('sources.tsFormatIso')}</option>
              <option value="unix-s">{t('sources.tsFormatUnixS')}</option>
              <option value="unix-ms">{t('sources.tsFormatUnixMs')}</option>
            </select>
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-model-path">
                {t('sources.customModelPath')}
              </label>
              <InfoTip text={t('tips.modelPath')} />
            </div>
            <input
              id="custom-model-path"
              type="text"
              className="input mono"
              value={customModelPath}
              onChange={(e) => {
                setCustomModelPath(e.target.value);
                syncFormToJson({ model: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-input-path">
                {t('sources.customInputPath')}
              </label>
              <InfoTip text={t('tips.tokenPaths')} />
            </div>
            <input
              id="custom-input-path"
              type="text"
              className="input mono"
              value={customInputPath}
              onChange={(e) => {
                setCustomInputPath(e.target.value);
                syncFormToJson({ inputTokens: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="custom-output-path">
              {t('sources.customOutputPath')}
            </label>
            <input
              id="custom-output-path"
              type="text"
              className="input mono"
              value={customOutputPath}
              onChange={(e) => {
                setCustomOutputPath(e.target.value);
                syncFormToJson({ outputTokens: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-cache-path">
                {t('sources.customCacheReadPath')}
              </label>
              <InfoTip text={t('tips.tokenPaths')} />
            </div>
            <input
              id="custom-cache-path"
              type="text"
              className="input mono"
              value={customCacheReadPath}
              onChange={(e) => {
                setCustomCacheReadPath(e.target.value);
                syncFormToJson({ cacheReadTokens: e.target.value });
              }}
              disabled={disabled}
            />
          </div>

          <div className="field">
            <div className="field-label-row">
              <label className="field-label" htmlFor="custom-cost-path">
                {t('sources.customCostPath')}
              </label>
              <InfoTip text={t('tips.costPath')} />
            </div>
            <input
              id="custom-cost-path"
              type="text"
              className="input mono"
              value={customCostPath}
              onChange={(e) => {
                setCustomCostPath(e.target.value);
                syncFormToJson({ costUsd: e.target.value });
              }}
              disabled={disabled}
            />
          </div>
        </div>

        <div className="field">
          <div className="field-label-row">
            <label className="field-label" htmlFor="custom-source-json">
              {t('sources.customJsonLabel')}
            </label>
            <InfoTip text={t('tips.customJson')} />
          </div>
          <textarea
            id="custom-source-json"
            rows={8}
            className="textarea"
            value={customJson}
            onChange={(e) => setCustomJson(e.target.value)}
            disabled={disabled}
            data-testid="custom-source-json"
          />
        </div>

        <div className="inline-actions">
          <button
            type="button"
            className="btn"
            onClick={() => void handleSaveCustomSource()}
            disabled={disabled}
            data-testid="save-custom-source-btn"
          >
            {t('sources.saveCustomSource')}
          </button>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="custom-sample-payload">
            {t('sources.testCustomPayload')}
          </label>
          <textarea
            id="custom-sample-payload"
            rows={4}
            className="textarea"
            value={customSamplePayload}
            onChange={(e) => setCustomSamplePayload(e.target.value)}
            disabled={disabled}
            data-testid="custom-sample-payload"
          />
        </div>

        <div className="inline-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleTestCustomIngest()}
            disabled={disabled || !customSamplePayload.trim()}
            data-testid="ingest-custom-source-btn"
          >
            {t('sources.testCustomAction')}
          </button>
        </div>
      </section>
    </div>
  );
}
