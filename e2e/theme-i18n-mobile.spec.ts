import { expect, test } from '@playwright/test';

test.describe('Theme, i18n/RTL & Mobile Responsiveness', () => {
  test('toggles Light and Dark themes with CSS variable color updates and persistence', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    const initialTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-theme'),
    );
    expect(initialTheme === 'light' || initialTheme === 'dark').toBe(true);

    const beforeColors = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const card = document.querySelector('.card');
      const cardStyle = card ? getComputedStyle(card) : null;
      return {
        bodyBg: bodyStyle.backgroundColor,
        bodyFg: bodyStyle.color,
        cardBg: cardStyle?.backgroundColor ?? '',
      };
    });

    await page.getByTestId('theme-toggle').click();

    const expectedNext = initialTheme === 'light' ? 'dark' : 'light';
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      expectedNext,
    );

    const afterColors = await page.evaluate(() => {
      const bodyStyle = getComputedStyle(document.body);
      const card = document.querySelector('.card');
      const cardStyle = card ? getComputedStyle(card) : null;
      return {
        bodyBg: bodyStyle.backgroundColor,
        bodyFg: bodyStyle.color,
        cardBg: cardStyle?.backgroundColor ?? '',
      };
    });

    expect(afterColors.bodyBg).not.toBe(beforeColors.bodyBg);
    expect(afterColors.bodyFg).not.toBe(beforeColors.bodyFg);
    expect(afterColors.cardBg).not.toBe(beforeColors.cardBg);

    // Reload verifies localStorage persistence
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      expectedNext,
    );
  });

  test('switches locales en -> es -> ar with RTL layout and localized error alert without English leaks', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');

    // Switch to Spanish
    await page.getByTestId('locale-select').selectOption('es');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.getByTestId('tab-dashboard')).toHaveText('Resumen');
    await expect(page.getByTestId('tab-pricing')).toHaveText('Tarifas');

    // Switch to Arabic (RTL)
    await page.getByTestId('locale-select').selectOption('ar');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

    const computedDir = await page.evaluate(
      () => getComputedStyle(document.documentElement).direction,
    );
    expect(computedDir).toBe('rtl');

    await expect(page.getByTestId('tab-dashboard')).toHaveText('نظرة عامة');
    await expect(page.getByTestId('tab-pricing')).toHaveText('التسعير');
    await expect(page.getByTestId('tab-sources')).toHaveText(
      'المصادر والاستيراد',
    );
    await expect(
      page.getByTestId('kpi-total-cost').locator('.kpi-label'),
    ).toHaveText('إجمالي التكلفة التقريبية');

    // Trigger malformed JSON error in Arabic locale and verify localized alert
    await page.getByTestId('tab-sources').click();
    await page.getByTestId('custom-source-json').fill('{invalid-json');
    await page.getByTestId('save-custom-source-btn').click();

    const alertBanner = page.getByTestId('error-banner');
    await expect(alertBanner).toBeVisible();
    await expect(alertBanner).toHaveAttribute('role', 'alert');

    const alertText = await alertBanner.innerText();
    expect(alertText).toContain('تعذّر إتمام الإجراء');
    expect(alertText).toContain('المحتوى المقدم ليس بتنسيق');
    expect(alertText).not.toMatch(/Unable to complete action|Invalid JSON/i);
  });

  test('renders mobile 375x812 viewport with zero horizontal overflow across all tabs and RTL', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/');
    await expect(page.getByTestId('kpi-grid')).toBeVisible();

    const assertNoOverflow = async (label: string) => {
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        dims.scrollWidth,
        `${label}: scrollWidth (${dims.scrollWidth}) exceeded innerWidth (${dims.innerWidth})`,
      ).toBeLessThanOrEqual(dims.innerWidth);
    };

    await assertNoOverflow('Overview (collapsed filters)');

    // Expand mobile filters
    await page.locator('.filter-toggle-mobile').click();
    await assertNoOverflow('Overview (expanded filters)');

    // Records tab
    await page.getByTestId('tab-records').click();
    await expect(page.getByTestId('records-panel')).toBeVisible();
    await assertNoOverflow('Records tab');

    // Pricing tab
    await page.getByTestId('tab-pricing').click();
    await expect(page.getByTestId('pricing-panel')).toBeVisible();
    await assertNoOverflow('Pricing tab');

    // Sources tab
    await page.getByTestId('tab-sources').click();
    await expect(page.getByTestId('sources-panel')).toBeVisible();
    await assertNoOverflow('Sources tab');

    // Switch to Arabic RTL on mobile and verify zero overflow on Overview & Pricing
    await page.getByTestId('locale-select').selectOption('ar');
    await page.getByTestId('tab-dashboard').click();
    await assertNoOverflow('Overview tab (ar RTL mobile)');

    await page.getByTestId('tab-pricing').click();
    await assertNoOverflow('Pricing tab (ar RTL mobile)');
  });
});
