import { expect, test } from '@playwright/test';
import {
  formatUsdUi,
  startIsolatedServer,
  type IsolatedServerHandle,
} from './helpers.js';

test.describe('Pricing Override Recalculation', () => {
  let srv: IsolatedServerHandle | undefined;

  test.afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = undefined;
    }
  });

  test('adding and removing a pricing override updates live KPI and model breakdown costs accurately', async ({
    page,
  }) => {
    srv = await startIsolatedServer();
    await page.goto(srv.baseUrl);
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    // Baseline fixture cost: $0.22598 -> $0.226
    const kpiCost = page.getByTestId('kpi-total-cost').locator('.kpi-value');
    await expect(kpiCost).toHaveText(formatUsdUi(0.22598));

    // Open Pricing tab and override gemini-2.5-flash
    // Fixture gemini-2.5-flash has: input=6000, output=1000, cacheRead=2000
    // Default rate (0.3 / 2.5 / 0.075) = $0.00445
    // New override rate (10 / 20 / 5) = $0.09
    // Expected new total = 0.22598 - 0.00445 + 0.09 = 0.31153
    await page.getByTestId('tab-pricing').click();
    await expect(page.getByTestId('pricing-panel')).toBeVisible();

    await page.locator('#pricing-model-id').fill('gemini-2.5-flash');
    await page.locator('#pricing-provider').fill('google');
    await page.locator('#pricing-input').fill('10');
    await page.locator('#pricing-output').fill('20');
    await page.locator('#pricing-cache-read').fill('5');
    await page.locator('#pricing-notes').fill('E2E override');
    await page.getByTestId('save-pricing-btn').click();

    await expect(
      page.getByTestId('pricing-panel').locator('[role="status"]'),
    ).toBeVisible();

    const overriddenRuleRow = page
      .getByTestId('pricing-panel')
      .locator('tbody tr', { hasText: 'gemini-2.5-flash' })
      .first();
    await expect(overriddenRuleRow.locator('td').nth(2)).toContainText(
      'Override',
    );

    // Switch back to Overview and verify recalculated KPI & model breakdown row
    await page.getByTestId('tab-dashboard').click();
    await expect(kpiCost).toHaveText(formatUsdUi(0.31153));

    const flashRow = page
      .getByTestId('model-breakdown-panel')
      .locator('tbody tr', { hasText: 'gemini-2.5-flash' });
    await expect(flashRow.locator('td').nth(3)).toHaveText(formatUsdUi(0.09));
    await expect(flashRow.locator('td').nth(5)).toContainText('Priced');

    // Remove the override and verify cost returns to baseline
    await page.getByTestId('tab-pricing').click();
    const pricingRow = page
      .getByTestId('pricing-panel')
      .locator('tbody tr', { hasText: 'gemini-2.5-flash' })
      .first();
    await pricingRow.getByRole('button', { name: 'Remove' }).click();

    await expect(
      page
        .getByTestId('pricing-panel')
        .locator('tbody tr', { hasText: 'gemini-2.5-flash' })
        .first()
        .locator('td')
        .nth(2),
    ).toContainText('Default');

    await page.getByTestId('tab-dashboard').click();
    await expect(kpiCost).toHaveText(formatUsdUi(0.22598));
  });
});
