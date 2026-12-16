import { expect, test } from '@playwright/test';
import {
  FIXTURES_CONFIG,
  formatNumberUi,
  formatPctUi,
  formatUsdUi,
  runCliJson,
  type CliBreakdownJson,
  type CliSummaryJson,
} from './helpers.js';

test.describe('CLI vs Live Web UI Parity', () => {
  test('displays identical KPIs, model breakdown, source breakdown, and record count as CLI', async ({
    page,
  }) => {
    const [cliSummary, cliModelBreakdown, cliSourceBreakdown] =
      await Promise.all([
        runCliJson<CliSummaryJson>([
          'summary',
          '--config',
          FIXTURES_CONFIG,
          '--format',
          'json',
        ]),
        runCliJson<CliBreakdownJson>([
          'breakdown',
          '--by',
          'model',
          '--config',
          FIXTURES_CONFIG,
          '--format',
          'json',
        ]),
        runCliJson<CliBreakdownJson>([
          'breakdown',
          '--by',
          'source',
          '--config',
          FIXTURES_CONFIG,
          '--format',
          'json',
        ]),
      ]);

    await page.goto('/');
    await expect(page.getByTestId('mode-badge')).toHaveText('Server');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    // KPI Total Cost
    await expect(
      page.getByTestId('kpi-total-cost').locator('.kpi-value'),
    ).toHaveText(formatUsdUi(cliSummary.totalCostUsd));

    // KPI Total Tokens
    await expect(
      page.getByTestId('kpi-total-tokens').locator('.kpi-value'),
    ).toHaveText(formatNumberUi(cliSummary.tokens.total));

    // KPI Token Split (Input+Output and Cache/Reasoning)
    const expectedIo = formatNumberUi(
      cliSummary.tokens.input + cliSummary.tokens.output,
    );
    await expect(
      page.getByTestId('kpi-token-split').locator('.kpi-value'),
    ).toHaveText(expectedIo);

    // KPI Record Count & Coverage
    await expect(
      page.getByTestId('kpi-activity').locator('.kpi-value'),
    ).toHaveText(`${formatNumberUi(cliSummary.recordCount)} records`);
    await expect(
      page.getByTestId('kpi-activity').locator('.kpi-meta'),
    ).toContainText(
      `${cliSummary.distinctModels.length} models · ${cliSummary.distinctSources.length} sources`,
    );

    // Model Breakdown table parity
    const modelRows = page
      .getByTestId('model-breakdown-panel')
      .locator('tbody tr');
    await expect(modelRows).toHaveCount(cliModelBreakdown.items.length);

    for (let i = 0; i < cliModelBreakdown.items.length; i++) {
      const cliRow = cliModelBreakdown.items[i];
      const uiRow = modelRows.nth(i);
      const cells = uiRow.locator('td');
      await expect(cells.nth(0)).toHaveText(cliRow.label);
      await expect(cells.nth(2)).toHaveText(
        formatNumberUi(cliRow.tokens.total),
      );
      await expect(cells.nth(3)).toHaveText(formatUsdUi(cliRow.totalCostUsd));
      await expect(cells.nth(4)).toHaveText(formatPctUi(cliRow.sharePct));
    }

    // Source Breakdown table parity
    const sourceRows = page
      .getByTestId('source-breakdown-panel')
      .locator('tbody tr');
    await expect(sourceRows).toHaveCount(cliSourceBreakdown.items.length);

    for (let i = 0; i < cliSourceBreakdown.items.length; i++) {
      const cliRow = cliSourceBreakdown.items[i];
      const uiRow = sourceRows.nth(i);
      const cells = uiRow.locator('td');
      await expect(cells.nth(0)).toHaveText(cliRow.label);
      await expect(cells.nth(2)).toHaveText(
        formatNumberUi(cliRow.recordCount),
      );
      await expect(cells.nth(3)).toHaveText(
        formatNumberUi(cliRow.tokens.total),
      );
      await expect(cells.nth(4)).toHaveText(formatUsdUi(cliRow.totalCostUsd));
    }

    // Records tab parity
    await page.getByTestId('tab-records').click();
    await expect(page.getByTestId('records-panel')).toBeVisible();
    await expect(
      page.getByTestId('records-panel').locator('p.card-subtitle'),
    ).toContainText(`of ${formatNumberUi(cliSummary.recordCount)} records`);
    await expect(
      page.getByTestId('records-panel').locator('tbody tr'),
    ).toHaveCount(cliSummary.recordCount);
  });
});
