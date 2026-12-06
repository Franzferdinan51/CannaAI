import { test, expect } from '@playwright/test';

/**
 * Visual regression for the Plant Health Scanner (/scanner). The strains
 * endpoint is mocked so the strain list renders identically on every run.
 */

test.describe('Scanner UI visual tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/strains', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          strains: [
            {
              id: 'strain-granddaddy-purple',
              name: 'Granddaddy Purple',
              type: 'Indica',
              lineage: 'Purple Urkle x Big Bud',
            },
            {
              id: 'strain-blue-dream',
              name: 'Blue Dream',
              type: 'Sativa',
              lineage: 'Blueberry x Haze',
            },
          ],
        }),
      });
    });
    await page.goto('/scanner');
    await expect(page.getByRole('heading', { name: 'Plant Health Scanner' })).toBeVisible();
    await expect(page.getByRole('option', { name: /Granddaddy Purple/ })).toBeVisible();
  });

  test('matches the scanner page layout', async ({ page }) => {
    await expect(page).toHaveScreenshot('scanner-page.png', { animations: 'disabled' });
  });

  test('matches the scanner with a strain selected', async ({ page }) => {
    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await expect(page.getByText('Granddaddy Purple Details')).toBeVisible();
    await expect(page).toHaveScreenshot('scanner-strain-selected.png', { animations: 'disabled' });
  });
});
