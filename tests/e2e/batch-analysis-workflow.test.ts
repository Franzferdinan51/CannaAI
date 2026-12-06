import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Batch Photo Analysis (/tools/batch-analysis in the NewUI). The component
 * posts each queued image to /api/analyze in sequence; responses are mocked
 * with page.route while the queueing, progress, and status UI run for real.
 */

const imageBuffer = () =>
  fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/plant-sample.png'));

const analysisResponse = {
  success: true,
  analysis: {
    diagnosis: 'Healthy Plant',
    confidence: 95,
    healthScore: 95,
    identifiedIssues: [],
    recommendations: {
      immediate: ['Continue the current regimen'],
      shortTerm: [],
      longTerm: [],
    },
  },
};

async function openBatchTool(page: Page) {
  await page.goto('/tools/batch-analysis');
  await expect(page.getByTestId('batch-photo-analysis')).toBeVisible();
  await expect(page.getByText('Batch Photo Analysis')).toBeVisible();
}

async function addImages(page: Page, names: string[]) {
  await page.getByTestId('batch-image-input').setInputFiles(
    names.map((name) => ({ name, mimeType: 'image/png', buffer: imageBuffer() })),
  );
  await expect(page.getByTestId('batch-image-card')).toHaveCount(names.length);
}

test.describe('Batch photo analysis workflow', () => {
  test('queues uploaded images as pending cards', async ({ page }) => {
    await openBatchTool(page);
    await addImages(page, ['plant-one.png', 'plant-two.png', 'plant-three.png']);

    await expect(page.getByText('3 images selected')).toBeVisible();
    await expect(page.getByTestId('batch-image-status-pending')).toHaveCount(3);
    await expect(page.getByTestId('batch-analyze')).toHaveText(/Analyze All 3 Images/);
  });

  test('analyzes every queued image and reports per-image health scores', async ({ page }) => {
    let analyzeCalls = 0;
    await page.route('**/api/analyze', async (route) => {
      analyzeCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(analysisResponse),
      });
    });

    await openBatchTool(page);
    await addImages(page, ['plant-one.png', 'plant-two.png']);
    await page.getByTestId('batch-analyze').click();

    await expect(page.getByTestId('batch-progress')).toBeVisible();
    await expect(page.getByTestId('batch-image-status-complete')).toHaveCount(2, { timeout: 30000 });
    await expect(page.getByText('95%', { exact: true }).first()).toBeVisible();
    expect(analyzeCalls).toBe(2);
    await expect(page.getByTestId('batch-analyze')).toBeVisible();
  });

  test('marks an image as error when its analysis fails', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'Batch analysis unavailable' }),
      });
    });

    await openBatchTool(page);
    await addImages(page, ['plant-one.png']);
    await page.getByTestId('batch-analyze').click();

    await expect(page.getByTestId('batch-image-status-error')).toHaveCount(1, { timeout: 30000 });
    await expect(page.getByText('Batch analysis unavailable')).toBeVisible();
  });

  test('removes a queued image and clears the queue', async ({ page }) => {
    await openBatchTool(page);
    await addImages(page, ['plant-one.png', 'plant-two.png']);

    const firstCard = page.getByTestId('batch-image-card').first();
    await firstCard.hover();
    await firstCard.getByRole('button', { name: 'Remove plant-one.png' }).click();
    await expect(page.getByTestId('batch-image-card')).toHaveCount(1);
    await expect(page.getByText('1 image selected')).toBeVisible();

    await page.getByRole('button', { name: 'Clear All' }).click();
    await expect(page.getByTestId('batch-image-card')).toHaveCount(0);
  });

  test('ignores non-image files added to the queue', async ({ page }) => {
    await openBatchTool(page);
    await page.getByTestId('batch-image-input').setInputFiles([
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') },
      { name: 'plant-one.png', mimeType: 'image/png', buffer: imageBuffer() },
    ]);
    await expect(page.getByTestId('batch-image-card')).toHaveCount(1);
  });
});
