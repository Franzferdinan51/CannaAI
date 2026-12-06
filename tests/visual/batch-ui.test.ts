import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Visual regression for Batch Photo Analysis (/tools/batch-analysis). The
 * uploaded fixture is a fixed file, so queued cards render identically on
 * every run.
 */

const imageBuffer = () =>
  fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/plant-sample.png'));

test.describe('Batch analysis UI visual tests', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tools/batch-analysis');
    await expect(page.getByTestId('batch-photo-analysis')).toBeVisible();
  });

  test('matches the empty batch tool layout', async ({ page }) => {
    await expect(page).toHaveScreenshot('batch-page.png', { animations: 'disabled' });
  });

  test('matches the batch tool with images queued', async ({ page }) => {
    await page.getByTestId('batch-image-input').setInputFiles([
      { name: 'plant-one.png', mimeType: 'image/png', buffer: imageBuffer() },
      { name: 'plant-two.png', mimeType: 'image/png', buffer: imageBuffer() },
    ]);
    await expect(page.getByTestId('batch-image-card')).toHaveCount(2);
    await expect(page).toHaveScreenshot('batch-images-queued.png', { animations: 'disabled' });
  });
});
