import { expect, type Page } from '@playwright/test';
import type { HallSeat } from '../components/hall/Hall3D';

export const hallSeats: HallSeat[] = ['A', 'B', 'C', 'D', 'E'].flatMap(section => Array.from('ABCDEFGHIJ').flatMap((row, r) =>
  Array.from({ length: 10 }, (_, i) => ({ id: [section, row, i].join('-'), section, row, number: i + 1, pricePaise: 30000,
    category: section >= 'D' ? 'classic' : r >= 8 ? 'recliner' : r >= 4 ? 'premium' : 'prime',
    state: ((r * 11 + i * 7 + section.charCodeAt(0)) % 13 === 0) ? 'held' : 'available' }))));

/**
 * Opens the demo event's 3D hall with mocked API data. With `confirmed`, the
 * visitor already has a confirmed booking for those seat ids (restored from
 * the session on load, the way a page refresh after paying works).
 */
export async function openHall(page: Page, live?: { heldId?: string }, confirmed?: string[]) {
  const event = { id: 'fixture', name: 'Kursi Launch Night', venue: 'Kursi Arena, Mumbai', startsAt: '2027-02-20T14:00:00Z',
    status: 'on_sale', highDemand: false, maxSeatsPerBooking: 6 };
  const seats = hallSeats;
  await page.addInitScript((booked) => {
    sessionStorage.setItem('kursi-session', JSON.stringify({ token: 'fixture', name: 'Guest' }));
    if (booked) sessionStorage.setItem('kursi-booking', JSON.stringify({ id: 'fixture-booking', eventId: 'fixture' }));
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 4 });
  }, confirmed ?? null);
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.route('**/api/events', route => route.fulfill({ json: { events: [event] } }));
  await page.route('**/api/cinemas?*', route => route.fulfill({ json: { cinemas: [{ id: 'place_a', name: 'Demo Cinema', address: 'Mumbai, India' }] } }));
  await page.route('**/api/cinemas/demo-screening', route => route.fulfill({ json: { eventId: 'fixture' } }));
  await page.route('**/api/events/fixture', route => route.fulfill({ json: event }));
  await page.route('**/api/events/fixture/seats', route => route.fulfill({ json: {
    seats: seats.map(s => s.id === live?.heldId || confirmed?.includes(s.id) ? { ...s, state: confirmed?.includes(s.id) ? 'sold' : 'held' } : s),
  } }));
  await page.route('**/seats/stream', route => route.fulfill({ contentType: 'text/event-stream',
    body: live ? 'retry: 500\n' + (live.heldId ? 'event: invalidate\ndata: {}\n\n' : '\n') : 'retry: 60000\n\n' }));
  if (confirmed) {
    const booked = seats.filter(s => confirmed.includes(s.id));
    await page.route('**/api/bookings/fixture-booking', route => route.fulfill({ json: {
      id: 'fixture-booking', eventId: 'fixture', status: 'CONFIRMED', expiresAt: '2027-02-20T14:00:00Z',
      amountPaise: booked.reduce((sum, s) => sum + s.pricePaise, 0), seats: booked,
    } }));
  }
  await page.goto('/');
  // A restored booking opens its event by itself.
  if (!confirmed) {
    await page.getByRole('button', { name: 'View details for Kursi Launch Night' }).click();
    await page.getByRole('button', { name: 'Book your seat' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('State').fill('Maharashtra');
    await page.getByLabel('City', { exact: true }).fill('Mumbai');
    await page.getByRole('button', { name: 'Find cinemas' }).click();
    await page.locator('.flow-dates button').nth(1).click();
    await page.getByRole('button', { name: '18:00' }).first().click();
  }
  const hall = page.locator('.hall3d');
  // Scroll until the hall is really on screen: right after the showtime the
  // hall is still a short loading box, then it grows and the new page's own
  // scroll-to-top lands; a single scrollIntoView could lose that race.
  await expect(async () => {
    await hall.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect(hall.locator('canvas')).toBeInViewport({ ratio: 0.6, timeout: 1500 });
  }).toPass({ timeout: 30_000 });
  return hall;
}

