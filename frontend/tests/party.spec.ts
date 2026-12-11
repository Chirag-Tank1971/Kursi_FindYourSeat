import { expect, test, type Page } from '@playwright/test';
import { openHall } from './hall-fixture';

const priya = { id: 'u-priya', name: 'Priya Shah', color: '#5ec8f2', picks: ['B-C-4', 'B-C-5'], looking: 'B-D-4', at: 0 };
const me = { id: 'u-me', name: 'Guest', color: '#f27ea9', picks: [] as string[], looking: null, at: 0 };

/** Fake party API: the stream reports Priya (and you); presence posts are recorded. */
async function fakeParty(page: Page) {
  const posts: { picks: string[]; looking: string | null }[] = [];
  await page.route('**/parties/*/stream', route => route.fulfill({
    contentType: 'text/event-stream',
    body: `retry: 60000\nevent: party\ndata: ${JSON.stringify([priya, me])}\n\n`,
  }));
  await page.route('**/parties/*/presence', async route => {
    if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
    await route.fulfill(route.request().method() === 'DELETE' ? { status: 204 } : { json: { you: me.id, members: [priya, me] } });
  });
  return posts;
}

test('book together: start a party, see a friend live, and avoid their seats', async ({ page }) => {
  const posts = await fakeParty(page);
  await openHall(page);
  await page.getByRole('button', { name: 'Seat list' }).click();

  // Start a party: the address becomes the invite link.
  await page.getByRole('button', { name: 'Book together' }).click();
  await expect(page).toHaveURL(/\?show=fixture&party=[A-Za-z0-9_-]{16,}/);
  const people = page.getByRole('list', { name: 'People in this party' });
  await expect(people).toContainText('Priya Shah');
  await expect(people).toContainText('Guest (you)');
  await expect(page.getByRole('status').filter({ hasText: '1 friend is choosing with you.' })).toBeVisible();

  // Priya's picks are on the seat map, in her colour, with her initials.
  const hers = page.locator('[data-seat="B-C-4"]');
  await expect(hers).toHaveClass(/party-pick/);
  await expect(hers).toHaveAccessibleName(/chosen by Priya Shah/);
  await expect(hers.locator('.seat-party-badge')).toHaveAttribute('data-initials', 'PS');
  // ...and so is the seat she is looking at.
  await expect(page.locator('[data-seat="B-D-4"]')).toHaveClass(/party-looking/);

  // Choosing her seat is refused, kindly.
  await hers.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('status').filter({ hasText: 'Priya Shah has chosen C5.' })).toBeVisible();
  await expect(hers).toHaveAttribute('aria-selected', 'false');

  // The seat beside her is fine, and the party is told about it.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Space');
  await expect(page.locator('[data-seat="B-C-2"]')).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => posts.some(post => post.picks.includes('B-C-2'))).toBe(true);

  // Leaving clears the link and the panel.
  await page.getByRole('button', { name: 'Leave party' }).click();
  await expect(page).not.toHaveURL(/party=/);
  await expect(page.getByRole('button', { name: 'Book together' })).toBeVisible();
});

test('an invite link opens the show and joins the party', async ({ page }) => {
  await fakeParty(page);
  // openHall sets up the fixture API and a signed-in guest; then arrive by link.
  await openHall(page);
  await page.goto('/?show=fixture&party=invite-link-0123456789');
  await expect(page.getByRole('heading', { name: 'Kursi Launch Night' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'People in this party' })).toContainText('Priya Shah');
});
