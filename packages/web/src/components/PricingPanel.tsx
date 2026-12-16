import { useMemo, useRef, useState } from 'react';
import {
  resolveModelPricing,
  validatePricingConfig,
  type ModelPricingRate,
  type PricingCatalog,
  type PricingConfigFile,
  type StructuredError,
} from '@tokenuse/core';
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

function inferProviderHint(model: string): string {
  const lower = model.trim().toLowerCase();
  if (lower.startsWith('claude')) return 'anthropic';
  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4') ||
    lower.startsWith('codex')
  ) {
    return 'openai';
  }
  if (lower.startsWith('gemini') || lower.startsWith('gemma')) return 'google';
  if (lower.startsWith('deepseek')) return 'deepseek';
  return '';
}

export function PricingPanel({
  catalog,
  currentConfig,
  usedModels = [],
  unpricedModels = [],
  savedFlag,
  onSavePricing,
  onError,
  disabled,
}: {
  catalog: PricingCatalog;
  currentConfig: PricingConfigFile;
  usedModels?: string[];
  unpricedModels?: string[];
  savedFlag: boolean;
  onSavePricing: (config: PricingConfigFile) => Promise<boolean>;
  onError: (err: StructuredError) => void;
  disabled?: boolean;
}) {
  const { t, formatUsd } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelIdInputRef = useRef<HTMLInputElement | null>(null);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState<'all' | 'used'>('all');

  const [modelId, setModelId] = useState('');
  const [provider, setProvider] = useState('');
  const [inputPer1M, setInputPer1M] = useState('0');
  const [outputPer1M, setOutputPer1M] = useState('0');
  const [cacheReadPer1M, setCacheReadPer1M] = useState('');
  const [cacheWritePer1M, setCacheWritePer1M] = useState('');
  const [reasoningPer1M, setReasoningPer1M] = useState('');
  const [notes, setNotes] = useState('');
  const [editedRuleId, setEditedRuleId] = useState<string | null>(null);
  const [matchPatterns, setMatchPatterns] = useState<string[] | undefined>(
    undefined,
  );

  const overrideIds = new Set(
    catalog.overrides.map((m) => m.id.toLowerCase()),
  );

  const matchedRuleIds = useMemo(() => {
    const ids = new Set<string>();
    for (const mdl of usedModels) {
      const rule = resolveModelPricing(mdl, catalog);
      if (rule) {
        ids.add(rule.id.toLowerCase());
      }
    }
    return ids;
  }, [usedModels, catalog]);

  const scopedRules = useMemo(
    () =>
      scope === 'used'
        ? catalog.effective.filter((rule) =>
            matchedRuleIds.has(rule.id.toLowerCase()),
          )
        : catalog.effective,
    [scope, catalog.effective, matchedRuleIds],
  );

  const usedRuleCount = useMemo(
    () =>
      catalog.effective.filter((rule) =>
        matchedRuleIds.has(rule.id.toLowerCase()),
      ).length,
    [catalog.effective, matchedRuleIds],
  );

  const filteredEffective = scopedRules.filter((rule) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      rule.id.toLowerCase().includes(q) ||
      (rule.provider ?? '').toLowerCase().includes(q) ||
      (rule.notes ?? '').toLowerCase().includes(q)
    );
  });

  const handleSaveRate = async (e: React.FormEvent) => {
    e.preventDefault();
    const rate: ModelPricingRate = {
      id: modelId.trim(),
      provider: provider.trim() || undefined,
      ...(matchPatterns && matchPatterns.length > 0
        ? { match: [...matchPatterns] }
        : {}),
      inputPer1M: Number(inputPer1M),
      outputPer1M: Number(outputPer1M),
      cacheReadPer1M:
        cacheReadPer1M.trim() !== '' ? Number(cacheReadPer1M) : undefined,
      cacheWritePer1M:
        cacheWritePer1M.trim() !== '' ? Number(cacheWritePer1M) : undefined,
      reasoningPer1M:
        reasoningPer1M.trim() !== '' ? Number(reasoningPer1M) : undefined,
      notes: notes.trim() || undefined,
    };

    const nextModels = [
      ...currentConfig.models.filter(
        (m) => m.id.toLowerCase() !== rate.id.toLowerCase(),
      ),
      rate,
    ];

    const ok = await onSavePricing({
      version: 1,
      replaceDefaults: Boolean(currentConfig.replaceDefaults),
      models: nextModels,
    });

    if (ok) {
      setModelId('');
      setProvider('');
      setInputPer1M('0');
      setOutputPer1M('0');
      setCacheReadPer1M('');
      setCacheWritePer1M('');
      setReasoningPer1M('');
      setNotes('');
      setEditedRuleId(null);
      setMatchPatterns(undefined);
    }
  };

  const handleEditRule = (rule: ModelPricingRate) => {
    setEditedRuleId(rule.id);
    setMatchPatterns(rule.match ? [...rule.match] : undefined);
    setModelId(rule.id);
    setProvider(rule.provider ?? '');
    setInputPer1M(String(rule.inputPer1M));
    setOutputPer1M(String(rule.outputPer1M));
    setCacheReadPer1M(
      rule.cacheReadPer1M !== undefined ? String(rule.cacheReadPer1M) : '',
    );
    setCacheWritePer1M(
      rule.cacheWritePer1M !== undefined ? String(rule.cacheWritePer1M) : '',
    );
    setReasoningPer1M(
      rule.reasoningPer1M !== undefined ? String(rule.reasoningPer1M) : '',
    );
    setNotes(rule.notes ?? '');
  };

  const handleRemoveOverride = async (id: string) => {
    await onSavePricing({
      version: 1,
      replaceDefaults: Boolean(currentConfig.replaceDefaults),
      models: currentConfig.models.filter(
        (m) => m.id.toLowerCase() !== id.toLowerCase(),
      ),
    });
  };

  const handleToggleReplaceDefaults = async (checked: boolean) => {
    await onSavePricing({
      version: 1,
      replaceDefaults: checked,
      models: currentConfig.models,
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const validation = validatePricingConfig(parsed);
      if (!validation.valid || !validation.value) {
        onError(
          validation.errors[0] ?? {
            code: 'ERR_INVALID_PRICING_CONFIG',
            message: 'Invalid pricing configuration',
          },
        );
        return;
      }
      await onSavePricing(validation.value);
    } catch {
      onError({
        code: 'ERR_INVALID_JSON',
        message: 'Invalid JSON file',
      });
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="panel-stack" data-testid="pricing-panel">
      <section className="card panel-stack">
        <div className="card-header">
          <div>
            <h2 className="card-title">{t('pricing.title')}</h2>
            <p className="card-subtitle">{t('pricing.subtitle')}</p>
          </div>
          <div className="inline-actions">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={(e) => void handleImportFile(e)}
              aria-label={t('pricing.importJson')}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled}
            >
              {t('pricing.importJson')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                downloadJson('pricing.config.json', currentConfig)
              }
              disabled={disabled}
            >
              {t('pricing.exportJson')}
            </button>
          </div>
        </div>

        <div className="inline-actions" style={{ gap: '0.35rem' }}>
          <label className="inline-actions" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={catalog.replaceDefaults}
              onChange={(e) => void handleToggleReplaceDefaults(e.target.checked)}
              disabled={disabled}
              data-testid="replace-defaults-checkbox"
            />
            <span>{t('pricing.replaceDefaults')}</span>
          </label>
          <InfoTip text={t('tips.replaceDefaults')} />
        </div>

        {savedFlag && (
          <div className="alert-banner alert-banner-info" role="status">
            <span>{t('pricing.savedSuccess')}</span>
          </div>
        )}

        {unpricedModels.length > 0 && (
          <div
            className="unpriced-notice panel-stack"
            style={{ gap: '0.45rem' }}
            data-testid="pricing-unpriced-chips"
          >
            <span>{t('pricing.unpricedModelsTitle')}</span>
            <div className="unpriced-chips">
              {unpricedModels.map((mdl) => (
                <button
                  key={mdl}
                  type="button"
                  className="app-pill mono"
                  onClick={() => {
                    setEditedRuleId(null);
                    setMatchPatterns(undefined);
                    setModelId(mdl);
                    setProvider(inferProviderHint(mdl));
                    modelIdInputRef.current?.focus();
                  }}
                  disabled={disabled}
                >
                  {mdl}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="card panel-stack">
        <h3 className="card-title">{t('pricing.addTitle')}</h3>
        <form onSubmit={(e) => void handleSaveRate(e)} className="panel-stack">
          <div className="form-grid">
            <div className="field">
              <div className="field-label-row">
                <label className="field-label" htmlFor="pricing-model-id">
                  {t('pricing.modelId')}
                </label>
                <InfoTip text={t('tips.modelPattern')} />
              </div>
              <input
                ref={modelIdInputRef}
                id="pricing-model-id"
                type="text"
                className="input"
                placeholder={t('pricing.modelIdPlaceholder')}
                value={modelId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setModelId(nextId);
                  if (
                    editedRuleId &&
                    nextId.trim().toLowerCase() !== editedRuleId.toLowerCase()
                  ) {
                    setEditedRuleId(null);
                    setMatchPatterns(undefined);
                  }
                }}
                disabled={disabled}
                required
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="pricing-provider">
                {t('pricing.provider')}
              </label>
              <input
                id="pricing-provider"
                type="text"
                className="input"
                placeholder={t('pricing.providerPlaceholder')}
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                disabled={disabled}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="pricing-input">
                {t('pricing.inputPer1M')}
              </label>
              <input
                id="pricing-input"
                type="number"
                step="any"
                min="0"
                className="input mono"
                value={inputPer1M}
                onChange={(e) => setInputPer1M(e.target.value)}
                disabled={disabled}
                required
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="pricing-output">
                {t('pricing.outputPer1M')}
              </label>
              <input
                id="pricing-output"
                type="number"
                step="any"
                min="0"
                className="input mono"
                value={outputPer1M}
                onChange={(e) => setOutputPer1M(e.target.value)}
                disabled={disabled}
                required
              />
            </div>

            <div className="field">
              <div className="field-label-row">
                <label className="field-label" htmlFor="pricing-cache-read">
                  {t('pricing.cacheReadPer1M')}
                </label>
                <InfoTip text={t('tips.cacheReadRate')} />
              </div>
              <input
                id="pricing-cache-read"
                type="number"
                step="any"
                min="0"
                className="input mono"
                value={cacheReadPer1M}
                onChange={(e) => setCacheReadPer1M(e.target.value)}
                disabled={disabled}
              />
            </div>

            <div className="field">
              <div className="field-label-row">
                <label className="field-label" htmlFor="pricing-cache-write">
                  {t('pricing.cacheWritePer1M')}
                </label>
                <InfoTip text={t('tips.cacheWriteRate')} />
              </div>
              <input
                id="pricing-cache-write"
                type="number"
                step="any"
                min="0"
                className="input mono"
                value={cacheWritePer1M}
                onChange={(e) => setCacheWritePer1M(e.target.value)}
                disabled={disabled}
              />
            </div>

            <div className="field">
              <div className="field-label-row">
                <label className="field-label" htmlFor="pricing-reasoning">
                  {t('pricing.reasoningPer1M')}
                </label>
                <InfoTip text={t('tips.reasoningRate')} />
              </div>
              <input
                id="pricing-reasoning"
                type="number"
                step="any"
                min="0"
                className="input mono"
                value={reasoningPer1M}
                onChange={(e) => setReasoningPer1M(e.target.value)}
                disabled={disabled}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="pricing-notes">
                {t('pricing.notes')}
              </label>
              <input
                id="pricing-notes"
                type="text"
                className="input"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={disabled}
              />
            </div>
          </div>

          <div className="inline-actions">
            <button
              type="submit"
              className="btn btn-primary"
              disabled={disabled || !modelId.trim()}
              data-testid="save-pricing-btn"
            >
              {t('pricing.saveRate')}
            </button>
          </div>
        </form>
      </section>

      <section className="card panel-stack">
        <div className="card-header">
          <h3 className="card-title">
            {t('pricing.effectiveRates', { count: filteredEffective.length })}
          </h3>
          <div className="inline-actions">
            <div
              className="segmented"
              role="group"
              aria-label={t('pricing.title')}
              data-testid="pricing-scope-toggle"
            >
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={scope === 'all'}
                onClick={() => setScope('all')}
                data-testid="pricing-scope-all"
              >
                {t('pricing.scopeAll', { count: catalog.effective.length })}
              </button>
              <button
                type="button"
                className="segmented-btn"
                aria-pressed={scope === 'used'}
                onClick={() => setScope('used')}
                disabled={usedModels.length === 0}
                data-testid="pricing-scope-used"
              >
                {t('pricing.scopeUsed', { count: usedRuleCount })}
              </button>
            </div>
            <div style={{ minWidth: 220, maxWidth: 320, width: '100%' }}>
              <input
                type="search"
                className="input"
                aria-label={t('pricing.searchPlaceholder')}
                placeholder={t('pricing.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('pricing.modelId')}</th>
                <th>{t('pricing.provider')}</th>
                <th>{t('pricing.ruleTier')}</th>
                <th className="num-cell">{t('pricing.inputPer1M')}</th>
                <th className="num-cell">{t('pricing.outputPer1M')}</th>
                <th className="num-cell">{t('pricing.cacheReadPer1M')}</th>
                <th className="num-cell">{t('pricing.cacheWritePer1M')}</th>
                <th>{t('tables.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {filteredEffective.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>
                    {t('pricing.noUsedRules')}
                  </td>
                </tr>
              ) : (
                filteredEffective.map((rule) => {
                  const isOverride = overrideIds.has(rule.id.toLowerCase());
                  const isInUse = matchedRuleIds.has(rule.id.toLowerCase());
                  return (
                    <tr key={`${isOverride ? 'ovr' : 'def'}-${rule.id}`}>
                      <td className="mono">{rule.id}</td>
                      <td>{rule.provider ?? '—'}</td>
                      <td>
                        <div className="inline-actions" style={{ gap: '0.35rem' }}>
                          <span
                            className={`badge ${isOverride ? 'badge-override' : 'badge-neutral'}`}
                          >
                            {isOverride
                              ? t('pricing.tierOverride')
                              : t('pricing.tierDefault')}
                          </span>
                          {isInUse && (
                            <span className="badge badge-priced">
                              {t('pricing.inUse')}
                            </span>
                          )}
                        </div>
                      </td>
                    <td className="num-cell">{formatUsd(rule.inputPer1M)}</td>
                    <td className="num-cell">{formatUsd(rule.outputPer1M)}</td>
                    <td className="num-cell">
                      {rule.cacheReadPer1M !== undefined
                        ? formatUsd(rule.cacheReadPer1M)
                        : '—'}
                    </td>
                    <td className="num-cell">
                      {rule.cacheWritePer1M !== undefined
                        ? formatUsd(rule.cacheWritePer1M)
                        : '—'}
                    </td>
                    <td>
                      <div className="inline-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => handleEditRule(rule)}
                          disabled={disabled}
                        >
                          {t('pricing.editRate')}
                        </button>
                        {isOverride && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleRemoveOverride(rule.id)}
                            disabled={disabled}
                          >
                            {t('pricing.removeRate')}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
