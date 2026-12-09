import { test, expect } from '@playwright/test';
import { openHall } from './hall-fixture';

test('browser Back and Forward restore the booking steps and location choices', async ({ page }) => {
  await openHall(page);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Choose a cinema and time' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Demo Cinema', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('City', { exact: true })).toHaveValue('Mumbai');
  await expect(page.getByLabel('State', { exact: true })).toHaveValue('Maharashtra');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Choose your experience' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Book your seat' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'View details for Kursi Launch Night' })).toBeAttached();
  for (let i = 0; i < 5; i++) await page.goForward();
  await expect(page.locator('.hall3d canvas')).toBeVisible();
});
