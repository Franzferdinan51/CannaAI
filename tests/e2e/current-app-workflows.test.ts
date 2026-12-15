import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * End-to-end workflows for the current CannaAI application (the Vite NewUI
 * served on :5174). All AI-backed endpoints are mocked with page.route so
 * the suites stay hermetic; the flows themselves run against the real UI.
 */

const imageBuffer = () =>
  fs.readFileSync(path.join(process.cwd(), 'tests/fixtures/plant-sample.png'));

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

const growTodayResponse = {
  success: true,
  data: {
    generatedAt: '2026-12-05T12:00:00.000Z',
    rooms: [{ id: 'room-1', name: 'Test Tent', active: true }],
    plants: [
      {
        id: 'plant-1',
        name: 'PK2-1',
        stage: 'vegetative',
        plantedDate: '2026-11-20T00:00:00.000Z',
        strain: { id: 'strain-granddaddy-purple', name: 'Granddaddy Purple', type: 'Indica', lineage: 'Purple Urkle x Big Bud' },
        room: { id: 'room-1', name: 'Test Tent' },
      },
    ],
    primaryPlant: {
      id: 'plant-1',
      name: 'PK2-1',
      stage: 'vegetative',
      plantedDate: '2026-11-20T00:00:00.000Z',
      strain: { id: 'strain-granddaddy-purple', name: 'Granddaddy Purple', type: 'Indica', lineage: 'Purple Urkle x Big Bud' },
      room: { id: 'room-1', name: 'Test Tent' },
    },
    targets: { temperatureF: [70, 82], humidity: [45, 65], vpd: [0.8, 1.2] },
    climate: {
      sensorId: 'sensor-1',
      sensorName: 'Tent sensor',
      timestamp: new Date().toISOString(),
      temperature: 77,
      humidity: 55,
      vpd: 1.05,
      vpdDevice: 1.04,
      vpdCalculated: 1.05,
      ports: [],
    },
    last24Hours: {
      temperature: { min: 70, max: 80, average: 75, count: 2 },
      humidity: { min: 50, max: 60, average: 55, count: 2 },
      vpd: { min: 0.9, max: 1.1, average: 1.0, count: 2 },
      points: [
        { timestamp: '2026-12-05T10:00:00.000Z', temperature: 74, humidity: 54, vpd: 1.0 },
        { timestamp: '2026-12-05T11:00:00.000Z', temperature: 77, humidity: 55, vpd: 1.05 },
      ],
    },
    tasks: [],
    alerts: [],
    actions: [],
    analyses: [],
    latestPhoto: null,
  },
};

async function mockStrains(page: Page) {
  await page.route('**/api/strains', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(strainsResponse),
    });
  });
}

async function openScanner(page: Page) {
  await mockStrains(page);
  await page.goto('/scanner');
  await expect(page).toHaveTitle('CannaAI Pro - Cannabis Cultivation Management');
  await expect(page.getByRole('heading', { name: 'Plant Health Scanner' })).toBeVisible();
}

async function selectStrain(page: Page, name = 'Granddaddy Purple') {
  await page.getByRole('option', { name: new RegExp(name) }).click();
}

async function uploadPhoto(page: Page) {
  await page.locator('input[type="file"]').setInputFiles({
    name: 'plant.png',
    mimeType: 'image/png',
    buffer: imageBuffer(),
  });
  await expect(page.getByAltText('Captured plant')).toBeVisible();
}

test.describe('Current CannaAI workflows', () => {
  test('loads the grow command dashboard at the app root', async ({ page }) => {
    await page.route('**/api/grow/today', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(growTodayResponse),
      });
    });
    await page.route('**/api/health', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, status: 'ok' }),
      });
    });

    await page.goto('/');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: /Grow command/ })).toBeVisible();
    await expect(page.getByText('Test Tent live')).toBeVisible();
    await expect(page.getByText('77.0°F')).toBeVisible();
    await expect(page.getByText('1 active plant')).toBeVisible();
  });

  test('runs a mocked photo analysis and records it in Recent Scans', async ({ page }) => {
    await openScanner(page);
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(analysisResponse),
      });
    });

    await uploadPhoto(page);
    await selectStrain(page);
    await page.getByPlaceholder(
      'Describe what you observe: yellowing leaves, spots, curling, etc.',
    ).fill('Healthy green leaves');

    const analyzeButton = page.getByRole('button', { name: 'Analyze plant' });
    await expect(analyzeButton).toBeEnabled();
    await analyzeButton.click();

    await expect(page.getByRole('heading', { name: 'Analysis Results' })).toBeVisible();
    await expect(page.getByText('Healthy Plant', { exact: true })).toBeVisible();
    await expect(page.getByText('Confidence:')).toBeVisible();
    await expect(page.getByText('Healthy', { exact: true }).first()).toBeVisible();

    await expect(page.getByRole('heading', { name: 'Recent Scans' })).toBeVisible();
    await expect(page.locator('img[alt="Plant"]')).toHaveCount(1);
    await expect(page.getByText('Total Scans')).toBeVisible();
  });

  test('analyzes a batch of photos from the batch tool', async ({ page }) => {
    await page.route('**/api/analyze', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(analysisResponse),
      });
    });

    await page.goto('/tools/batch-analysis');
    await expect(page.getByTestId('batch-photo-analysis')).toBeVisible();
    await page.getByTestId('batch-image-input').setInputFiles([
      { name: 'plant-one.png', mimeType: 'image/png', buffer: imageBuffer() },
      { name: 'plant-two.png', mimeType: 'image/png', buffer: imageBuffer() },
    ]);
    await expect(page.getByTestId('batch-image-card')).toHaveCount(2);
    await page.getByTestId('batch-analyze').click();
    await expect(page.getByTestId('batch-image-status-complete')).toHaveCount(2, { timeout: 30000 });
  });

  test('records a revenue entry from the Costs tracker', async ({ page }) => {
    const records: Array<{ id: string; occurredAt: string; category: string; amount: number; note: string | null }> = [];
    const posted: Array<Record<string, unknown>> = [];

    await page.route('**/api/costs**', async (route) => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData() || '{}');
        posted.push(body);
        const created = {
          id: `cost-${records.length + 1}`,
          occurredAt: body.occurredAt,
          category: body.category,
          amount: body.amount,
          note: body.note ?? null,
        };
        records.push(created);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: created, costRecord: created }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { costRecords: records, total: records.length },
          costRecords: records,
        }),
      });
    });

    await page.goto('/tools/costs');
    await expect(page.getByRole('heading', { name: 'Grow Finances' })).toBeVisible();

    await page.selectOption('#cost-kind', 'revenue');
    await page.fill('#cost-amount', '250');
    await page.fill('#cost-note', 'Dispensary sale');
    await page.getByRole('button', { name: 'Add entry' }).click();

    await expect(page.getByText('Dispensary sale')).toBeVisible();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toEqual(expect.objectContaining({ category: 'revenue', amount: 250 }));
    await expect(page.getByText('$250.00').first()).toBeVisible();
  });
});
