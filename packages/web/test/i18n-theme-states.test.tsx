import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../src/App.js';
import { translations, type Locale } from '../src/i18n/translations.js';
import { createSampleDataset } from '../src/data/sampleData.js';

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

describe('TokenUse Web UI — i18n/RTL, Themes & Production States', () => {
  it('provides complete en, es, ar translations without untranslated keys', () => {
    const enFlat = flattenKeys(translations.en);
    const esFlat = flattenKeys(translations.es);
    const arFlat = flattenKeys(translations.ar);

    const enKeys = Object.keys(enFlat).sort();
    expect(Object.keys(esFlat).sort()).toEqual(enKeys);
    expect(Object.keys(arFlat).sort()).toEqual(enKeys);

    for (const key of enKeys) {
      expect(esFlat[key].trim().length).toBeGreaterThan(0);
      expect(arFlat[key].trim().length).toBeGreaterThan(0);
    }

    // Spot check non-brand keys are genuinely translated into Spanish and Arabic
    expect(esFlat['kpi.totalCost']).not.toBe(enFlat['kpi.totalCost']);
    expect(arFlat['kpi.totalCost']).not.toBe(enFlat['kpi.totalCost']);
    expect(esFlat['errors.ERR_INVALID_JSON']).not.toBe(enFlat['errors.ERR_INVALID_JSON']);
    expect(arFlat['errors.ERR_INVALID_JSON']).not.toBe(enFlat['errors.ERR_INVALID_JSON']);
  });

  it('switches locales en -> es -> ar, sets dir=rtl and lang=ar, and persists selection', async () => {
    const user = userEvent.setup({ delay: null });
    const sample = createSampleDataset();

    render(
      <App
        initialMode="local"
        initialRecords={sample.records}
        initialPricingConfig={sample.pricing}
        initialSources={sample.sources}
      />,
    );

    const select = screen.getByTestId('locale-select');
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');

    await user.selectOptions(select, 'es');
    expect(document.documentElement.lang).toBe('es');
    expect(document.documentElement.dir).toBe('ltr');
    expect(screen.getByTestId('tab-dashboard')).toHaveTextContent('Resumen');
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent(
      'Costo aproximado total',
    );

    await user.selectOptions(select, 'ar');
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(window.localStorage.getItem('tokenuse.locale')).toBe('ar');
    expect(screen.getByTestId('tab-dashboard')).toHaveTextContent('نظرة عامة');
    expect(screen.getByTestId('kpi-total-cost')).toHaveTextContent(
      'إجمالي التكلفة التقريبية',
    );
  });

  it('toggles Light/Dark themes via data-theme attribute and persists in localStorage', async () => {
    const user = userEvent.setup({ delay: null });
    render(<App initialMode="local" initialTheme="light" />);

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');

    const toggle = screen.getByTestId('theme-toggle');
    await user.click(toggle);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem('tokenuse.theme')).toBe('dark');

    await user.click(toggle);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(window.localStorage.getItem('tokenuse.theme')).toBe('light');
  });

  it('displays loading skeleton with aria-busy="true" while probing server', () => {
    const neverResolving = new Promise<Response>(() => {});
    vi.stubGlobal('fetch', vi.fn(() => neverResolving));

    render(<App />);

    const skeleton = screen.getByTestId('loading-skeleton');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
  });

  it('displays empty state with actions and loads sample data on click', async () => {
    const user = userEvent.setup({ delay: null });
    render(<App initialMode="local" initialRecords={[]} />);

    const empty = screen.getByTestId('empty-state');
    expect(empty).toBeInTheDocument();

    await user.click(
      within(empty).getByRole('button', { name: translations.en.app.loadSample }),
    );

    expect(screen.queryByTestId('empty-state')).not.toBeInTheDocument();
    expect(screen.getByTestId('kpi-grid')).toBeInTheDocument();
  });

  it('renders localized StructuredError in role="alert" without English leakage in ar/es locales', async () => {
    const user = userEvent.setup({ delay: null });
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
              code: 'ERR_UNAUTHORIZED',
              message: 'English fallback message that must NOT leak',
            },
          }),
          { status: 401 },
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

    render(<App initialLocale={'ar' as Locale} />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-badge')).toHaveTextContent(
        translations.ar.app.modeServer,
      );
    });

    await user.click(screen.getByTestId('tab-pricing'));
    await user.type(screen.getByLabelText(translations.ar.pricing.modelId), 'gpt-4o');
    await user.click(screen.getByTestId('save-pricing-btn'));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(translations.ar.errors.ERR_UNAUTHORIZED);
    expect(alert).not.toHaveTextContent('English fallback message');

    // Dismiss error
    await user.click(
      screen.getByRole('button', { name: translations.ar.states.dismiss }),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('enforces disabled states on empty ingest and inactive reset buttons', async () => {
    const user = userEvent.setup({ delay: null });
    render(<App initialMode="local" initialRecords={[]} />);

    expect(screen.getByTestId('reset-filters-btn')).toBeDisabled();

    await user.click(screen.getByTestId('tab-sources'));
    const ingestBtn = screen.getByTestId('ingest-submit-btn');
    expect(ingestBtn).toBeDisabled();

    fireEvent.change(screen.getByTestId('ingest-textarea'), {
      target: { value: '"unclosed quote' },
    });
    expect(ingestBtn).toBeEnabled();

    await user.click(ingestBtn);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(translations.en.errors.ERR_INVALID_CSV);
  });
});
