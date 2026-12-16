import { useMemo, useState } from 'react';
import { BUILTIN_AGENTIC_APPS, type CustomSourceConfig } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';
import type { FilterState } from '../data/useTokenUseStore.js';

export function FilterBar({
  filters,
  options,
  configuredSources,
  hasActiveFilters,
  onChange,
  onReset,
  onManageSources,
  disabled,
}: {
  filters: FilterState;
  options: {
    sources: string[];
    providers: string[];
    models: string[];
  };
  configuredSources?: CustomSourceConfig[];
  hasActiveFilters: boolean;
  onChange: (patch: Partial<FilterState>) => void;
  onReset: () => void;
  onManageSources?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const sourceLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const app of BUILTIN_AGENTIC_APPS) {
      map.set(app.id, app.name);
    }
    for (const src of configuredSources ?? []) {
      if (src.id && src.name) {
        map.set(src.id, src.name);
      }
    }
    return map;
  }, [configuredSources]);

  return (
    <section className="card" aria-label={t('filters.title')}>
      <div className="filter-header">
        <h2 className="card-title">{t('filters.title')}</h2>
        <div className="inline-actions">
          <button
            type="button"
            className="btn btn-sm filter-toggle-mobile"
            onClick={() => setMobileExpanded((prev) => !prev)}
            aria-expanded={mobileExpanded}
          >
            {mobileExpanded ? t('filters.toggleHide') : t('filters.toggleShow')}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onReset}
            disabled={disabled || !hasActiveFilters}
            data-testid="reset-filters-btn"
          >
            {t('filters.reset')}
          </button>
        </div>
      </div>

      {(options.sources.length > 0 || onManageSources) && (
        <div
          className="app-switcher"
          role="group"
          aria-label={t('filters.appSwitcherLabel')}
          data-testid="app-switcher"
        >
          <button
            type="button"
            className="app-pill"
            aria-pressed={!filters.source}
            onClick={() => onChange({ source: '' })}
            disabled={disabled}
            data-testid="app-pill-all"
          >
            {t('filters.allApps')}
          </button>
          {options.sources.map((src) => (
            <button
              key={src}
              type="button"
              className="app-pill"
              aria-pressed={filters.source === src}
              onClick={() =>
                onChange({ source: filters.source === src ? '' : src })
              }
              disabled={disabled}
              data-testid={`app-pill-${src}`}
            >
              {sourceLabelMap.get(src) ?? src}
            </button>
          ))}
          {onManageSources && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onManageSources}
              disabled={disabled}
              data-testid="manage-apps-btn"
            >
              {t('filters.manageApps')}
            </button>
          )}
        </div>
      )}

      <div
        className={`filter-grid ${mobileExpanded ? '' : 'collapsed-mobile'}`}
      >
        <div className="field">
          <label className="field-label" htmlFor="filter-from">
            {t('filters.from')}
          </label>
          <input
            id="filter-from"
            type="date"
            className="input"
            value={filters.from}
            onChange={(e) => onChange({ from: e.target.value })}
            disabled={disabled}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="filter-to">
            {t('filters.to')}
          </label>
          <input
            id="filter-to"
            type="date"
            className="input"
            value={filters.to}
            onChange={(e) => onChange({ to: e.target.value })}
            disabled={disabled}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="filter-source">
            {t('filters.source')}
          </label>
          <select
            id="filter-source"
            className="select"
            value={filters.source}
            onChange={(e) => onChange({ source: e.target.value })}
            disabled={disabled}
          >
            <option value="">{t('filters.allSources')}</option>
            {options.sources.map((src) => (
              <option key={src} value={src}>
                {src}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="filter-provider">
            {t('filters.provider')}
          </label>
          <select
            id="filter-provider"
            className="select"
            value={filters.provider}
            onChange={(e) => onChange({ provider: e.target.value })}
            disabled={disabled}
          >
            <option value="">{t('filters.allProviders')}</option>
            {options.providers.map((prov) => (
              <option key={prov} value={prov}>
                {prov}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="filter-model">
            {t('filters.model')}
          </label>
          <select
            id="filter-model"
            className="select"
            value={filters.model}
            onChange={(e) => onChange({ model: e.target.value })}
            disabled={disabled}
          >
            <option value="">{t('filters.allModels')}</option>
            {options.models.map((mdl) => (
              <option key={mdl} value={mdl}>
                {mdl}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="filter-search">
            {t('filters.search')}
          </label>
          <input
            id="filter-search"
            type="search"
            className="input"
            placeholder={t('filters.searchPlaceholder')}
            value={filters.search}
            onChange={(e) => onChange({ search: e.target.value })}
            disabled={disabled}
          />
        </div>
      </div>
    </section>
  );
}
