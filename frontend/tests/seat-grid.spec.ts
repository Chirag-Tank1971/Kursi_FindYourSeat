import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

// The 2D seat map is a keyboard grid: one Tab stop, arrow keys inside, and
// every move and choice announced.
test('the seat list works from the keyboard alone', async ({ page }) => {
  await openHall(page);
  await page.getByRole('button', { name: 'Seat list' }).click();
  const grid = page.getByRole('grid', { name: /Seats/ });
  await expect(grid).toBeVisible();

  // Exactly one seat is in the Tab order.
  await expect(grid.locator('[role=gridcell][tabindex="0"]')).toHaveCount(1);

  // It starts on the first free seat (in the fixture, A1 of section A is
  // taken, so that is A2: id A-A-1), and says everything about it.
  const first = grid.locator('[role=gridcell][tabindex="0"]');
  await expect(first).toHaveAttribute('data-seat', 'A-A-1');
  await first.focus();
  await expect(first).toHaveAccessibleName(/^Row A, seat 2, Standard, ₹300, available, \w+ view$/);

  // Right moves along the row, Down to the next row (same place along it).
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(':focus')).toHaveAttribute('data-seat', 'A-A-2');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator(':focus')).toHaveAttribute('data-seat', 'A-B-2');

  // Space chooses it, and says so.
  await page.keyboard.press('Space');
  await expect(page.locator(':focus')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'B3 chosen, 1 of 6' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Your booking' })).toContainText('Section A, B3');

  // Enter removes it again.
  await page.keyboard.press('Enter');
  await expect(page.locator(':focus')).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByRole('status').filter({ hasText: 'B3 removed' })).toBeVisible();

  // Page Down goes to the next section, Ctrl+End to the very last seat.
  await page.keyboard.press('PageDown');
  await expect(page.locator(':focus')).toHaveAttribute('data-seat', /^B-/);
  await page.keyboard.press('Control+End');
  await expect(page.locator(':focus')).toHaveAttribute('data-seat', 'E-J-9');

  // Tab leaves the grid in one press.
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.closest('[role=grid]') ? 'inside' : 'outside')).toBe('outside');
});

test('taken seats say so, and cannot be chosen', async ({ page }) => {
  await openHall(page);
  await page.getByRole('button', { name: 'Seat list' }).click();
  const taken = page.locator('[role=gridcell][aria-disabled=true]').first();
  await expect(taken).toHaveAccessibleName(/taken/);
  await taken.focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole('status').filter({ hasText: /is taken/ })).toBeVisible();
  await expect(taken).toHaveAttribute('aria-selected', 'false');
});
