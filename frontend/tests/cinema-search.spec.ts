import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('movie, format, location and showtime lead to the seat map', async ({ page }) => {
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('State').fill('Maharashtra');
  await page.getByLabel('City', { exact: true }).fill('Mumbai');
  await page.getByRole('button', { name: 'Find cinemas' }).click();
  await expect(page.getByText('Demo Cinema')).toBeVisible();
  await expect(page.getByText(/English · 3D/)).toBeVisible();
  await page.locator('.flow-dates button').nth(1).click();
  await page.getByRole('button', { name: '18:00' }).first().click();
  await expect(page.locator('.hall3d canvas')).toBeVisible();
});

test('an expired session asks for login and resumes the selected screening', async ({ page }) => {
  await openHall(page);
  let requests = 0;
  await page.route('**/api/cinemas/demo-screening', route => { requests++; return requests === 1 ? route.fulfill({ status: 401, json: { error: { message: 'Invalid or expired token' } } }) : route.fulfill({ json: { eventId: 'fixture' } }); });
  await page.route('**/api/auth/login', route => route.fulfill({ json: { token: 'fresh-token', user: { name: 'Guest' } } }));
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('State').fill('Maharashtra');
  await page.getByLabel('City', { exact: true }).fill('Mumbai');
  await page.getByRole('button', { name: 'Find cinemas' }).click();
  await page.locator('.flow-dates button').nth(1).click();
  await page.getByRole('button', { name: '18:00' }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Log in or create an account' })).toBeVisible();
  await page.getByLabel('Email').fill('guest@example.com');
  await page.getByLabel('Password', { exact: true }).fill('long-enough-password');
  await page.locator('.account').getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.locator('.hall3d canvas')).toBeVisible();
  expect(requests).toBe(2);
});

test('a signed-out visitor can sign in after selecting a showtime', async ({ page }) => {
  await openHall(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.route('**/api/auth/login', route => route.fulfill({ json: { token: 'fresh-token', user: { name: 'Guest' } } }));
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('State').fill('Maharashtra');
  await page.getByLabel('City', { exact: true }).fill('Mumbai');
  await page.getByRole('button', { name: 'Find cinemas' }).click();
  await page.locator('.flow-dates button').nth(1).click();
  await page.getByRole('button', { name: '18:00' }).first().click();
  await expect(page.getByRole('status').filter({ hasText: 'Log in or create an account' })).toBeVisible();
  await page.getByLabel('Email').fill('guest@example.com');
  await page.getByLabel('Password', { exact: true }).fill('long-enough-password');
  await page.locator('.account').getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.locator('.hall3d canvas')).toBeVisible();
});
