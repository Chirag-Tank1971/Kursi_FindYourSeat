import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('the sound switch turns effects off, and remembers it', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.stack ?? e.message));
  const hall = await openHall(page);
  const sound = page.getByRole('button', { name: 'Sound' });
  await expect(sound).toHaveAttribute('aria-pressed', 'true');

  // Picking a seat with sound on starts the audio engine (the click unlocks it).
  await hall.getByRole('region', { name: 'Seat plan' }).locator('[data-id="A-A-1"]').click();
  await expect.poll(() => page.evaluate(() => document.querySelectorAll('.seat-plan-seat.is-mine').length)).toBe(1);

  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => localStorage.getItem('kursi-sound'))).toBe('off');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sound' })).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});
