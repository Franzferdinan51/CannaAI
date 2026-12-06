/**
 * Browser-level performance checks for the current photo-analysis workflow
 * (the Plant Health Scanner in the NewUI). Uploads use a fixed on-disk
 * fixture so the checks stay hermetic.
 */
import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const imageBuffer = () =>
  fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/plant-sample.png'));

const upload = async (page: Page, name = 'plant.png') => {
  await page.goto('/scanner');
  await page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: 'image/png',
    buffer: imageBuffer(),
  });
  await expect(page.getByAltText('Captured plant')).toBeVisible();
};

test.describe('Photo analysis performance', () => {
  test('renders an uploaded image promptly', async ({ page }) => {
    const started = Date.now();
    await upload(page);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test('supports repeated uploads without losing the preview', async ({ page }) => {
    for (let index = 0; index < 5; index += 1) {
      await upload(page, `plant-${index}.png`);
    }
  });

  test('handles concurrent photo preparation in separate sessions', async ({ browser }) => {
    const contexts = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()]);
    const pages = await Promise.all(contexts.map((context) => context.newPage()));
    const started = Date.now();

    try {
      await Promise.all(pages.map((page, index) => upload(page, `concurrent-${index}.png`)));
      expect(Date.now() - started).toBeLessThan(15000);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
