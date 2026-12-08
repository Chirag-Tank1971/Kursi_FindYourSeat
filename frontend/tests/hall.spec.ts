import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('preview, pick and compare two seat views', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.stack ?? e.message));
  page.on('console', msg => { if (/shader error|VALIDATE_STATUS false/i.test(msg.text())) errors.push(msg.text()); });
  const hall = await openHall(page);
  await hall.getByRole('button', { name: 'More seats' }).click();
  await hall.getByRole('button', { name: 'More seats' }).click();
  await hall.getByRole('button', { name: 'Best seats' }).click();
  await expect(hall.locator('.hall3d-group')).toContainText(/seats \d+–\d+/);
  await hall.getByRole('button', { name: 'Preview seat' }).click();
  // The seat bar scores the view and explains the numbers.
  await expect(hall.getByRole('img', { name: /View score \d+ out of 100/ })).toBeVisible();
  await expect(hall.locator('.hall3d-score-facts dt')).toHaveText(['To screen', 'Screen fills', 'Off-centre']);
  await hall.getByRole('button', { name: 'Pick this seat' }).click();
  await expect(hall.getByRole('button', { name: 'Remove from my seats' })).toBeVisible();
  const scene = hall.locator('canvas');
  await expect(scene).toHaveScreenshot('picked-seat.png', { maxDiffPixelRatio: 0.012, timeout: 45_000 });
  await hall.getByRole('button', { name: 'Pin view to compare' }).click();
  await hall.getByRole('button', { name: 'Next seat in this row' }).click();
  const photo = hall.getByRole('img', { name: /Saved view/ });
  await expect(photo).toBeVisible();
  expect(await photo.evaluate(async el => {
    const image = el as HTMLImageElement;
    await image.decode();
    const sample = document.createElement('canvas').getContext('2d')!;
    sample.drawImage(image, 0, 0, 8, 8);
    return sample.getImageData(0, 0, 8, 8).data.some((v, i) => i % 4 !== 3 && v > 25);
  })).toBe(true);
  await hall.getByRole('button', { name: 'Close comparison' }).click();
  await hall.getByRole('button', { name: 'Whole hall' }).click();
  await expect(page.locator('.selection-list > div')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a live hold removes a local pick and updates the open seat view', async ({ page }) => {
  const live: { heldId?: string } = {};
  const hall = await openHall(page, live);
  await hall.getByRole('button', { name: 'Best seats' }).click();
  await hall.getByRole('button', { name: 'Preview seat' }).click();
  await hall.getByRole('button', { name: 'Pick this seat' }).click();
  const label = await hall.locator('.hall3d-seatbar-info strong').innerText();
  const [, section, row, number] = /Section (\w+) · Row (\w+) · Seat (\d+)/i.exec(label)!;
  live.heldId = [section, row, Number(number) - 1].join('-');
  await expect(hall.getByText('Someone else has this seat.')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('.selection-list > div')).toHaveCount(0);
});

test('phone layout keeps the seat controls inside the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const hall = await openHall(page);
  await expect(hall.getByRole('button', { name: 'Best seats' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const areas = hall.getByRole('navigation', { name: 'Go to a section' }).getByRole('button');
  await expect(areas).toHaveText([/^Whole hall/, /^Front \/ Stalls/, /^Standard/, /^Premium/, /^Recliner/]);
  // The switcher scrolls inside the hall; it never widens the page.
  const nav = (await hall.getByRole('navigation', { name: 'Go to a section' }).boundingBox())!;
  expect(nav.x + nav.width).toBeLessThanOrEqual(390);
  const hint = await hall.locator('.hall3d-hint').boundingBox();
  const legend = await hall.locator('.hall3d-legend').boundingBox();
  expect(legend!.y + legend!.height).toBeLessThanOrEqual(hint!.y);
  await expect(hall.locator('canvas')).toHaveScreenshot('phone-overview.png', { maxDiffPixelRatio: 0.012, timeout: 45_000 });
});

test('a booked seat is marked in the hall, and its number on the ticket opens it', async ({ page }) => {
  const hall = await openHall(page, undefined, ['C-D-5']);
  await expect(page.getByRole('heading', { name: /You.re booked/ })).toBeVisible();
  await expect(hall.getByRole('navigation', { name: 'Go to a section' }).getByRole('button', { name: 'Your seat' })).toBeVisible();
  // Scroll away first: the click must bring the hall back into view.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Show section C, row D, seat 6 in the hall' }).click();
  await expect(hall.locator('.hall3d-seatbar-info strong')).toContainText('Section C · Row D · Seat 6');
  await expect(hall.getByText('This seat is in your booking.')).toBeVisible();
  await expect(hall).toBeInViewport({ ratio: 0.5 });
  // Back in the whole hall, the "Your seat" button returns to it.
  await hall.getByRole('button', { name: 'Whole hall' }).first().click();
  await hall.getByRole('button', { name: 'Your seat' }).click();
  await expect(hall.locator('.hall3d-seatbar-info strong')).toContainText('Seat 6');
});

test('the section switcher flies to a section, and leaving a seat returns to it', async ({ page }) => {
  const hall = await openHall(page);
  const nav = hall.getByRole('navigation', { name: 'Go to a section' });
  await expect(nav.getByRole('button', { name: /^Premium/ })).toContainText(/\d+ free/);
  await nav.getByRole('button', { name: /^Premium/ }).click();
  await expect(nav.getByRole('button', { name: /^Premium/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(nav.getByRole('button', { name: 'Whole hall' })).toHaveAttribute('aria-pressed', 'false');
  await hall.getByRole('button', { name: 'Best seats' }).click();
  await hall.getByRole('button', { name: 'Preview seat' }).click();
  await expect(nav).toBeHidden();
  await hall.getByRole('button', { name: 'Back to Premium' }).click();
  await expect(nav.getByRole('button', { name: /^Premium/ })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(nav.getByRole('button', { name: 'Whole hall' })).toHaveAttribute('aria-pressed', 'true');
});

test('hovering seats never resizes the 3D view (a resize used to undo the visitor\'s zoom)', async ({ page }) => {
  for (const [width, height] of [[1366, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const hall = await openHall(page);
    const canvas = hall.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6);
    await page.mouse.wheel(0, -600);
    // Sweep a grid, not one line: after zooming, a single line can fall
    // between rows or along an aisle.
    await expect(async () => {
      for (const y of [0.55, 0.65, 0.75, 0.85])
        for (let i = 0; i <= 10; i++) {
          await page.mouse.move(box.x + box.width * (0.25 + i * 0.05), box.y + box.height * y, { steps: 2 });
          if (await hall.locator('.hall3d-tip').isVisible()) return;
        }
      throw new Error('no seat under the pointer yet');
    }).toPass({ timeout: 30_000 });
    expect((await canvas.boundingBox())!.height).toBe(box.height);
  }
});

test('clicking an available chair in the overview opens the same chair for picking', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 760 });
  const hall = await openHall(page);
  const canvas = hall.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const hint = (await hall.locator('.hall3d-hint').boundingBox())!;
  const tools = (await hall.locator('.hall3d-tools').boundingBox())!;
  expect(tools.y + tools.height).toBeLessThanOrEqual(hint.y);

  // At this viewport the fourth chair in the centre recliner block is just
  // left of centre. Wait for the camera fit and the actual pointer hit.
  const tooltip = hall.locator('.hall3d-tip');
  await expect(async () => {
    const bounds = (await canvas.boundingBox())!;
    await canvas.hover({ position: { x: 0.48 * bounds.width, y: 0.85 * bounds.height } });
    await expect(tooltip).toContainText('Available', { timeout: 800 });
  }).toPass({ timeout: 15_000 });
  const label = await tooltip.locator('strong').innerText();
  await page.mouse.down();
  await page.mouse.up();
  await expect(hall.locator('.hall3d-seatbar-info strong')).toHaveText(label);
  await hall.getByRole('button', { name: 'Pick this seat' }).click();
  await expect(page.locator('.selection-list > div')).toHaveCount(1);
});
