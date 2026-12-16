import { expect, test } from '@playwright/test';
import {
  startIsolatedServer,
  type IsolatedServerHandle,
} from './helpers.js';

test.describe('Loading, Empty & Error States', () => {
  let emptySrv: IsolatedServerHandle | undefined;

  test.afterEach(async () => {
    if (emptySrv) {
      await emptySrv.close();
      emptySrv = undefined;
    }
  });

  test('displays loading skeleton with aria-busy while API requests are in flight', async ({
    page,
  }) => {
    await page.route('**/api/usage/summary**', async (route) => {
      await new Promise((r) => setTimeout(r, 450));
      await route.continue();
    });

    await page.goto('/');
    const skeleton = page.getByTestId('loading-skeleton');
    await expect(skeleton).toBeVisible();
    await expect(skeleton).toHaveAttribute('aria-busy', 'true');

    // Once resolved, skeleton disappears and KPIs appear
    await expect(page.getByTestId('kpi-grid')).toBeVisible();
    await expect(skeleton).toBeHidden();
  });

  test('displays empty state when filters yield 0 records and resets cleanly', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    await page.locator('#filter-search').fill('nonexistent-model-xyz-999');

    const emptyState = page.getByTestId('empty-state');
    await expect(emptyState).toBeVisible();
    await expect(emptyState).toContainText('No usage records to display');

    await emptyState.getByRole('button', { name: 'Reset Filters' }).click();
    await expect(page.getByTestId('kpi-grid')).toBeVisible();
    await expect(emptyState).toBeHidden();
  });

  test('displays empty state with Import Data action on an empty server instance', async ({
    page,
  }) => {
    emptySrv = await startIsolatedServer({ empty: true });
    await page.goto(emptySrv.baseUrl);

    const emptyState = page.getByTestId('empty-state');
    await expect(emptyState).toBeVisible();
    await expect(emptyState).toContainText('No usage records to display');

    await emptyState.getByRole('button', { name: 'Import Data' }).click();
    await expect(page.getByTestId('sources-panel')).toBeVisible();
  });

  test('displays accessible role=alert error banner on API failure and recovers on retry', async ({
    page,
  }) => {
    let failOnce = true;
    await page.route('**/api/usage/summary**', async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'ERR_API_FAILED',
              params: { status: 500 },
              message: 'Internal error',
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');

    const errorBanner = page.getByTestId('error-banner');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toHaveAttribute('role', 'alert');
    await expect(errorBanner).toContainText('HTTP 500');

    // Retry recovers cleanly
    await errorBanner.getByRole('button', { name: 'Retry' }).click();
    await expect(errorBanner).toBeHidden();
    await expect(page.getByTestId('kpi-grid')).toBeVisible();
  });
});
