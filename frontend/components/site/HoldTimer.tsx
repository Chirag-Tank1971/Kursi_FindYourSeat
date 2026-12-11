'use client';

import { useRef } from 'react';

const RADIUS = 20;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const LAST_MINUTE = 60;

/**
 * How long your seats stay held, as a ring that drains with the clock and
 * turns red for the last minute. The full ring is the hold as it stood when
 * this expiry began (a new expiry, e.g. starting payment, refills it).
 */
export function HoldTimer({ remaining, expiresAt }: { remaining: number; expiresAt: string }) {
  const span = useRef({ expiresAt, total: Math.max(remaining, 1) });
  if (span.current.expiresAt !== expiresAt) span.current = { expiresAt, total: Math.max(remaining, 1) };
  if (remaining > span.current.total) span.current.total = remaining;
  const share = Math.min(1, Math.max(0, remaining / span.current.total));
  const urgent = remaining <= LAST_MINUTE;
  const minutes = Math.floor(remaining / 60);
  const seconds = String(remaining % 60).padStart(2, '0');

  return (
    <div className={`timer${urgent ? ' is-urgent' : ''}`} role="timer" aria-live="off" aria-label={`Seats held for ${minutes} minutes ${seconds} seconds`}>
      <svg className="timer-ring" viewBox="0 0 48 48" aria-hidden="true">
        <circle className="timer-track" cx="24" cy="24" r={RADIUS} />
        <circle className="timer-fill" cx="24" cy="24" r={RADIUS} strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - share)} />
      </svg>
      <span className="timer-label">{urgent ? 'Last minute to pay' : 'Held for you for'}</span>
      <strong>{minutes}:{seconds}</strong>
    </div>
  );
}
