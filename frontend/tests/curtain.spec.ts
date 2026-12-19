import { expect, test, type Page } from '@playwright/test';

/**
 * The opening curtains wait for the visitor's first click, so the opening is
 * heard (browsers keep a page silent until then). These run the CSS curtains
 * (a 4-core machine); the 3D curtains share the same gate (useStageCurtain).
 */
async function openHome(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4 });
    // A first visit, as browsers treat it: audio stays suspended until a click
    // or key press. (Playwright's Chromium counts every page as already
    // clicked, so the rule is played out here.)
    let allowed = false;
    for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { allowed = true; }, { capture: true });
    // The machine's own audio is left out: on a busy one it can take seconds to
    // start, and the app rightly skips a sound that would come late.
    Object.defineProperty(BaseAudioContext.prototype, 'state', { get: () => (allowed ? 'running' : 'suspended') });
    AudioContext.prototype.resume = () => (allowed ? Promise.resolve() : new Promise<void>(() => {}));
    // Count the curtain rings' oscillators, to know the opening was played.
    const w = window as unknown as { rings: number };
    w.rings = 0;
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () { w.rings++; return create.call(this); };
  });
  await page.route('**/api/events', route => route.fulfill({ json: { events: [] } }));
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [] } }));
  await page.goto('/');
}
/** The page's time then moves only when told to, so a busy machine can't run into the 8 seconds the curtains wait. */
async function stopClock(page: Page) {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
}
const rings = (page: Page) => page.evaluate(() => (window as unknown as { rings: number }).rings);

test.describe('with motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('the curtains wait for a click, then open with their sound', async ({ page }) => {
    await stopClock(page);
    await openHome(page);
    const cue = page.getByRole('button', { name: 'Start the show' });
    await expect(cue).toBeVisible();
    const lobby = page.locator('.lobby');
    await page.clock.runFor(3500); // longer than the whole opening
    await expect(lobby).toHaveAttribute('data-curtain', 'css');
    await expect(lobby).toHaveAttribute('data-hold', 'true');
    expect(await rings(page)).toBe(0);

    // Clicked where it is (a locator click scrolls first, which shifts the hero).
    const box = (await cue.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(cue).toBeHidden();
    await expect.poll(() => rings(page)).toBeGreaterThan(10);
    await page.clock.runFor(3500);
    await expect(lobby).toHaveAttribute('data-curtain', 'static');
  });

  test('left alone, they open by themselves, silently', async ({ page }) => {
    await stopClock(page);
    await openHome(page);
    const cue = page.getByRole('button', { name: 'Start the show' });
    await expect(cue).toBeVisible();
    await expect(page.locator('.lobby')).toHaveAttribute('data-curtain', 'css');
    await page.clock.runFor(8500);
    await expect(cue).toBeHidden();
    await page.clock.runFor(3500);
    await expect(page.locator('.lobby')).toHaveAttribute('data-curtain', 'static');
    expect(await rings(page)).toBe(0);
  });

  test('scrolling on opens them silently', async ({ page }) => {
    await openHome(page);
    await expect(page.getByRole('button', { name: 'Start the show' })).toBeVisible();
    await page.mouse.move(400, 400);
    // On a busy machine the first wheel can land before the page is listening.
    await expect(async () => {
      await page.mouse.wheel(0, 100);
      await expect(page.getByRole('button', { name: 'Start the show' })).toBeHidden({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await expect(page.locator('.lobby')).toHaveAttribute('data-curtain', 'static', { timeout: 15000 });
    expect(await rings(page)).toBe(0);
  });

  test('with sound switched off they do not wait', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('kursi-sound', 'off'));
    await openHome(page);
    await expect(page.locator('.lobby')).toHaveAttribute('data-curtain', 'static', { timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Start the show' })).toHaveCount(0);
  });
});

test('reduced motion: no curtains, nothing to wait for', async ({ page }) => {
  await openHome(page);
  await expect(page.locator('.lobby')).toHaveAttribute('data-curtain', 'static');
  await expect(page.getByRole('button', { name: 'Start the show' })).toHaveCount(0);
});
