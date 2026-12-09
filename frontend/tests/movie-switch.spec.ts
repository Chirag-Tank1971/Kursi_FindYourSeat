import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('switches between current screenings and upcoming movies', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [
    { id: 123, title: 'Future film', poster_path: null, release_date: '2027-08-01' },
  ] } }));
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  const switcher = page.getByRole('group', { name: 'Movie listings' });
  await expect(switcher.getByRole('button', { name: 'Showing now' })).toHaveAttribute('aria-pressed', 'true');
  await switcher.getByRole('button', { name: 'Upcoming' }).click();
  await expect(page.getByRole('heading', { name: 'Future film' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kursi Launch Night' })).toBeHidden();
  await switcher.getByRole('button', { name: 'Showing now' }).click();
  await expect(page.getByRole('button', { name: 'View details for Kursi Launch Night' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
