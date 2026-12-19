import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** Home page with three films showing and one coming soon. */
async function openHome(page: Page) {
  const show = (id: string, name: string) => ({ id, name, venue: 'Kursi Arena, Mumbai', startsAt: '2027-02-20T14:00:00Z', status: 'on_sale', highDemand: false, maxSeatsPerBooking: 6 });
  await page.route('**/api/events', route => route.fulfill({ json: { events: [show('a', 'Spider-Man: Brand New Day'), show('b', 'Godzilla Minus Zero'), show('c', 'Street Fighter')] } }));
  await page.route('**/api/events/*/seats', route => route.fulfill({ json: { seats: [] } }));
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [{ id: 7, title: 'King', poster_path: null, release_date: '2027-03-01' }] } }));
  await page.goto('/');
}

test('searching filters the films, and Enter opens the only match', async ({ page }) => {
  await openHome(page);
  const films = page.locator('.coverflow:visible h3');
  const search = page.getByRole('searchbox', { name: 'Search films by title' });
  await expect(films).toHaveCount(3);
  await search.fill('spiderman');
  await expect(films).toHaveText(['Spider-Man: Brand New Day']);
  await expect(page.locator('.film-search-count')).toHaveText('1 film');
  await search.press('Escape');
  await expect(films).toHaveCount(3);
  await search.fill('godz');
  await search.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Godzilla Minus Zero' })).toBeVisible();
});

test('a film in the other list is offered, and no match can be cleared', async ({ page }) => {
  await openHome(page);
  const search = page.getByRole('searchbox', { name: 'Search films by title' });
  await search.fill('king');
  await page.getByRole('button', { name: 'See it in Upcoming' }).click();
  await expect(page.locator('.coverflow:visible h3')).toHaveText(['King']);
  await search.fill('nothing like this');
  await expect(page.locator('.shows-nomatch:visible')).toContainText('No film matches “nothing like this”.');
  const { violations } = await new AxeBuilder({ page }).include('#shows').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.filter(v => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  await page.locator('.shows-nomatch:visible').getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
});
