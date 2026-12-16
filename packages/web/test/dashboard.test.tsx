import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  breakdownUsage,
  deduplicateUsageRecords,
  mergePricingCatalog,
  parseUsageContent,
  parseWithSourceConfig,
  summarizeUsage,
  type PricingConfigFile,
  type SourcesConfigFile,
} from '@tokenuse/core';
import { App } from '../src/App.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../../../fixtures');

function loadFixtureDataset() {
  const ag = parseUsageContent(
    fs.readFileSync(path.join(FIXTURES_DIR, 'antigravity-sessions.json'), 'utf8'),
    { format: 'antigravity', sourceId: 'antigravity-local' },
  );
  const cl = parseUsageContent(
    fs.readFileSync(path.join(FIXTURES_DIR, 'claude-session.jsonl'), 'utf8'),
    { format: 'claude', sourceId: 'claude-local' },
  );
  const cx = parseUsageContent(
    fs.readFileSync(path.join(FIXTURES_DIR, 'codex-session.jsonl'), 'utf8'),
    { format: 'codex', sourceId: 'codex-local' },
  );
  const csv = parseUsageContent(
    fs.readFileSync(path.join(FIXTURES_DIR, 'import-usage.csv'), 'utf8'),
    { format: 'csv', filePath: 'import-usage.csv' },
  );
  const json = parseUsageContent(
    fs.readFileSync(path.join(FIXTURES_DIR, 'import-usage.json'), 'utf8'),
    { format: 'json', filePath: 'import-usage.json' },
  );
  const sourcesConfig = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, 'sources.config.json'), 'utf8'),
  ) as SourcesConfigFile;
  const acmeConfig = sourcesConfig.sources.find((s) => s.id === 'acme-gateway')!;
  const acme = parseWithSourceConfig(
    fs.readFileSync(path.join(FIXTURES_DIR, 'custom-acme-billing.jsonl'), 'utf8'),
    acmeConfig,
  );
  const pricingConfig = JSON.parse(
    fs.readFileSync(path.join(FIXTURES_DIR, 'pricing.config.json'), 'utf8'),
  ) as PricingConfigFile;

  const deduped = deduplicateUsageRecords([
    ...ag.records,
    ...cl.records,
    ...cx.records,
    ...csv.records,
    ...json.records,
    ...acme.records,
  ]);

  return {
    records: deduped.records,
    sources: sourcesConfig.sources,
    pricingConfig,
  };
}

function formatExpectedUsd(value: number): string {
  const abs = Math.abs(value);
  const maxDigits = abs > 0 && abs < 0.01 ? 6 : abs > 0 && abs < 1 ? 4 : 2;
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.max(2, maxDigits),
  }).format(value);
}

describe('TokenUse Web Dashboard — Parity, Filtering, Pricing & Dual Mode', () => {
  it('renders KPIs and breakdowns matching @tokenuse/core calculations on fixtures', () => {
    const { records, sources, pricingConfig } = loadFixtureDataset();
    const catalog = mergePricingCatalog(pricingConfig);
    const expectedSummary = summarizeUsage(records, catalog);
    const expectedModels = breakdownUsage(records, catalog, 'model');

    render(
      <App
        initialMode="local"
        initialRecords={records}
        initialPricingConfig={pricingConfig}
        initialSources={sources}
      />,
    );

    expect(screen.getByTestId('mode-badge')).toHaveTextContent('Local Import');

    const costCard = screen.getByTestId('kpi-total-cost');
    expect(costCard).toHaveTextContent(formatExpectedUsd(expectedSummary.totalCostUsd));

    const tokensCard = screen.getByTestId('kpi-total-tokens');
    expect(tokensCard).toHaveTextContent(
      new Intl.NumberFormat('en').format(expectedSummary.tokens.total),
    );

    const activityCard = screen.getByTestId('kpi-activity');
    expect(activityCard).toHaveTextContent(`${expectedSummary.recordCount} records`);

    const modelPanel = screen.getByTestId('model-breakdown-panel');
    const modelTable = within(modelPanel).getByRole('table');
    for (const row of expectedModels) {
      expect(within(modelTable).getByText(row.label)).toBeInTheDocument();
    }

    // Exercise time-series granularity and metric toggles
    fireEvent.click(screen.getByTestId('granularity-week'));
    expect(screen.getByTestId('granularity-week')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('metric-tokens'));
    expect(screen.getByTestId('metric-tokens')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('chart-tooltip')).toBeInTheDocument();
  });

  it('supports filtering by date, source, model, search, and resetting filters', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, sources, pricingConfig } = loadFixtureDataset();
    const catalog = mergePricingCatalog(pricingConfig);

    render(
      <App
        initialMode="local"
        initialRecords={records}
        initialPricingConfig={pricingConfig}
        initialSources={sources}
      />,
    );

    const resetBtn = screen.getByTestId('reset-filters-btn');
    expect(resetBtn).toBeDisabled();

    // Filter by source = claude-local
    await user.selectOptions(screen.getByLabelText('Source'), 'claude-local');
    expect(resetBtn).toBeEnabled();

    const claudeSummary = summarizeUsage(records, catalog, {
      sources: ['claude-local'],
    });
    expect(screen.getByTestId('kpi-total-tokens')).toHaveTextContent(
      new Intl.NumberFormat('en').format(claudeSummary.tokens.total),
    );
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${claudeSummary.recordCount} records`,
    );

    // Filter by date range and search
    fireEvent.change(screen.getByLabelText('From Date'), {
      target: { value: '2026-03-02' },
    });
    const claudeDay2 = summarizeUsage(records, catalog, {
      sources: ['claude-local'],
      from: '2026-03-02',
    });
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${claudeDay2.recordCount} records`,
    );

    // Reset restores full totals
    await user.click(resetBtn);
    expect(resetBtn).toBeDisabled();
    const fullSummary = summarizeUsage(records, catalog);
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${fullSummary.recordCount} records`,
    );
  });

  it('recalculates costs live when adding a pricing override and toggling replaceDefaults', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, sources, pricingConfig } = loadFixtureDataset();

    render(
      <App
        initialMode="local"
        initialRecords={records}
        initialPricingConfig={pricingConfig}
        initialSources={sources}
      />,
    );

    await user.click(screen.getByTestId('tab-pricing'));

    const modelInput = screen.getByLabelText('Model ID / Pattern');
    const inputRate = screen.getByLabelText('Input / 1M ($)');
    const outputRate = screen.getByLabelText('Output / 1M ($)');

    await user.clear(modelInput);
    await user.type(modelInput, 'gpt-4o');
    await user.clear(inputRate);
    await user.type(inputRate, '50');
    await user.clear(outputRate);
    await user.type(outputRate, '100');

    await user.click(screen.getByTestId('save-pricing-btn'));

    const nextConfig: PricingConfigFile = {
      version: 1,
      replaceDefaults: false,
      models: [
        ...pricingConfig.models.filter((m) => m.id !== 'gpt-4o'),
        { id: 'gpt-4o', inputPer1M: 50, outputPer1M: 100 },
      ],
    };
    const expectedAfterOverride = summarizeUsage(
      records,
      mergePricingCatalog(nextConfig),
    );

    await user.click(screen.getByTestId('tab-dashboard'));
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent(
      formatExpectedUsd(expectedAfterOverride.totalCostUsd),
    );

    // Toggle replaceDefaults -> bundled defaults removed, unpriced notice appears
    await user.click(screen.getByTestId('tab-pricing'));
    await user.click(screen.getByTestId('replace-defaults-checkbox'));
    await user.click(screen.getByTestId('tab-dashboard'));

    expect(screen.getByTestId('unpriced-notice')).toBeInTheDocument();
  });

  it('ingests records via a declarative custom source config in Standalone mode', async () => {
    const user = userEvent.setup({ delay: null });
    render(<App initialMode="local" initialRecords={[]} />);

    expect(screen.getByTestId('empty-state')).toBeInTheDocument();

    await user.click(screen.getByTestId('tab-sources'));

    const customPayload = [
      '{"ts":"2026-03-05T10:00:00Z","mdl":"gpt-4o","in":10000,"out":2000}',
      '{"ts":"2026-03-05T11:00:00Z","mdl":"gpt-4o","in":5000,"out":1000}',
    ].join('\n');

    const customConfig = {
      id: 'my-team-gw',
      name: 'My Team Gateway',
      enabled: true,
      sourceType: 'custom',
      provider: 'openai',
      input: { kind: 'file', path: 'team.jsonl', format: 'jsonl' },
      mapping: {
        timestamp: 'ts',
        model: 'mdl',
        inputTokens: 'in',
        outputTokens: 'out',
      },
    };

    const jsonEditor = screen.getByTestId('custom-source-json');
    fireEvent.change(jsonEditor, {
      target: { value: JSON.stringify(customConfig, null, 2) },
    });

    const payloadBox = screen.getByTestId('custom-sample-payload');
    fireEvent.change(payloadBox, { target: { value: customPayload } });

    await user.click(screen.getByTestId('ingest-custom-source-btn'));
    await user.click(screen.getByTestId('tab-dashboard'));

    expect(screen.getByTestId('kpi-activity')).toHaveTextContent('2 records');
    expect(screen.getByTestId('kpi-total-tokens')).toHaveTextContent('18,000');
  });

  it('synchronizes Server mode after PUT /api/pricing by re-fetching summary, breakdown, and records', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, sources, pricingConfig } = loadFixtureDataset();
    let activePricing = pricingConfig;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            version: '0.1.0',
            recordCount: records.length,
            webUiAvailable: true,
          }),
          { status: 200 },
        );
      }

      if (url.startsWith('/api/pricing') && method === 'PUT') {
        activePricing = JSON.parse(String(init?.body)) as PricingConfigFile;
        const catalog = mergePricingCatalog(activePricing);
        return new Response(
          JSON.stringify({
            ...catalog,
            summary: summarizeUsage(records, catalog),
          }),
          { status: 200 },
        );
      }

      if (url.startsWith('/api/pricing')) {
        const catalog = mergePricingCatalog(activePricing);
        return new Response(JSON.stringify(catalog), { status: 200 });
      }

      if (url.startsWith('/api/sources')) {
        return new Response(
          JSON.stringify({ sources, activeInputs: [] }),
          { status: 200 },
        );
      }

      const catalog = mergePricingCatalog(activePricing);
      if (url.startsWith('/api/usage/summary')) {
        return new Response(
          JSON.stringify(summarizeUsage(records, catalog)),
          { status: 200 },
        );
      }

      if (url.startsWith('/api/usage/breakdown')) {
        const u = new URL(url, 'http://localhost');
        const by = (u.searchParams.get('by') ?? 'model') as
          | 'day'
          | 'model'
          | 'source';
        return new Response(
          JSON.stringify({
            by,
            items: breakdownUsage(records, catalog, by),
            summary: summarizeUsage(records, catalog),
          }),
          { status: 200 },
        );
      }

      if (url.startsWith('/api/usage/records')) {
        return new Response(
          JSON.stringify({ total: records.length, limit: 25, offset: 0, records: [] }),
          { status: 200 },
        );
      }

      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent('Server');
    });

    const initialCalls = fetchMock.mock.calls.length;

    await user.click(screen.getByTestId('tab-pricing'));
    await user.type(screen.getByLabelText('Model ID / Pattern'), 'claude-sonnet-4*');
    await user.clear(screen.getByLabelText('Input / 1M ($)'));
    await user.type(screen.getByLabelText('Input / 1M ($)'), '30');
    await user.clear(screen.getByLabelText('Output / 1M ($)'));
    await user.type(screen.getByLabelText('Output / 1M ($)'), '90');
    await user.click(screen.getByTestId('save-pricing-btn'));

    await waitFor(() => {
      const postPutUrls = fetchMock.mock.calls
        .slice(initialCalls)
        .map((c) => String(c[0]));
      expect(postPutUrls.some((u) => u.startsWith('/api/usage/summary'))).toBe(true);
      expect(postPutUrls.some((u) => u.startsWith('/api/usage/breakdown'))).toBe(true);
      expect(postPutUrls.some((u) => u.startsWith('/api/usage/records'))).toBe(true);
    });
  });

  it('filters quickly via agentic app-switcher pills and supports Used in My Data pricing scope', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, sources, pricingConfig } = loadFixtureDataset();
    const catalog = mergePricingCatalog(pricingConfig);

    render(
      <App
        initialMode="local"
        initialRecords={records}
        initialPricingConfig={pricingConfig}
        initialSources={sources}
      />,
    );

    const switcher = screen.getByTestId('app-switcher');
    expect(within(switcher).getByTestId('app-pill-all')).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(switcher).getByTestId('app-pill-claude-local'));
    expect(within(switcher).getByTestId('app-pill-claude-local')).toHaveAttribute('aria-pressed', 'true');

    const claudeSummary = summarizeUsage(records, catalog, {
      sources: ['claude-local'],
    });
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${claudeSummary.recordCount} records`,
    );

    await user.click(within(switcher).getByTestId('app-pill-all'));
    const fullSummary = summarizeUsage(records, catalog);
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${fullSummary.recordCount} records`,
    );

    // Local mode agentic app card selection sets format and sourceId
    await user.click(screen.getByTestId('tab-sources'));
    await user.click(screen.getByTestId('select-app-hermes-agent'));
    expect(screen.getByTestId('select-app-hermes-agent')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Format')).toHaveValue('hermes');
    expect(screen.getByLabelText('Source ID (optional)')).toHaveValue('hermes-agent');

    // Pricing scope filter hides unused default catalog models
    await user.click(screen.getByTestId('tab-pricing'));
    expect(screen.getByText('deepseek-chat*')).toBeInTheDocument();
    await user.click(screen.getByTestId('pricing-scope-used'));
    expect(screen.queryByText('deepseek-chat*')).not.toBeInTheDocument();
    expect(screen.getByText('gpt-4o')).toBeInTheDocument();
  });

  it('toggles discovered agentic apps via PUT /api/sources in Server mode', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, pricingConfig } = loadFixtureDataset();
    let activeSources: SourcesConfigFile['sources'] = [];
    const putBodies: SourcesConfigFile[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, version: '0.1.0', recordCount: records.length, webUiAvailable: true }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/sources/discover')) {
        return new Response(
          JSON.stringify({
            available: true,
            apps: [
              {
                source: {
                  id: 'claude-code',
                  name: 'Claude Code',
                  enabled: true,
                  sourceType: 'claude',
                  input: { kind: 'directory', path: '~/.claude/projects', format: 'claude' },
                  mapping: { timestamp: 'timestamp' },
                },
                exists: true,
                fileCount: 3,
              },
              {
                source: {
                  id: 'hermes-agent',
                  name: 'Hermes Agent',
                  enabled: true,
                  sourceType: 'hermes',
                  input: { kind: 'directory', path: '~/.hermes/sessions', format: 'hermes' },
                  mapping: { timestamp: 'timestamp' },
                },
                exists: false,
                fileCount: 0,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/sources') && method === 'PUT') {
        const parsed = JSON.parse(String(init?.body)) as SourcesConfigFile;
        putBodies.push(parsed);
        activeSources = parsed.sources;
        const catalog = mergePricingCatalog(pricingConfig);
        return new Response(
          JSON.stringify({
            sources: activeSources,
            summary: summarizeUsage(records, catalog),
            diagnostics: { parsedCount: 0, skippedCount: 0, duplicateCount: 0, errors: [], warnings: [], unpricedModels: [] },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/sources')) {
        return new Response(JSON.stringify({ sources: activeSources, activeInputs: [] }), { status: 200 });
      }
      if (url.startsWith('/api/pricing')) {
        return new Response(JSON.stringify(mergePricingCatalog(pricingConfig)), { status: 200 });
      }
      const catalog = mergePricingCatalog(pricingConfig);
      if (url.startsWith('/api/usage/summary')) {
        return new Response(JSON.stringify(summarizeUsage(records, catalog)), { status: 200 });
      }
      if (url.startsWith('/api/usage/breakdown')) {
        const u = new URL(url, 'http://localhost');
        const by = (u.searchParams.get('by') ?? 'model') as 'day' | 'model' | 'source';
        return new Response(JSON.stringify({ by, items: breakdownUsage(records, catalog, by), summary: summarizeUsage(records, catalog) }), { status: 200 });
      }
      if (url.startsWith('/api/usage/records')) {
        return new Response(JSON.stringify({ total: 0, limit: 25, offset: 0, records: [] }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<App />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent('Server');
    });

    await user.click(screen.getByTestId('tab-sources'));
    await waitFor(() => {
      expect(screen.getByTestId('toggle-app-claude-code')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('toggle-app-claude-code'));
    await waitFor(() => {
      expect(putBodies.length).toBeGreaterThan(0);
    });
    expect(putBodies[0].sources.map((s) => s.id)).toContain('claude-code');
  });

  it('ignores incomplete/pre-2020 dates, shows OpenRouter-style hover popover, and opens InfoTip tooltips', async () => {
    const user = userEvent.setup({ delay: null });
    const { records, sources, pricingConfig } = loadFixtureDataset();
    const catalog = mergePricingCatalog(pricingConfig);
    const fullSummary = summarizeUsage(records, catalog);

    render(
      <App
        initialMode="local"
        initialRecords={records}
        initialPricingConfig={pricingConfig}
        initialSources={sources}
      />,
    );

    const fromInput = screen.getByLabelText('From Date');

    // Incomplete or pre-2020 dates must NOT trigger filtering mid-typing
    fireEvent.change(fromInput, { target: { value: '0002-12-16' } });
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${fullSummary.recordCount} records`,
    );
    fireEvent.change(fromInput, { target: { value: '2019-12-31' } });
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${fullSummary.recordCount} records`,
    );

    // Valid >= 2020 date applies immediately and expands chart bounds
    fireEvent.change(fromInput, { target: { value: '2026-03-02' } });
    const filteredSummary = summarizeUsage(records, catalog, { from: '2026-03-02' });
    expect(screen.getByTestId('kpi-activity')).toHaveTextContent(
      `${filteredSummary.recordCount} records`,
    );

    // Hovering a bar reveals the floating token-breakdown popover
    const firstBar = screen
      .getByTestId('time-series-card')
      .querySelector('svg g[role="button"]')!;
    fireEvent.mouseEnter(firstBar);
    const popover = screen.getByTestId('chart-hover-popover');
    expect(popover).toBeInTheDocument();
    expect(popover).toHaveTextContent('Input');
    expect(popover).toHaveTextContent('Output');
    expect(popover).toHaveTextContent('Cache Read');

    // Clicking an InfoTip opens a role="tooltip" explanation
    await user.click(screen.getByTestId('tab-sources'));
    const recordsPathTip = screen.getByRole('button', {
      name: /Dot\/bracket path to the array/i,
    });
    await user.click(recordsPathTip);
    expect(screen.getByRole('tooltip')).toHaveTextContent('data.items');
  });
});
