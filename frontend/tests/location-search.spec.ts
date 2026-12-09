import { expect, test } from '@playwright/test';
import { openHall } from './hall-fixture';

test('suggests cities for a state and finds nearby cinemas with permission', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 19.07, longitude: 72.87 });
  await page.route('**/api/cinemas/nearby', route => route.fulfill({ json: { cinemas: [{ id: 'nearby-id', name: 'Nearby Cinema', address: 'Mumbai' }] } }));
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('State').fill('maharashtra');
  await page.getByLabel('City', { exact: true }).focus();
  await expect(page.getByRole('option', { name: 'Mumbai' })).toBeVisible();
  await page.getByLabel('City', { exact: true }).press('Escape');
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.getByText('Nearby Cinema')).toBeVisible();
});

test('keeps manual city search available when location is denied', async ({ page, context }) => {
  await context.grantPermissions([]);
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Location permission' })).toContainText('Enter your state and city');
  await expect(page.getByLabel('City', { exact: true })).toBeEnabled();
});

test('keyboard users can filter and select a state and city', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHall(page);
  await page.getByRole('button', { name: 'Back to shows' }).click();
  await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
  await page.getByRole('button', { name: 'Book your seat' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  const state = page.getByRole('combobox', { name: 'State' });
  await state.fill('Mahar');
  await expect(page.getByRole('option', { name: 'Maharashtra' })).toBeVisible();
  await state.press('ArrowDown');
  await state.press('Enter');
  await expect(state).toHaveValue('Maharashtra');
  const city = page.getByRole('combobox', { name: 'City' });
  await city.fill('Mum');
  await city.press('ArrowDown');
  await city.press('Enter');
  await expect(city).toHaveValue('Mumbai');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
