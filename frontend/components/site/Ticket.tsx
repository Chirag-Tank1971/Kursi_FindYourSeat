'use client';

import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useCardTilt } from './useCardTilt';
import { play } from '../sound/sound';

export type TicketSeat = { id: string; section: string; row: string; number: number };
export type TicketData = {
  id: string;
  status: string;
  amountPaise: number;
  seats: TicketSeat[];
  eventName: string;
  venue: string;
  startsAt: string;
};

const STATUS: Record<string, { label: string; tone: 'ok' | 'wait' | 'off' }> = {
  CONFIRMED: { label: 'Confirmed', tone: 'ok' },
  HELD: { label: 'Held, waiting for payment', tone: 'wait' },
  PAYMENT_PENDING: { label: 'Payment in progress', tone: 'wait' },
  EXPIRED: { label: 'Hold ended', tone: 'off' },
  CANCELLED: { label: 'Released', tone: 'off' },
  REFUND_PENDING: { label: 'Refund on its way', tone: 'off' },
  REFUNDED: { label: 'Refunded', tone: 'off' },
};

export function ticketStatus(status: string) {
  return STATUS[status] ?? { label: status.charAt(0) + status.slice(1).toLowerCase().replaceAll('_', ' '), tone: 'off' as const };
}

const format = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', options).format(new Date(value));
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);

/** Seats grouped by section and row: "Section A, row F: 11, 12". */
function seatLines(seats: TicketSeat[]) {
  const groups = new Map<string, TicketSeat[]>();
  for (const seat of seats) {
    const key = `Section ${seat.section}, row ${seat.row}`;
    groups.set(key, [...(groups.get(key) ?? []), seat]);
  }
  return [...groups].map(([key, list]) => ({ key, seats: list.sort((a, b) => a.number - b.number) }));
}

/* Torn stubs are a keepsake, not booking data: remembered in this browser only. */
const TORN_KEY = 'kursi-torn-stubs';
function tornStubs(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(TORN_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}
function rememberTorn(id: string, torn: boolean) {
  const rest = tornStubs().filter((item) => item !== id);
  localStorage.setItem(TORN_KEY, JSON.stringify(torn ? [...rest, id] : rest));
}

/** Past this share of the stub's width (or height, when stacked) the paper gives. */
const TEAR_AT = 0.4;

/**
 * A cinema ticket: the show on the left, a perforated stub on the right with
 * the count, price and reference. Narrow containers stack the stub below.
 *
 * `printing` feeds it out of a printer slot (a booking confirmed just now).
 * `tearable` lets you pull the stub off along the perforation: let go early
 * and it springs back; pull far enough and it tears away, leaving a ragged
 * edge and an "Admitted" stamp. Confirmed tickets carry a foil seal and a
 * sheen that follow the pointer.
 */
export function Ticket({ ticket, action, printing = false, tearable = false, onSeat }: {
  ticket: TicketData;
  action?: ReactNode;
  printing?: boolean;
  tearable?: boolean;
  /** When given, each seat number becomes a button that shows that seat. */
  onSeat?: (seat: TicketSeat) => void;
}) {
  const status = ticketStatus(ticket.status);
  const root = useRef<HTMLElement>(null);
  const stub = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; y: number; axis: 'x' | 'y'; size: number; distance: number } | null>(null);
  const [torn, setTorn] = useState(false);
  const [justTorn, setJustTorn] = useState(false);
  const canTear = tearable && status.tone === 'ok';
  useCardTilt(root, status.tone === 'ok', '.ticket');
  useEffect(() => { setTorn(canTear && tornStubs().includes(ticket.id)); }, [canTear, ticket.id]);
  // A confirmed booking comes out of the printer, with the printer's rattle.
  useEffect(() => { if (printing) play('print'); }, [printing]);

  // Side by side the stub pulls to the right; stacked (narrow) it pulls down.
  const axisOf = (el: HTMLElement) => (el.offsetTop > 4 ? 'y' : 'x');
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const tearOff = (from = 0) => {
    const el = stub.current;
    play('tear');
    const done = () => { rememberTorn(ticket.id, true); setJustTorn(true); setTorn(true); };
    if (!el || reducedMotion()) { done(); return; }
    const axis = axisOf(el);
    el.dataset.falling = '';
    el.style.transition = 'transform 640ms cubic-bezier(.45,0,.8,.45), opacity 640ms ease-in';
    el.style.transform = axis === 'x' ? `translate(${from + 90}px, 240px) rotate(36deg)` : `translate(60px, ${from + 220}px) rotate(-18deg)`;
    el.style.opacity = '0';
    window.setTimeout(done, 600);
  };
  const putBack = () => { rememberTorn(ticket.id, false); setJustTorn(false); setTorn(false); };

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    const el = stub.current;
    if (!canTear || !el || event.button !== 0 || (event.target as Element).closest('button, a')) return;
    const axis = axisOf(el);
    const box = el.getBoundingClientRect();
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, axis, size: axis === 'x' ? box.width : box.height, distance: 0 };
    el.setPointerCapture(event.pointerId);
    el.style.transition = 'none';
    el.style.transformOrigin = axis === 'x' ? 'left bottom' : 'right top';
    el.dataset.dragging = '';
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const el = stub.current;
    if (!state || !el || state.pointer !== event.pointerId) return;
    // Paper resists a little before it moves; never pushes back into the ticket.
    const pulled = Math.max(0, (state.axis === 'x' ? event.clientX - state.x : event.clientY - state.y) * 0.85);
    state.distance = pulled;
    const share = Math.min(1, pulled / state.size);
    // The top corner lets go first, so the stub swings away from the tear.
    el.style.transform = state.axis === 'x'
      ? `translateX(${pulled}px) rotate(${share * 11}deg)`
      : `translateY(${pulled}px) rotate(${-share * 6}deg)`;
    el.style.setProperty('--pull', share.toFixed(3));
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    const state = drag.current;
    const el = stub.current;
    if (!state || !el || state.pointer !== event.pointerId) return;
    drag.current = null;
    delete el.dataset.dragging;
    if (state.distance > state.size * TEAR_AT) { tearOff(state.distance); return; }
    // Not far enough: the perforation holds and the stub springs back.
    el.style.transition = 'transform 520ms cubic-bezier(.34,1.56,.64,1)';
    el.style.transform = '';
    el.style.removeProperty('--pull');
  };

  return (
    <article ref={root} className={`ticket tone-${status.tone}${printing ? ' is-printing' : ''}${torn ? ' is-torn' : ''}${canTear ? ' is-tearable' : ''}`} aria-label={`${ticket.eventName}, ${status.label}`}>
      {printing && <div className="ticket-slot" aria-hidden="true" />}
      <div className="ticket-body">
        <span className="ticket-sheen" aria-hidden="true" />
        <div className="ticket-main">
          <p className="ticket-status"><i aria-hidden="true" />{status.label}</p>
          <h3>{ticket.eventName}</h3>
          <dl className="ticket-facts">
            <div><dt>Date</dt><dd>{format(ticket.startsAt, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</dd></div>
            <div><dt>Time</dt><dd>{format(ticket.startsAt, { hour: 'numeric', minute: '2-digit' })}</dd></div>
            <div><dt>Venue</dt><dd>{ticket.venue}</dd></div>
          </dl>
          <ul className="ticket-seats" aria-label="Seats">
            {seatLines(ticket.seats).map(({ key, seats }) => (
              <li key={key}>
                {key}:{' '}
                {seats.map((seat, i) => (
                  <span key={seat.id}>
                    {i > 0 && ', '}
                    {onSeat ? (
                      <button type="button" className="ticket-seat" onClick={() => onSeat(seat)} aria-label={`Show section ${seat.section}, row ${seat.row}, seat ${seat.number} in the hall`}>
                        {seat.number}
                      </button>
                    ) : seat.number}
                  </span>
                ))}
              </li>
            ))}
          </ul>
          {torn && (
            <>
              <div className={`ticket-stamp${justTorn ? ' is-new' : ''}`} aria-hidden="true">
                <b>Admitted</b>
                <span>{ticket.seats.length} {ticket.seats.length === 1 ? 'guest' : 'guests'}</span>
              </div>
              <div className="ticket-torn-actions">
                {action}
                <button type="button" className="link-button" onClick={putBack}>Put the stub back</button>
              </div>
            </>
          )}
        </div>
        {!torn && (
          <div ref={stub} className="ticket-stub" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            {status.tone === 'ok' && <span className="ticket-foil" aria-hidden="true" />}
            <span className="ticket-admit">Admit {ticket.seats.length}</span>
            <strong className="ticket-price">{money(ticket.amountPaise)}</strong>
            <span className="ticket-ref">Ref {ticket.id.slice(0, 8).toUpperCase()}</span>
            <span className="ticket-code" aria-hidden="true" />
            {action}
            {canTear && (
              <>
                <span className="ticket-tear-hint" aria-hidden="true">Drag to tear off</span>
                <button type="button" className="ticket-tear-key" onClick={() => tearOff()}>Tear off the stub</button>
              </>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
