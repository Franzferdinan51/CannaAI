import { test, expect } from '@playwright/test';

/**
 * Visual regression for Live Plant Vision (/live-vision) in its idle state
 * (no camera stream started), which renders deterministically.
 */

test.describe('Live vision UI visual tests', () => {
  test('matches the live vision page layout', async ({ page }) => {
    await page.goto('/live-vision');
    await expect(page.getByRole('heading', { name: 'Live Plant Vision' })).toBeVisible();
    await expect(page.getByText('Live Camera Controls')).toBeVisible();
    await expect(page).toHaveScreenshot('live-vision-page.png', { animations: 'disabled' });
  });
});
