import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { openHall } from './hall-fixture';

/**
 * Automated accessibility checks (axe-core, WCAG 2.2 A and AA rules) on the
 * main screens. Fails on any serious or critical violation and lists what it
 * found, so a regression names the element and the rule.
 *
 * Automated checks catch a part of accessibility problems, not all of them:
 * the keyboard paths are tested separately (seat-grid.spec.ts).
 */
async function expectAccessible(page: Page, label: string, exclude: string[] = []) {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  for (const selector of exclude) builder = builder.exclude(selector);
  const { violations } = await builder.analyze();
  const serious = violations.filter(v => v.impact === 'serious' || v.impact === 'critical');
  const report = serious.map(v => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 4).map(n => n.target.join(' ')).join('\n  ')}`).join('\n');
  expect(serious, `${label}:\n${report}`).toEqual([]);
}

// The WebGL canvas is described by its own label and the seat list is the
// accessible alternative to it; axe cannot see inside a canvas anyway.
const CANVAS = '.hall3d canvas';

test('home page', async ({ page }) => {
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [] } }));
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await expect(page.getByRole('heading', { name: 'Showing now' })).toBeVisible();
  await expectAccessible(page, 'Home');
});

test('seat selection, as a seat list', async ({ page }) => {
  await openHall(page);
  await page.getByRole('button', { name: 'Seat list' }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await expectAccessible(page, 'Seat list', [CANVAS]);
});

test('sign in', async ({ page }) => {
  await page.route('**/api/events', route => route.fulfill({ json: { events: [] } }));
  await page.route('**/api/movies/upcoming', route => route.fulfill({ json: { movies: [] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectAccessible(page, 'Sign in');
});

test('how it is built, including the live seat-grid demo', async ({ page }) => {
  await page.goto('/how-its-built');
  await expect(page.getByRole('heading', { level: 1, name: 'How Kursi is built' })).toBeVisible();
  await expect(page.getByRole('grid')).toBeVisible();
  await expectAccessible(page, 'How it is built');
});
