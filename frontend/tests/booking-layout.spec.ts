import { test, expect } from '@playwright/test';
import { openHall } from './hall-fixture';

test('booking workspace gives the hall room and stacks the receipt on small screens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const hall = await openHall(page);
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const frame = (await hall.boundingBox())!;
    const summary = (await page.locator('.summary').boundingBox())!;
    expect(frame.height).toBeGreaterThanOrEqual(640);
    expect(frame.width).toBeGreaterThan(width > 1100 ? width * 0.65 : width * 0.85);
    if (width <= 1100) expect(summary.y).toBeGreaterThanOrEqual(frame.y + frame.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await hall.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/booking-layout-${width}.png`, fullPage: true });
  }
});
