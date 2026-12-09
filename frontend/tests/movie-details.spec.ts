import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('shows movie facts and keeps upcoming films unbookable', async ({ page }) => {
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [{ id: 42, title: 'Future Film', poster_path: null, release_date: '2027-08-01' }] } }));
  await page.route('**/api/movies/42/details', route => route.fulfill({ json: { title: 'Future Film', overview: 'A story.', runtime: 120, language: 'hi', rating: 8, voteCount: 10, genres: ['Drama'], cast: [{ name: 'Actor', character: 'Hero' }], directors: ['Director'] } }));
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('group', { name: 'Movie listings' }).getByRole('button', { name: 'Upcoming' }).click();
  await page.getByRole('button', { name: 'View details for Future Film' }).click();
  const section = page.locator('.film-page');
  await expect(section.getByText('A story.')).toBeVisible();
  await expect(section.getByText('Director', { exact: true }).last()).toBeVisible();
  await expect(section.getByText('Actor')).toBeVisible();
  await expect(section.getByText('Bookings are not available yet.')).toBeVisible();
  await section.getByRole('button', { name: 'Back to movies' }).click();
  await expect(section).toBeHidden();
});
