import { expect, test } from '@playwright/test';
import {
  FIXTURES_CONFIG,
  formatNumberUi,
  formatUsdUi,
  runCliJson,
  type CliSummaryJson,
} from './helpers.js';

test.describe('Interactive Filtering & Charts', () => {
  test('filters by model, source, search, and date range, updates SVG charts, and resets totals', async ({
    page,
  }) => {
    const [
      fullSummary,
      gpt5Summary,
      acmeSummary,
      dateRangeSummary,
    ] = await Promise.all([
      runCliJson<CliSummaryJson>([
        'summary',
        '--config',
        FIXTURES_CONFIG,
        '--format',
        'json',
      ]),
      runCliJson<CliSummaryJson>([
        'summary',
        '--config',
        FIXTURES_CONFIG,
        '--model',
        'gpt-5',
        '--format',
        'json',
      ]),
      runCliJson<CliSummaryJson>([
        'summary',
        '--config',
        FIXTURES_CONFIG,
        '--source',
        'acme-gateway',
        '--format',
        'json',
      ]),
      runCliJson<CliSummaryJson>([
        'summary',
        '--config',
        FIXTURES_CONFIG,
        '--from',
        '2026-03-03',
        '--to',
        '2026-03-04',
        '--format',
        'json',
      ]),
    ]);

    await page.goto('/');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    const kpiCost = page.getByTestId('kpi-total-cost').locator('.kpi-value');
    const kpiTokens = page.getByTestId('kpi-total-tokens').locator('.kpi-value');
    const kpiActivity = page.getByTestId('kpi-activity').locator('.kpi-value');
    const resetBtn = page.getByTestId('reset-filters-btn');

    // Verify SVG charts render
    await expect(
      page.getByTestId('time-series-card').locator('svg[role="img"]'),
    ).toBeVisible();
    await expect(
      page.getByTestId('model-breakdown-panel').locator('svg[role="img"]'),
    ).toBeVisible();
    await expect(
      page.getByTestId('source-breakdown-panel').locator('svg[role="img"]'),
    ).toBeVisible();

    // Toggle granularity & metric on TimeSeriesChart and verify tooltip interaction
    await page.getByTestId('granularity-week').click();
    await expect(page.getByTestId('granularity-week')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByTestId('metric-tokens').click();
    await expect(page.getByTestId('metric-tokens')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByTestId('granularity-day').click();
    await page.getByTestId('metric-cost').click();

    const firstTimeBar = page
      .getByTestId('time-series-card')
      .locator('svg g[role="button"]')
      .first();
    await firstTimeBar.focus();
    await expect(page.getByTestId('chart-tooltip')).toBeVisible();

    // 1. Filter by Model: gpt-5
    await expect(resetBtn).toBeDisabled();
    await page.locator('#filter-model').selectOption('gpt-5');
    await expect(resetBtn).toBeEnabled();

    await expect(kpiCost).toHaveText(formatUsdUi(gpt5Summary.totalCostUsd));
    await expect(kpiTokens).toHaveText(
      formatNumberUi(gpt5Summary.tokens.total),
    );
    await expect(kpiActivity).toHaveText(
      `${formatNumberUi(gpt5Summary.recordCount)} records`,
    );
    await expect(
      page.getByTestId('model-breakdown-panel').locator('tbody tr'),
    ).toHaveCount(1);

    // Check Records tab reflects filtered records
    await page.getByTestId('tab-records').click();
    await expect(
      page.getByTestId('records-panel').locator('tbody tr'),
    ).toHaveCount(gpt5Summary.recordCount);

    // Reset Filters restores full totals
    await resetBtn.click();
    await page.getByTestId('tab-dashboard').click();
    await expect(kpiCost).toHaveText(formatUsdUi(fullSummary.totalCostUsd));
    await expect(kpiTokens).toHaveText(
      formatNumberUi(fullSummary.tokens.total),
    );
    await expect(kpiActivity).toHaveText(
      `${formatNumberUi(fullSummary.recordCount)} records`,
    );

    // 2. Filter by Source: acme-gateway
    await page.locator('#filter-source').selectOption('acme-gateway');
    await expect(kpiCost).toHaveText(formatUsdUi(acmeSummary.totalCostUsd));
    await expect(kpiTokens).toHaveText(
      formatNumberUi(acmeSummary.tokens.total),
    );
    await expect(
      page.getByTestId('source-breakdown-panel').locator('tbody tr'),
    ).toHaveCount(1);
    await resetBtn.click();

    // 3. Filter by Date Range: 2026-03-03 to 2026-03-04
    await page.locator('#filter-from').fill('2026-03-03');
    await page.locator('#filter-to').fill('2026-03-04');
    await expect(kpiCost).toHaveText(
      formatUsdUi(dateRangeSummary.totalCostUsd),
    );
    await expect(kpiTokens).toHaveText(
      formatNumberUi(dateRangeSummary.tokens.total),
    );
    await expect(kpiActivity).toHaveText(
      `${formatNumberUi(dateRangeSummary.recordCount)} records`,
    );
    await resetBtn.click();

    // 4. Filter by Search text
    await page.locator('#filter-search').fill('claude-sonnet-4');
    await expect(kpiActivity).toHaveText('1 records');
    await expect(
      page.getByTestId('model-breakdown-panel').locator('tbody tr'),
    ).toHaveCount(1);

    await resetBtn.click();
    await expect(kpiCost).toHaveText(formatUsdUi(fullSummary.totalCostUsd));
    await expect(kpiTokens).toHaveText(
      formatNumberUi(fullSummary.tokens.total),
    );
    await expect(kpiActivity).toHaveText(
      `${formatNumberUi(fullSummary.recordCount)} records`,
    );
  });
});
