import { expect, test } from '@playwright/test';
import { hallSeats, openHall } from './hall-fixture';
import { computeHallLayout } from '../components/hall/seat-layout';
import { PerspectiveCamera, Vector3 } from 'three';

// The 3D screenshots compare the hall itself, not the 2D panels floating over it.
const HIDE_PLAN = '.seat-plan, .seat-plan-chip { visibility: hidden !important; }';

test('empty space above all four chair styles is not interactive in seated view', async ({ page }) => {
  const views = [
    { section: 'D', from: 'B', to: 'A' }, // classic
    { section: 'A', from: 'D', to: 'C' }, // standard
    { section: 'A', from: 'H', to: 'G' }, // premium
    { section: 'A', from: 'J', to: 'I' }, // recliner
  ];
  const hall = await openHall(page, undefined, views.map(v => `${v.section}-${v.from}-4`));
  const layout = computeHallLayout(hallSeats);
  const canvas = hall.locator('canvas');
  const seatLabel = hall.locator('.hall3d-seatbar-info strong');
  for (const { section, from, to } of views) {
    await page.getByRole('button', { name: `Show section ${section}, row ${from}, seat 5 in the hall` }).click();
    await expect(seatLabel).toContainText(`Section ${section} · Row ${from} · Seat 5`);
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    const camera = new PerspectiveCamera(48, box.width / box.height, 0.05, 300);
    camera.position.set(...layout.seats.get(`${section}-${from}-4`)!.eye);
    camera.lookAt(0, layout.screen.bottom + layout.screen.height * 0.42, layout.screen.z);
    camera.updateMatrixWorld();
    const target = layout.seats.get(`${section}-${to}-4`)!;
    const point = (height: number) => {
      const p = new Vector3(target.position[0], target.position[1] + height, target.position[2] + 0.35).project(camera);
      return { x: box.x + (p.x + 1) * box.width / 2, y: box.y + (1 - p.y) * box.height / 2 };
    };
    // Within the old box extending to 1.5 m, but above every chair model.
    const above = point(1.42);
    expect(above.x).toBeGreaterThan(box.x);
    expect(above.x).toBeLessThan(box.x + box.width);
    expect(above.y).toBeGreaterThan(box.y);
    expect(above.y).toBeLessThan(box.y + box.height);
    await page.mouse.move(above.x, above.y);
    await expect(canvas).not.toHaveCSS('cursor', 'pointer');
    await page.mouse.click(above.x, above.y);
    await expect(seatLabel).toContainText(`Row ${from} · Seat 5`);
  }
});

test('hovering another chair from a seat view lights its surface and clears on exit', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (/shader error|VALIDATE_STATUS false/i.test(message.text())) errors.push(message.text());
  });
  const hall = await openHall(page);
  await hall.getByRole('button', { name: 'Best seats' }).click();
  await hall.getByRole('button', { name: 'Preview seat' }).click();
  const canvas = hall.locator('canvas');
  await canvas.scrollIntoViewIfNeeded();
  const label = await hall.locator('.hall3d-seatbar-info strong').innerText();
  const box = (await canvas.boundingBox())!;

  // Find a visible chair below the screen without depending on one exact
  // pixel across GPU drivers. Cursor feedback comes from the chair geometry.
  let target: { x: number; y: number } | undefined;
  await expect(async () => {
    for (const y of [0.85, 0.75, 0.95, 0.65]) {
      for (const x of [0.4, 0.6, 0.3, 0.7, 0.5]) {
        await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
        if (await canvas.evaluate(el => el.style.cursor === 'pointer')) {
          target = { x: box.x + box.width * x, y: box.y + box.height * y };
          return;
        }
      }
    }
    throw new Error('No chair under the pointer');
  }).toPass();

  // Read actual rendered pixels, including the dark backrest. This also
  // exercises the fallback without bloom (the fixture uses reduced motion).
  const warmPixels = async () => {
    const png = (await canvas.screenshot()).toString('base64');
    return page.evaluate(async data => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const sample = document.createElement('canvas');
      sample.width = image.width; sample.height = image.height;
      const ctx = sample.getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, sample.width, sample.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] > 170 && pixels[i + 1] > 80 && pixels[i] > pixels[i + 2] * 1.5) count++;
      return count;
    }, png);
  };
  await page.mouse.move(0, 0);
  const before = await warmPixels();
  await page.mouse.move(target!.x, target!.y);
  // A lit chair adds thousands of warm pixels. The film grain, new with every
  // frame, moves a few dozen.
  await expect.poll(warmPixels).toBeGreaterThan(before + 500);
  await expect(hall.locator('.hall3d-seatbar-info strong')).toHaveText(label, { useInnerText: true });
  await page.mouse.move(0, 0);
  await expect.poll(async () => Math.abs(await warmPixels() - before)).toBeLessThan(200);
  await page.mouse.click(target!.x, target!.y);
  await expect(hall.locator('.hall3d-seatbar-info strong')).not.toHaveText(label, { useInnerText: true });
  expect(errors).toEqual([]);
});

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
  await page.addStyleTag({ content: HIDE_PLAN });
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
  await page.addStyleTag({ content: HIDE_PLAN });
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

// One test per size, each in a fresh page: run one after the other in the
// same page, the second hall inherited the first one's state and got flaky.
for (const [width, height] of [[1366, 768], [390, 844]] as const) {
  test(`hovering seats never resizes the 3D view at ${width}px (a resize used to undo the visitor's zoom)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const hall = await openHall(page);
    const canvas = hall.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    // A canvas starts at the browser's default 150px until the hall lays it
    // out; measure the real size, or the test sees a "resize" that is just that.
    await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(150);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6);
    await page.mouse.wheel(0, -600);
    // Sweep a grid, not one line: after zooming, a single line can fall
    // between rows or along an aisle.
    await expect(async () => {
      // Where the canvas is now: on a phone the page can still be settling
      // its scroll after the zoom, and a stale position sweeps empty page.
      await canvas.scrollIntoViewIfNeeded();
      const now = (await canvas.boundingBox())!;
      for (const y of [0.55, 0.65, 0.75, 0.85])
        for (let i = 0; i <= 10; i++) {
          await page.mouse.move(now.x + now.width * (0.25 + i * 0.05), now.y + now.height * y, { steps: 2 });
          if (await hall.locator('.hall3d-tip').isVisible()) return;
        }
      throw new Error('no seat under the pointer yet');
    }).toPass({ timeout: 30_000 });
    expect((await canvas.boundingBox())!.height).toBe(box.height);
  });
}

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

test('the floating seat plan picks seats without leaving the 3D view', async ({ page }) => {
  const hall = await openHall(page);
  const plan = hall.getByRole('region', { name: 'Seat plan' });
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('0 of 6 picked');
  const seat = plan.locator('[data-id="A-A-1"]');
  await seat.hover();
  await expect(plan.locator('.seat-plan-seatname')).toContainText('A2');
  await seat.click();
  await expect(plan).toContainText('1 of 6 picked');
  await expect(seat).toHaveClass(/is-mine/);
  await expect(page.locator('.selection-list > div')).toHaveCount(1);
  // Taken seats cannot be picked from the plan either.
  await plan.locator('[data-id="A-A-0"]').click();
  await expect(plan).toContainText('1 of 6 picked');
  // "See the view" sits you in the seat; the plan marks where you are.
  await seat.hover();
  await plan.getByRole('button', { name: 'See the view' }).click();
  await expect(hall.getByRole('button', { name: 'Remove from my seats' })).toBeVisible();
  await expect(seat).toHaveClass(/is-here/);
  await seat.click();
  await expect(plan).toContainText('0 of 6 picked');
  await plan.getByRole('button', { name: 'Hide the seat plan' }).click();
  await expect(plan).toBeHidden();
  await hall.getByRole('button', { name: 'Show the seat plan' }).click();
  await expect(hall.getByRole('region', { name: 'Seat plan' })).toBeVisible();
});
