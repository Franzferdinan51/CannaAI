import { test, expect, type Page } from '@playwright/test';

// The camera flows run against Chromium's fake media device so they work
// headlessly; the camera tests additionally skip non-Chromium engines.
// (Launch args live at file level because Playwright requires it; the
// camera permission is scoped to the camera describe because Firefox does
// not support granting a 'camera' permission.)
test.use({
  launchOptions: {
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
  },
});

/**
 * Live Plant Vision (/live-vision in the NewUI). The page drives a real
 * camera stream through LiveCamera; in Chromium the stream comes from the
 * fake media device, and the /api/live-vision + /api/trichome-analysis
 * responses are mocked with page.route.
 *
 * Note: LiveVision stores the trichome result in state but does not render
 * it, so the trichome test asserts the observable behaviour — the analysis
 * request fires with the trichome payload and the page reports Connected
 * with no error — rather than inventing UI that does not exist.
 */

const liveVisionResponse = {
  success: true,
  timestamp: '2026-12-05T12:00:00.000Z',
  analysis: {
    healthScore: 0.95,
    issues: [],
    recommendations: ['Keep the current feeding schedule'],
    captureInfo: {
      device: { id: 'fake-device', label: 'Fake Camera', mode: 'webcam', type: 'USB Webcam' },
      resolution: { width: 640, height: 480 },
      captureTime: '2026-12-05T12:00:00.000Z',
      processingTime: 42,
    },
  },
};

const trichomeResponse = {
  success: true,
  analysis: {
    maturityStage: 'peak',
    harvestReady: true,
    trichomeCounts: { clear: 10, cloudy: 70, amber: 20 },
  },
};

async function openLiveVision(page: Page) {
  await page.goto('/live-vision');
  await expect(page.getByRole('heading', { name: 'Live Plant Vision' })).toBeVisible();
}

async function startCamera(page: Page) {
  const startButton = page.getByRole('button', { name: 'Start Camera' });
  await expect(startButton).toBeEnabled({ timeout: 15000 });
  await startButton.click();
  await expect(page.getByRole('button', { name: 'Stop Camera' })).toBeVisible({ timeout: 20000 });
  await page.waitForFunction(() => {
    const video = document.querySelector('video');
    return !!video && video.readyState >= 2 && video.videoWidth > 0;
  }, undefined, { timeout: 20000 });
}

test.describe('Live vision plant context', () => {
  test('renders the page and its plant context controls', async ({ page }) => {
    await openLiveVision(page);
    await expect(page.getByText('Disconnected', { exact: true })).toBeVisible();
    await expect(page.getByText('Plant Context')).toBeVisible();

    const strainInput = page.locator('div:has(> label:text-is("Strain (Optional)")) > input');
    await strainInput.fill('Blue Dream');
    await expect(strainInput).toHaveValue('Blue Dream');

    await page
      .locator('div:has(> label:text-is("Growth Stage")) > select')
      .selectOption('flowering');
    await page
      .locator('div:has(> label:text-is("Growing Medium")) > select')
      .selectOption('coco');
    await expect(page.locator('div:has(> label:text-is("Growing Medium")) > select')).toHaveValue('coco');
  });
});

test.describe('Live vision camera workflows (Chromium fake media)', () => {
  // One fake camera at a time: parallel workers starting two fake streams
  // against the same dev servers proved flaky.
  test.describe.configure({ mode: 'serial' });

  test.use({ permissions: ['camera'] });

  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'Fake media devices are only configured for Chromium',
  );

  test('captures a frame and renders the mocked health analysis', async ({ page }) => {
    const requestBodies: any[] = [];
    await page.route('**/api/live-vision', async (route) => {
      requestBodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(liveVisionResponse),
      });
    });

    await openLiveVision(page);
    await startCamera(page);
    await page.getByRole('button', { name: 'Capture & Analyze' }).click();

    await expect(page.getByText('Latest Analysis')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Health Score')).toBeVisible();
    await expect(page.getByText('95%', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Keep the current feeding schedule')).toBeVisible();
    await expect(page.getByText('Analysis History')).toBeVisible();
    await expect(page.getByText('1 recent')).toBeVisible();
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();

    expect(requestBodies).toHaveLength(1);
    expect(requestBodies[0].imageData).toMatch(/^data:image\/jpeg/);
    expect(requestBodies[0].plantContext.growthStage).toBe('vegetative');
  });

  test('runs trichome analysis in microscope mode', async ({ page }) => {
    const requestBodies: any[] = [];
    await page.route('**/api/trichome-analysis', async (route) => {
      requestBodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(trichomeResponse),
      });
    });

    await openLiveVision(page);
    await page.getByRole('button', { name: 'Microscope' }).click();
    await startCamera(page);

    const trichomeButton = page.getByRole('button', { name: 'Trichome Analysis' });
    await expect(trichomeButton).toBeVisible();
    await trichomeButton.click();

    await expect.poll(() => requestBodies.length).toBe(1);
    expect(requestBodies[0].imageData).toMatch(/^data:image\/jpeg/);
    expect(requestBodies[0].analysisOptions.focusArea).toBe('trichomes');
    expect(requestBodies[0].analysisOptions.enableCounting).toBe(true);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    await expect(
      page.getByText('Unable to connect to AI analysis service'),
    ).toHaveCount(0);
  });
});
