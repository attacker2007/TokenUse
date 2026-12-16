import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  mergePricingCatalog,
  priceRecord,
  type PricingConfigFile,
  type UsageRecord,
} from '@tokenuse/core';
import { App } from '../src/App.js';
import { fillTimeSeriesGaps } from '../src/components/TimeSeriesChart.js';
import { translations, type Locale } from '../src/i18n/translations.js';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const nextKey = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') {
      Object.assign(out, flattenKeys(v as Record<string, unknown>, nextKey));
    } else {
      out[nextKey] = String(v);
    }
  }
  return out;
}

function extractPlaceholders(template: string): string[] {
  return Array.from(template.matchAll(/\{\{(\w+)\}\}/g), (m) => m[1]).sort();
}

describe('Challenger: Web i18n parity & error localization', () => {
  it('maintains exact key and {{placeholder}} parity across en, es, and ar', () => {
    const enFlat = flattenKeys(translations.en);
    const esFlat = flattenKeys(translations.es);
    const arFlat = flattenKeys(translations.ar);

    const enKeys = Object.keys(enFlat).sort();
    expect(Object.keys(esFlat).sort()).toEqual(enKeys);
    expect(Object.keys(arFlat).sort()).toEqual(enKeys);

    for (const key of enKeys) {
      const enVars = extractPlaceholders(enFlat[key]);
      expect(extractPlaceholders(esFlat[key]), `es placeholder mismatch on ${key}`).toEqual(enVars);
      expect(extractPlaceholders(arFlat[key]), `ar placeholder mismatch on ${key}`).toEqual(enVars);
    }
  });

  it('localizes unmapped StructuredError codes via errors.UNKNOWN without English leakage in es/ar', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, version: '0.1.0', recordCount: 0, webUiAvailable: true }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/pricing') && init?.method === 'PUT') {
        return new Response(
          JSON.stringify({
            error: {
              code: 'ERR_INVALID_REQUEST',
              message: 'English server error that must not leak',
            },
          }),
          { status: 400 },
        );
      }
      if (url.startsWith('/api/pricing')) {
        return new Response(
          JSON.stringify({ defaults: [], overrides: [], effective: [], replaceDefaults: false }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/sources')) {
        return new Response(JSON.stringify({ sources: [], activeInputs: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/breakdown')) {
        return new Response(JSON.stringify({ by: 'model', items: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/records')) {
        return new Response(JSON.stringify({ total: 0, limit: 25, offset: 0, records: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          recordCount: 0,
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 },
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
        }),
        { status: 200 },
      );
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<App initialLocale={'es' as Locale} />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent(translations.es.app.modeServer);
    });

    await user.click(screen.getByTestId('tab-pricing'));
    await user.type(screen.getByLabelText(translations.es.pricing.modelId), 'gpt-4o');
    await user.click(screen.getByTestId('save-pricing-btn'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(translations.es.errors.UNKNOWN);
    expect(alert).not.toHaveTextContent('English server error');
  });

  it('exports all records in Server mode even when serverTotalRecords > 1000 (server max limit)', async () => {
    const user = userEvent.setup();
    const total = 1200;
    const sampleRec = priceRecord(
      {
        id: 'r-1',
        timestamp: '2026-03-01T00:00:00.000Z',
        sourceId: 'src-1',
        sourceType: 'api',
        provider: 'openai',
        model: 'gpt-4o',
        tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 150 },
        currency: 'USD',
      },
      mergePricingCatalog(),
    );

    const requestedLimits: number[] = [];
    const requestedOffsets: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, version: '0.1.0', recordCount: total, webUiAvailable: true }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/pricing')) {
        const cat = mergePricingCatalog();
        return new Response(JSON.stringify(cat), { status: 200 });
      }
      if (url.startsWith('/api/sources')) {
        return new Response(JSON.stringify({ sources: [], activeInputs: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/breakdown')) {
        return new Response(JSON.stringify({ by: 'model', items: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/records')) {
        const u = new URL(url, 'http://localhost');
        const limit = Number(u.searchParams.get('limit') ?? '50');
        const offset = Number(u.searchParams.get('offset') ?? '0');
        requestedLimits.push(limit);
        requestedOffsets.push(offset);
        // Enforce real server limit <= 1000 from packages/cli/src/server.ts:489
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'ERR_INVALID_QUERY',
                params: { limit: String(limit) },
                message: 'Query parameter "limit" must be an integer between 1 and 1000',
              },
            }),
            { status: 400 },
          );
        }
        const count = Math.max(0, Math.min(limit, total - offset));
        const records = Array.from({ length: count }, (_, idx) => ({
          ...sampleRec,
          id: `r-${offset + idx}`,
        }));
        return new Response(JSON.stringify({ total, limit, offset, records }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          recordCount: total,
          tokens: { input: 120000, output: 60000, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 180000 },
          totalCostUsd: 0.9,
          calculatedCostUsd: 0.9,
          overrideCostUsd: 0,
          costPicoUsd: '900000000000',
          calculatedCostPicoUsd: '900000000000',
          overrideCostPicoUsd: '0',
          pricedCount: total,
          unpricedCount: 0,
          overrideCount: 0,
          unpricedTokens: 0,
          unpricedModels: [],
          distinctModels: ['gpt-4o'],
          distinctSources: ['src-1'],
          distinctProviders: ['openai'],
          dateRange: {},
        }),
        { status: 200 },
      );
    });

    vi.stubGlobal('fetch', fetchMock);
    const exportedBlobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      exportedBlobs.push(blob);
      return 'blob:mock';
    });
    URL.revokeObjectURL = vi.fn();

    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent('Server');
    });

    await user.click(screen.getByTestId('tab-records'));
    await user.click(screen.getByRole('button', { name: translations.en.records.exportCsv }));

    // Every /api/usage/records call must obey server limit <= 1000 and collect all 1200 records
    expect(requestedLimits.every((l) => l >= 1 && l <= 1000)).toBe(true);
    expect(requestedOffsets).toContain(0);
    expect(requestedOffsets).toContain(1000);
    expect(exportedBlobs).toHaveLength(1);
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(exportedBlobs[0]);
    });
    expect(csvText.trim().split('\n')).toHaveLength(1201); // 1 header + 1200 rows
  }, 15_000);

  it('surfaces localized error banner when a multi-page export chunk fails without unhandled rejection', async () => {
    const user = userEvent.setup();
    const total = 1200;
    const sampleRec = priceRecord(
      {
        id: 'r-1',
        timestamp: '2026-03-01T00:00:00.000Z',
        sourceId: 'src-1',
        sourceType: 'api',
        provider: 'openai',
        model: 'gpt-4o',
        tokens: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 150 },
        currency: 'USD',
      },
      mergePricingCatalog(),
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/health')) {
        return new Response(
          JSON.stringify({ ok: true, version: '0.1.0', recordCount: total, webUiAvailable: true }),
          { status: 200 },
        );
      }
      if (url.startsWith('/api/pricing')) {
        return new Response(JSON.stringify(mergePricingCatalog()), { status: 200 });
      }
      if (url.startsWith('/api/sources')) {
        return new Response(JSON.stringify({ sources: [], activeInputs: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/breakdown')) {
        return new Response(JSON.stringify({ by: 'model', items: [] }), { status: 200 });
      }
      if (url.startsWith('/api/usage/records')) {
        const u = new URL(url, 'http://localhost');
        const limit = Number(u.searchParams.get('limit') ?? '50');
        const offset = Number(u.searchParams.get('offset') ?? '0');
        if (offset >= 1000) {
          return new Response(
            JSON.stringify({
              error: { code: 'ERR_API_FAILED', params: { status: 503 }, message: 'Backend down' },
            }),
            { status: 503 },
          );
        }
        const count = Math.min(limit, total - offset);
        const records = Array.from({ length: count }, (_, idx) => ({
          ...sampleRec,
          id: `r-${offset + idx}`,
        }));
        return new Response(JSON.stringify({ total, limit, offset, records }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          recordCount: total,
          tokens: { input: 120000, output: 60000, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 180000 },
          totalCostUsd: 0.9,
          calculatedCostUsd: 0.9,
          overrideCostUsd: 0,
          costPicoUsd: '900000000000',
          calculatedCostPicoUsd: '900000000000',
          overrideCostPicoUsd: '0',
          pricedCount: total,
          unpricedCount: 0,
          overrideCount: 0,
          unpricedTokens: 0,
          unpricedModels: [],
          distinctModels: ['gpt-4o'],
          distinctSources: ['src-1'],
          distinctProviders: ['openai'],
          dateRange: {},
        }),
        { status: 200 },
      );
    });

    vi.stubGlobal('fetch', fetchMock);
    render(<App initialLocale={'ar' as Locale} />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent(translations.ar.app.modeServer);
    });

    await user.click(screen.getByTestId('tab-records'));
    await user.click(screen.getByRole('button', { name: translations.ar.records.exportJson }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('503');
    expect(alert).not.toHaveTextContent('Backend down');
  });

  it('preserves match[] aliases when editing a default pricing rule in PricingPanel', async () => {
    const user = userEvent.setup();
    const datedRecord: UsageRecord = {
      id: 'dated-gpt4o',
      timestamp: '2026-03-01T00:00:00.000Z',
      sourceId: 'src-1',
      sourceType: 'api',
      provider: 'openai',
      model: 'gpt-4o-2024-11-20',
      tokens: {
        input: 1_000_000,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 1_000_000,
      },
      currency: 'USD',
    };
    const emptyPricing: PricingConfigFile = { version: 1, replaceDefaults: false, models: [] };

    render(
      <App
        initialMode="local"
        initialRecords={[datedRecord]}
        initialPricingConfig={emptyPricing}
      />,
    );

    // Initially priced at default gpt-4o input rate ($2.50)
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent('$2.50');

    await user.click(screen.getByTestId('tab-pricing'));
    // Click Edit on the gpt-4o default row
    const editButtons = screen.getAllByRole('button', { name: translations.en.pricing.editRate });
    // Find row containing 'gpt-4o'
    const gpt4oRow = screen.getByText('gpt-4o').closest('tr')!;
    const editBtn = Array.from(gpt4oRow.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(translations.en.pricing.editRate),
    )!;
    expect(editButtons.length).toBeGreaterThan(0);
    await user.click(editBtn);

    const inputRate = screen.getByLabelText(translations.en.pricing.inputPer1M);
    await user.clear(inputRate);
    await user.type(inputRate, '50');
    await user.click(screen.getByTestId('save-pricing-btn'));

    await user.click(screen.getByTestId('tab-dashboard'));
    // gpt-4o-2024-11-20 should now reflect the edited $50/1M rate instead of falling back to default $2.50!
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent('$50.00');

    // Repeated edit of the same overridden rule must keep preserving match[] aliases
    await user.click(screen.getByTestId('tab-pricing'));
    const gpt4oRow2 = screen.getByText('gpt-4o').closest('tr')!;
    const editBtn2 = Array.from(gpt4oRow2.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(translations.en.pricing.editRate),
    )!;
    await user.click(editBtn2);

    const inputRate2 = screen.getByLabelText(translations.en.pricing.inputPer1M);
    await user.clear(inputRate2);
    await user.type(inputRate2, '75');
    await user.click(screen.getByTestId('save-pricing-btn'));

    await user.click(screen.getByTestId('tab-dashboard'));
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent('$75.00');
  }, 15_000);

  it('neutralizes CSV formula injection in RecordsTable export and localizes new security error codes in es/ar', async () => {
    const user = userEvent.setup();
    const formulaRecord: UsageRecord = {
      id: 'formula-1',
      timestamp: '2026-03-01T00:00:00.000Z',
      sourceId: '=HYPERLINK("http://evil","click")',
      sourceType: 'file-import',
      provider: 'custom',
      model: '+1+1',
      project: '@SUM(A1:A2)',
      tokens: {
        input: 100,
        output: 50,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        total: 150,
      },
      currency: 'USD',
    };

    const exportedBlobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      exportedBlobs.push(blob);
      return 'blob:mock-sec';
    });
    URL.revokeObjectURL = vi.fn();

    render(
      <App
        initialMode="local"
        initialRecords={[formulaRecord]}
        initialTab="records"
      />,
    );

    await user.click(
      screen.getByRole('button', { name: translations.en.records.exportCsv }),
    );
    expect(exportedBlobs).toHaveLength(1);
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(exportedBlobs[0]);
    });
    expect(csvText).toContain("'=HYPERLINK");
    expect(csvText).toContain("'+1+1");
    expect(csvText).toContain("'@SUM(A1:A2)");

    // Verify new security error codes exist in all locales
    for (const code of [
      'ERR_FORBIDDEN_HOST',
      'ERR_FORBIDDEN_ORIGIN',
      'ERR_UNSUPPORTED_MEDIA_TYPE',
      'ERR_UNSAFE_URL',
      'ERR_FILE_READ_FAILED',
    ] as const) {
      expect(translations.en.errors[code]).toBeTruthy();
      expect(translations.es.errors[code]).toBeTruthy();
      expect(translations.ar.errors[code]).toBeTruthy();
    }
  });

  it('fills continuous calendar gaps, defaults to Tokens when records are unpriced, and supports currency & budget UI', async () => {
    const user = userEvent.setup({ delay: null });

    // Gap filling from 2026-03-01 to 2026-03-04 produces 4 continuous UTC days
    const filled = fillTimeSeriesGaps(
      [
        {
          key: '2026-03-01',
          label: '2026-03-01',
          recordCount: 1,
          tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 15 },
          totalCostUsd: 0.01,
          costPicoUsd: '10000000000',
          pricedCount: 1,
          unpricedCount: 0,
          overrideCount: 0,
          sharePct: 50,
        },
        {
          key: '2026-03-04',
          label: '2026-03-04',
          recordCount: 1,
          tokens: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 30 },
          totalCostUsd: 0.01,
          costPicoUsd: '10000000000',
          pricedCount: 1,
          unpricedCount: 0,
          overrideCount: 0,
          sharePct: 50,
        },
      ],
      'day',
    );
    expect(filled.map((r) => r.key)).toEqual([
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
    ]);
    expect(filled[1].recordCount).toBe(0);

    // Explicit filterBounds expand chart range to match FilterBar even on empty edge days
    const bounded = fillTimeSeriesGaps(
      filled.slice(1, 2),
      'day',
      { from: '2026-03-01', to: '2026-03-05' },
    );
    expect(bounded.map((r) => r.key)).toEqual([
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
    ]);
    expect(bounded[0].recordCount).toBe(0);
    expect(bounded[4].recordCount).toBe(0);

    const unpricedRecords: UsageRecord[] = [
      {
        id: 'unp-1',
        timestamp: '2026-03-01T10:00:00.000Z',
        sourceId: 'antigravity-app',
        sourceType: 'antigravity',
        provider: 'google',
        model: 'unpriced-custom-v1',
        tokens: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 1500 },
        currency: 'USD',
      },
      {
        id: 'unp-2',
        timestamp: '2026-03-03T10:00:00.000Z',
        sourceId: 'antigravity-app',
        sourceType: 'antigravity',
        provider: 'google',
        model: 'unpriced-custom-v1',
        tokens: { input: 2000, output: 500, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 2500 },
        currency: 'USD',
      },
    ];

    render(<App initialMode="local" initialRecords={unpricedRecords} />);

    // Smart default chooses Tokens when records are unpriced
    expect(screen.getByTestId('metric-tokens')).toHaveAttribute('aria-pressed', 'true');

    // Currency switcher converts USD -> EUR
    await user.selectOptions(screen.getByTestId('currency-select'), 'EUR');
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent('€');

    // Budget bar saves and renders
    await user.click(screen.getByTestId('budget-edit-btn'));
    await user.type(screen.getByTestId('budget-input'), '10');
    await user.click(screen.getByTestId('budget-save-btn'));
    expect(screen.getByTestId('budget-bar')).toBeInTheDocument();

    // Reset currency & budget localStorage for isolation
    window.localStorage.removeItem('tokenuse.currency');
    window.localStorage.removeItem('tokenuse.budgetUsd');
  });
});
