import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Deeper coverage of the Plant Health Scanner (/scanner in the NewUI):
 * form behaviour, validation, provider error states, and re-analysis.
 * AI responses are mocked with page.route; the UI under test is real.
 */

const imageBuffer = () =>
  fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/plant-sample.png'));

const tinyImageBuffer = () =>
  Buffer.from(
    fs.readFileSync(
      path.join(process.cwd(), 'tests/fixtures/report-quality-sample.png.base64'),
      'utf8',
    ).trim(),
    'base64',
  );

const strainsResponse = {
  strains: [
    {
      id: 'strain-granddaddy-purple',
      name: 'Granddaddy Purple',
      type: 'Indica',
      lineage: 'Purple Urkle x Big Bud',
    },
  ],
};

const analysisResponse = {
  success: true,
  analysis: {
    diagnosis: 'Healthy Plant',
    confidence: 95,
    healthScore: 95,
    severity: 'mild',
    urgency: 'low',
    symptomsMatched: [],
    causes: [],
    treatment: [],
    identifiedIssues: [],
    recommendations: {
      immediate: ['Continue the current regimen'],
      shortTerm: [],
      longTerm: [],
    },
  },
  imageInfo: { format: 'PNG', dimensions: '220x220' },
};

async function openScanner(page: Page) {
  await page.route('**/api/strains', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(strainsResponse),
    });
  });
  await page.goto('/scanner');
  await expect(page.getByRole('heading', { name: 'Plant Health Scanner' })).toBeVisible();
}

async function uploadPhoto(page: Page) {
  await page.locator('input[type="file"]').setInputFiles({
    name: 'plant.png',
    mimeType: 'image/png',
    buffer: imageBuffer(),
  });
  await expect(page.getByAltText('Captured plant')).toBeVisible();
}

test.describe('Photo analysis workflow (scanner)', () => {
  test.beforeEach(async ({ page }) => {
    await openScanner(page);
  });

  test('keeps Analyze disabled until a strain and symptoms or an image are provided', async ({ page }) => {
    const analyzeButton = page.getByRole('button', { name: 'Analyze plant' });
    await expect(analyzeButton).toBeDisabled();

    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await expect(analyzeButton).toBeDisabled();

    await page
      .getByPlaceholder('Describe what you observe: yellowing leaves, spots, curling, etc.')
      .fill('Healthy green leaves');
    await expect(analyzeButton).toBeEnabled();
  });

  test('sends the completed form to the analyze endpoint and supports re-analysis', async ({ page }) => {
    const payloads: any[] = [];
    await page.route('**/api/analyze', async (route) => {
      payloads.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(analysisResponse),
      });
    });

    await uploadPhoto(page);
    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await page
      .getByPlaceholder('Describe what you observe: yellowing leaves, spots, curling, etc.')
      .fill('Yellowing lower leaves');
    await page.getByPlaceholder('6.2').fill('6.2');
    await page.getByPlaceholder('75').fill('75');
    await page.getByPlaceholder('50').fill('55');
    await page
      .locator('div:has(> label:text-is("Growth Stage")) > select')
      .selectOption('flowering');

    await page.getByRole('button', { name: 'Show advanced scanner settings' }).click();
    await page
      .locator('div:has(> label:text-is("Growing Medium")) > select')
      .selectOption('coco');

    await page.getByRole('button', { name: 'Analyze plant' }).click();
    await expect(page.getByText('Healthy Plant', { exact: true })).toBeVisible();

    expect(payloads).toHaveLength(1);
    expect(payloads[0].strain).toBe('Granddaddy Purple');
    expect(payloads[0].leafSymptoms).toBe('Yellowing lower leaves');
    expect(payloads[0].phLevel).toBe('6.2');
    expect(payloads[0].temperature).toBe('75');
    expect(payloads[0].humidity).toBe('55');
    expect(payloads[0].growthStage).toBe('flowering');
    expect(payloads[0].medium).toBe('coco');
    expect(typeof payloads[0].plantImage).toBe('string');

    await page.getByRole('button', { name: 'Re-analyze selected plant image' }).click();
    await expect.poll(() => payloads.length).toBe(2);
    await expect(page.getByText('Healthy Plant', { exact: true })).toBeVisible();
  });

  test('rejects non-image and undersized uploads with validation messages', async ({ page }) => {
    await page.locator('input[type="file"]').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    });
    await expect(page.getByText('File must be an image')).toBeVisible();
    await expect(page.getByAltText('Captured plant')).toHaveCount(0);

    await page.locator('input[type="file"]').setInputFiles({
      name: 'tiny.png',
      mimeType: 'image/png',
      buffer: tinyImageBuffer(),
    });
    await expect(page.getByText('Image too small. Please use a larger image')).toBeVisible();
    await expect(page.getByAltText('Captured plant')).toHaveCount(0);
  });

  test('removes a selected image and restores the upload choices', async ({ page }) => {
    await uploadPhoto(page);
    await page.getByRole('button', { name: 'Remove selected plant image' }).click();
    await expect(page.getByAltText('Captured plant')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Upload plant image' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open camera' })).toBeVisible();
  });

  test('shows the error state when the provider reports failure', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'Local vision provider timed out' }),
      });
    });

    await uploadPhoto(page);
    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await page.getByRole('button', { name: 'Analyze plant' }).click();

    await expect(page.getByText('Analysis unavailable')).toBeVisible();
    await expect(page.getByText('Local vision provider timed out').first()).toBeVisible();
    await expect(page.getByText('Error', { exact: true }).first()).toBeVisible();
  });

  test('shows the error state when the analyze request fails over HTTP', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'Internal error' }),
      });
    });

    await uploadPhoto(page);
    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await page.getByRole('button', { name: 'Analyze plant' }).click();

    await expect(page.getByText('Analysis unavailable')).toBeVisible();
    await expect(page.getByText('Error', { exact: true }).first()).toBeVisible();
  });

  test('reset clears the form and the selected image', async ({ page }) => {
    await uploadPhoto(page);
    await page.getByRole('option', { name: /Granddaddy Purple/ }).click();
    await page
      .getByPlaceholder('Describe what you observe: yellowing leaves, spots, curling, etc.')
      .fill('Some symptoms');

    await page.getByRole('button', { name: 'Reset plant analysis form' }).click();

    await expect(page.getByAltText('Captured plant')).toHaveCount(0);
    await expect(
      page.getByPlaceholder('Describe what you observe: yellowing leaves, spots, curling, etc.'),
    ).toHaveValue('');
    await expect(page.getByRole('button', { name: 'Analyze plant' })).toBeDisabled();
  });
});
