import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  FIXTURES_DIR,
  formatNumberUi,
  formatUsdUi,
  startIsolatedServer,
  type IsolatedServerHandle,
} from './helpers.js';

test.describe('Sources & Custom Ingestion in UI', () => {
  let srv: IsolatedServerHandle | undefined;

  test.afterEach(async () => {
    if (srv) {
      await srv.close();
      srv = undefined;
    }
  });

  test('ingests structured usage JSON and custom declarative CustomSourceConfig payload', async ({
    page,
  }) => {
    srv = await startIsolatedServer();
    await page.goto(srv.baseUrl);
    await expect(page.getByTestId('kpi-grid')).toBeVisible();
    await expect(
      page.getByTestId('kpi-activity').locator('.kpi-value'),
    ).toHaveText('11 records');

    // 1. Ingest fixtures/import-usage.json (+2 records: 19000 + 4000 = 23000 tokens; or 20000+4000=24000 + 1000+500+2000+500=4000 => 28000 tokens)
    const importJson = fs.readFileSync(
      path.join(FIXTURES_DIR, 'import-usage.json'),
      'utf8',
    );
    await page.getByTestId('tab-sources').click();
    await expect(page.getByTestId('sources-panel')).toBeVisible();

    await page.getByTestId('ingest-textarea').fill(importJson);
    await page.getByTestId('ingest-submit-btn').click();

    await expect(
      page.getByTestId('sources-panel').locator('[role="status"]'),
    ).toContainText('Ingested 2 records');

    await page.getByTestId('tab-dashboard').click();
    await expect(
      page.getByTestId('kpi-activity').locator('.kpi-value'),
    ).toHaveText('13 records');
    await expect(
      page.getByTestId('kpi-total-tokens').locator('.kpi-value'),
    ).toHaveText(formatNumberUi(95600 + 28000));
    await expect(
      page.getByTestId('model-breakdown-panel').locator('tbody'),
    ).toContainText('gpt-4o-mini');
    await expect(
      page.getByTestId('model-breakdown-panel').locator('tbody'),
    ).toContainText('claude-opus-4-20250514');

    // 2. Define and ingest a new CustomSourceConfig without modifying code
    await page.getByTestId('tab-sources').click();

    const customSourceConfig = {
      id: 'e2e-custom-gw',
      name: 'E2E Custom Gateway',
      enabled: true,
      sourceType: 'custom',
      provider: 'custom-ai',
      input: { kind: 'file', path: 'e2e-custom.jsonl', format: 'jsonl' },
      mapping: {
        timestamp: 'ts',
        timestampFormat: 'iso',
        model: 'mdl',
        inputTokens: 'tok_in',
        outputTokens: 'tok_out',
        costUsd: 'usd',
      },
    };

    const customPayload = JSON.stringify({
      ts: '2026-03-05T10:00:00.000Z',
      mdl: 'e2e-custom-model',
      tok_in: 5000,
      tok_out: 1000,
      usd: 0.25,
    });

    await page
      .getByTestId('custom-source-json')
      .fill(JSON.stringify(customSourceConfig, null, 2));
    await page.getByTestId('custom-sample-payload').fill(customPayload);
    await page.getByTestId('ingest-custom-source-btn').click();

    await expect(
      page.getByTestId('sources-panel').locator('[role="status"]'),
    ).toContainText('Ingested 1 records');

    await page.getByTestId('tab-dashboard').click();
    await expect(
      page.getByTestId('kpi-activity').locator('.kpi-value'),
    ).toHaveText('14 records');
    await expect(
      page.getByTestId('kpi-total-tokens').locator('.kpi-value'),
    ).toHaveText(formatNumberUi(95600 + 28000 + 6000));

    const customSourceRow = page
      .getByTestId('source-breakdown-panel')
      .locator('tbody tr', { hasText: 'e2e-custom-gw' });
    await expect(customSourceRow).toBeVisible();
    await expect(customSourceRow.locator('td').nth(3)).toHaveText(
      formatNumberUi(6000),
    );
    await expect(customSourceRow.locator('td').nth(4)).toHaveText(
      formatUsdUi(0.25),
    );
  });
});
