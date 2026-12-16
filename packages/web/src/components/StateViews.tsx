import type { StructuredError } from '@tokenuse/core';
import { useI18n } from '../i18n/I18nContext.js';

export function ErrorBanner({
  error,
  onRetry,
  onDismiss,
}: {
  error: StructuredError;
  onRetry?: () => void;
  onDismiss: () => void;
}) {
  const { t, translateError } = useI18n();

  return (
    <div
      className="alert-banner"
      role="alert"
      aria-live="assertive"
      data-testid="error-banner"
    >
      <div>
        <strong>{t('states.errorTitle')}:</strong>{' '}
        <span>{translateError(error)}</span>
      </div>
      <div className="inline-actions">
        {onRetry && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onRetry}
          >
            {t('states.retry')}
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={onDismiss}
        >
          {t('states.dismiss')}
        </button>
      </div>
    </div>
  );
}

export function LoadingSkeleton() {
  const { t } = useI18n();
  return (
    <section
      aria-busy="true"
      aria-label={t('states.loading')}
      className="panel-stack"
      data-testid="loading-skeleton"
    >
      <p className="sr-only">{t('states.loading')}</p>
      <div className="kpi-grid">
        {[0, 1, 2, 3].map((idx) => (
          <div className="card" key={idx}>
            <div className="skeleton-box" style={{ height: 14, width: '48%', marginBottom: 10 }} />
            <div className="skeleton-box" style={{ height: 28, width: '72%', marginBottom: 8 }} />
            <div className="skeleton-box" style={{ height: 12, width: '60%' }} />
          </div>
        ))}
      </div>
      <div className="card">
        <div className="skeleton-box" style={{ height: 18, width: '35%', marginBottom: 14 }} />
        <div className="skeleton-box" style={{ height: 200, width: '100%' }} />
      </div>
    </section>
  );
}

export function EmptyState({
  hasAnyData,
  hasActiveFilters,
  onImportClick,
  onLoadSample,
  onResetFilters,
}: {
  hasAnyData: boolean;
  hasActiveFilters: boolean;
  onImportClick: () => void;
  onLoadSample: () => void;
  onResetFilters: () => void;
}) {
  const { t } = useI18n();

  return (
    <section className="card empty-state" data-testid="empty-state">
      <h3>{t('states.emptyTitle')}</h3>
      <p>
        {hasAnyData && hasActiveFilters
          ? t('states.emptyFiltered')
          : t('states.emptyNoData')}
      </p>
      <div className="empty-actions">
        {hasAnyData && hasActiveFilters ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={onResetFilters}
          >
            {t('filters.reset')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onImportClick}
            >
              {t('app.quickImport')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={onLoadSample}
            >
              {t('app.loadSample')}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
