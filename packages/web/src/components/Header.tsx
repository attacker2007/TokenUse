import { useState } from 'react';
import { useI18n, type CurrencyCode } from '../i18n/I18nContext.js';
import type { Locale } from '../i18n/translations.js';
import { useTheme } from '../theme/ThemeContext.js';
import type { AppMode } from '../data/useTokenUseStore.js';

export type ActiveTab = 'dashboard' | 'records' | 'pricing' | 'sources';

export function Header({
  mode,
  activeTab,
  onSelectTab,
  onQuickImport,
  onLoadSample,
  onResetLocal,
  hasLocalData,
  liveConnected,
  refreshing,
  onRefresh,
  authRequired,
  apiToken,
  onSaveApiToken,
  disabled,
}: {
  mode: AppMode;
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onQuickImport: () => void;
  onLoadSample: () => void;
  onResetLocal: () => void;
  hasLocalData: boolean;
  liveConnected?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  authRequired?: boolean;
  apiToken?: string;
  onSaveApiToken?: (token: string) => void;
  disabled?: boolean;
}) {
  const { locale, setLocale, currency, setCurrency, t } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [tokenOpen, setTokenOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState(apiToken ?? '');

  return (
    <header className="app-header">
      <div className="header-inner">
        <div className="header-top">
          <div className="brand-group">
            <span className="brand-logo" aria-hidden="true">
              TU
            </span>
            <div>
              <h1 className="brand-title">{t('app.brand')}</h1>
            </div>
            <span
              className={`badge ${mode === 'server' ? 'badge-server' : 'badge-local'}`}
              data-testid="mode-badge"
            >
              {mode === 'server' ? t('app.modeServer') : t('app.modeLocal')}
            </span>
            {mode === 'server' && liveConnected && (
              <span className="badge badge-priced" data-testid="live-badge">
                {t('app.live')}
              </span>
            )}
          </div>

          <div className="header-controls">
            {mode === 'server' && onRefresh && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={onRefresh}
                disabled={disabled || refreshing}
                data-testid="refresh-btn"
              >
                {refreshing ? t('app.refreshing') : t('app.refresh')}
              </button>
            )}

            {mode === 'server' && (authRequired || Boolean(apiToken)) && onSaveApiToken && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setTokenDraft(apiToken ?? '');
                  setTokenOpen((prev) => !prev);
                }}
                data-testid="api-token-toggle"
              >
                {t('app.apiTokenBtn')}
              </button>
            )}

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onQuickImport}
              disabled={disabled}
            >
              {t('app.quickImport')}
            </button>

            {mode === 'local' && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={onLoadSample}
                  disabled={disabled}
                >
                  {t('app.loadSample')}
                </button>
                {hasLocalData && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={onResetLocal}
                    disabled={disabled}
                  >
                    {t('app.resetData')}
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              className="btn btn-sm"
              onClick={toggleTheme}
              aria-label={t('app.themeToggleLabel')}
              data-testid="theme-toggle"
            >
              {theme === 'light' ? t('app.themeDark') : t('app.themeLight')}
            </button>

            <label className="sr-only" htmlFor="currency-select">
              {t('app.currencyLabel')}
            </label>
            <select
              id="currency-select"
              className="select locale-select"
              aria-label={t('app.currencyLabel')}
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              data-testid="currency-select"
            >
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
              <option value="JPY">JPY</option>
            </select>

            <label className="sr-only" htmlFor="locale-select">
              {t('app.languageLabel')}
            </label>
            <select
              id="locale-select"
              className="select locale-select"
              aria-label={t('app.languageLabel')}
              value={locale}
              onChange={(e) => setLocale(e.target.value as Locale)}
              data-testid="locale-select"
            >
              <option value="en">{t('app.localeNameEn')}</option>
              <option value="es">{t('app.localeNameEs')}</option>
              <option value="ar">{t('app.localeNameAr')}</option>
            </select>
          </div>
        </div>

        {tokenOpen && onSaveApiToken && (
          <form
            className="inline-actions"
            onSubmit={(e) => {
              e.preventDefault();
              onSaveApiToken(tokenDraft);
              setTokenOpen(false);
            }}
          >
            <input
              type="password"
              className="input"
              style={{ maxWidth: '240px' }}
              placeholder={t('app.apiTokenPlaceholder')}
              aria-label={t('app.apiTokenPlaceholder')}
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              data-testid="api-token-input"
            />
            <button type="submit" className="btn btn-sm btn-primary">
              {t('app.apiTokenSave')}
            </button>
            {apiToken && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  setTokenDraft('');
                  onSaveApiToken('');
                  setTokenOpen(false);
                }}
              >
                {t('app.apiTokenClear')}
              </button>
            )}
          </form>
        )}

        <nav className="nav-tabs" role="tablist" aria-label={t('app.brand')}>
          {(
            [
              ['dashboard', 'nav.dashboard'],
              ['records', 'nav.records'],
              ['pricing', 'nav.pricing'],
              ['sources', 'nav.sources'],
            ] as const
          ).map(([tabKey, labelKey]) => (
            <button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={activeTab === tabKey}
              className="nav-tab"
              onClick={() => onSelectTab(tabKey)}
              data-testid={`tab-${tabKey}`}
            >
              {t(labelKey)}
            </button>
          ))}
        </nav>
      </div>
    </header>
  );
}
