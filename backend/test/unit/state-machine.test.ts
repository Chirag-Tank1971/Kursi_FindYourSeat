import {
  ALLOWED_TRANSITIONS,
  BOOKING_STATUSES,
  type BookingStatus,
  canTransition,
  IllegalTransitionError,
  transition,
} from '../../src/modules/bookings/state-machine';
import type { Tx } from '../../src/infra/transaction';

describe('booking state machine rules', () => {
  const legal: [BookingStatus, BookingStatus][] = [
    ['HELD', 'PAYMENT_PENDING'],
    ['HELD', 'EXPIRED'],
    ['HELD', 'CANCELLED'],
    ['PAYMENT_PENDING', 'CONFIRMED'],
    ['PAYMENT_PENDING', 'EXPIRED'],
    ['EXPIRED', 'CONFIRMED'], // late payment, seats still free
    ['EXPIRED', 'REFUND_PENDING'], // late payment, seats taken
    ['REFUND_PENDING', 'REFUNDED'],
  ];

  it.each(legal)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it('allows nothing else (every other pair is rejected)', () => {
    const allowed = new Set(legal.map(([f, t]) => `${f}->${t}`));
    for (const from of BOOKING_STATUSES) {
      for (const to of BOOKING_STATUSES) {
        expect(canTransition(from, to)).toBe(allowed.has(`${from}->${to}`));
      }
    }
  });

  it.each(['CONFIRMED', 'CANCELLED', 'REFUNDED'] as const)('%s is final', (status) => {
    expect(ALLOWED_TRANSITIONS[status]).toEqual([]);
  });

  it('a payment failure is not a transition: PAYMENT_PENDING cannot go back to HELD', () => {
    expect(canTransition('PAYMENT_PENDING', 'HELD')).toBe(false);
  });

  it('throws before touching the database when asked for an illegal transition', async () => {
    const tx = { query: jest.fn() } as unknown as Tx;
    await expect(transition(tx, ['id'], ['CONFIRMED'], 'HELD')).rejects.toThrow(
      IllegalTransitionError,
    );
    expect(tx.query).not.toHaveBeenCalled();
  });

  it('rejects mixing seat-holding and released source statuses in one call', async () => {
    const tx = { query: jest.fn() } as unknown as Tx;
    await expect(
      transition(tx, ['id'], ['PAYMENT_PENDING', 'EXPIRED'], 'CONFIRMED'),
    ).rejects.toThrow(/must not mix/);
    expect(tx.query).not.toHaveBeenCalled();
  });
});
