import { useState } from 'react';
import { I18nProvider } from './i18n/I18nContext.js';
import type { Locale } from './i18n/translations.js';
import { ThemeProvider, type Theme } from './theme/ThemeContext.js';
import {
  useTokenUseStore,
  type StoreOptions,
} from './data/useTokenUseStore.js';
import { Header, type ActiveTab } from './components/Header.js';
import { FilterBar } from './components/FilterBar.js';
import { KpiCards } from './components/KpiCards.js';
import { TimeSeriesChart } from './components/TimeSeriesChart.js';
import { ModelBreakdownPanel } from './components/ModelBreakdownPanel.js';
import { SourceBreakdownPanel } from './components/SourceBreakdownPanel.js';
import { RecordsTable } from './components/RecordsTable.js';
import { PricingPanel } from './components/PricingPanel.js';
import { SourcesImportPanel } from './components/SourcesImportPanel.js';
import {
  EmptyState,
  ErrorBanner,
  LoadingSkeleton,
} from './components/StateViews.js';

export interface AppProps extends StoreOptions {
  initialLocale?: Locale;
  initialTheme?: Theme;
  initialTab?: ActiveTab;
}

function DashboardShell({
  initialTab = 'dashboard',
  storeOptions,
}: {
  initialTab?: ActiveTab;
  storeOptions: StoreOptions;
}) {
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab);
  const store = useTokenUseStore(storeOptions);

  const isBusy = store.loading || store.mutating;

  return (
    <>
      <Header
        mode={store.mode}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onQuickImport={() => setActiveTab('sources')}
        onLoadSample={() => {
          store.loadSampleData();
          setActiveTab('dashboard');
        }}
        onResetLocal={store.clearLocalData}
        hasLocalData={store.hasAnyData}
        liveConnected={store.liveConnected}
        refreshing={store.refreshing}
        onRefresh={() => void store.refreshServerData()}
        authRequired={store.authRequired}
        apiToken={store.apiToken}
        onSaveApiToken={store.setApiToken}
        disabled={isBusy}
      />

      <main className="app-main">
        {store.error && (
          <ErrorBanner
            error={store.error}
            onRetry={() => void store.retry()}
            onDismiss={store.dismissError}
          />
        )}

        {(activeTab === 'dashboard' || activeTab === 'records') && (
          <FilterBar
            filters={store.filters}
            options={store.filterOptions}
            configuredSources={store.sources}
            dateRange={store.unfilteredDateRange}
            hasActiveFilters={store.hasActiveFilters}
            onChange={store.updateFilters}
            onReset={store.resetFilters}
            onManageSources={() => setActiveTab('sources')}
            disabled={store.mutating}
          />
        )}

        {activeTab === 'dashboard' &&
          (store.loading ? (
            <LoadingSkeleton />
          ) : store.summary.recordCount === 0 ? (
            <EmptyState
              hasAnyData={store.hasAnyData}
              hasActiveFilters={store.hasActiveFilters}
              onImportClick={() => setActiveTab('sources')}
              onLoadSample={store.loadSampleData}
              onResetFilters={store.resetFilters}
            />
          ) : (
            <div className="panel-stack">
              <KpiCards
                summary={store.summary}
                budgetUsd={store.budgetUsd}
                onSetBudgetUsd={store.setBudgetUsd}
              />
              <TimeSeriesChart
                data={store.timeBreakdown}
                granularity={store.timeGranularity}
                onGranularityChange={store.setTimeGranularity}
                summary={store.summary}
                budgetUsd={store.budgetUsd}
                filterFrom={store.filters.from}
                filterTo={store.filters.to}
              />
              <div className="charts-split">
                <ModelBreakdownPanel
                  rows={store.modelBreakdown}
                  modelProviders={store.modelProviders}
                />
                <SourceBreakdownPanel
                  rows={store.sourceBreakdown}
                  sourceTypes={store.sourceTypes}
                />
              </div>
            </div>
          ))}

        {activeTab === 'records' &&
          (store.loading ? (
            <LoadingSkeleton />
          ) : store.summary.recordCount === 0 ? (
            <EmptyState
              hasAnyData={store.hasAnyData}
              hasActiveFilters={store.hasActiveFilters}
              onImportClick={() => setActiveTab('sources')}
              onLoadSample={store.loadSampleData}
              onResetFilters={store.resetFilters}
            />
          ) : (
            <RecordsTable
              records={store.pagedRecords}
              total={store.totalRecords}
              page={store.page}
              pageSize={store.pageSize}
              onPageChange={store.setPage}
              onExportAll={store.getAllFilteredRecordsForExport}
              onError={store.setError}
              disabled={isBusy}
            />
          ))}

        {activeTab === 'pricing' && (
          <PricingPanel
            catalog={store.pricingCatalog}
            currentConfig={store.currentPricingConfig}
            usedModels={store.usedModels}
            unpricedModels={store.unpricedModels}
            savedFlag={store.pricingSavedFlag}
            onSavePricing={store.savePricingConfig}
            onError={store.setError}
            disabled={isBusy}
          />
        )}

        {activeTab === 'sources' && (
          <SourcesImportPanel
            mode={store.mode}
            sources={store.sources}
            discoveredApps={store.discoveredApps}
            discoverAvailable={store.discoverAvailable}
            discoveringApps={store.discoveringApps}
            lastDiagnostic={store.lastDiagnostic}
            onIngestContent={async (payload) => {
              const ok = await store.ingestContent(payload);
              return ok;
            }}
            onSaveSources={store.saveSourcesConfig}
            onRefreshDiscover={store.refreshDiscoveredApps}
            onToggleAgenticApp={store.toggleAgenticApp}
            onEnableDetectedApps={store.enableDetectedApps}
            onToggleSourceEnabled={store.toggleSourceEnabled}
            onRemoveSource={store.removeSource}
            onError={store.setError}
            disabled={isBusy}
          />
        )}
      </main>
    </>
  );
}

export function App({
  initialLocale,
  initialTheme,
  initialTab,
  ...storeOptions
}: AppProps) {
  return (
    <ThemeProvider initialTheme={initialTheme}>
      <I18nProvider initialLocale={initialLocale}>
        <DashboardShell initialTab={initialTab} storeOptions={storeOptions} />
      </I18nProvider>
    </ThemeProvider>
  );
}
export default App;
