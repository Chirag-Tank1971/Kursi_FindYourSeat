'use client';

import { useEffect, useMemo, useState } from 'react';
import type { PartyMember } from '../party/types';
import { categoryLabel } from './seat-category';
import { seatScore, type HallLayout } from './seat-layout';
import type { HallSeat } from './Hall3D';

const COLOR = { available: '#a3232d', best: '#f2b64a', mine: '#d6ed76', taken: '#3d3a3b' };
// The hall is deeper than it is wide; squashing depth keeps the panel short.
const DEPTH = 0.72;
const SEAT_W = 0.46;
const SEAT_H = 0.62;

/**
 * The floating seat plan over the 3D hall: the same seats, flat, from above,
 * screen at the top (the way the 3D overview faces).
 *
 * - Click a seat to pick it or let it go, without leaving the 3D view.
 * - Hovering a seat tells the hall (its hint bar shows the details).
 * - "See the view" sits you in the last seat you touched.
 * - The seat you are viewing from is ringed, so the plan doubles as a
 *   "you are here" map while you look around in 3D.
 *
 * Pointer only: keyboard and screen-reader users have the Seat list (a full
 * ARIA grid), so the plan is hidden from assistive tech rather than adding
 * 500 more tab stops.
 */
export function SeatPlan({ seats, layout, best, selected, own, party, focusedId, hoverId, maxSeats, formatPrice, onHover, onPick, onView, compact }: {
  seats: HallSeat[];
  layout: HallLayout;
  best: Set<string>;
  selected: Set<string>;
  own: Set<string>;
  party: PartyMember[];
  focusedId: string | null;
  hoverId: string | null;
  maxSeats: number;
  formatPrice: (paise: number) => string;
  onHover: (id: string | null) => void;
  onPick: (seat: HallSeat) => void;
  onView: (seat: HallSeat) => void;
  compact: boolean;
}) {
  const [open, setOpen] = useState(!compact);
  useEffect(() => setOpen(!compact), [compact]);
  const [touched, setTouched] = useState<string | null>(null);

  // Plan coordinates, in metres; recomputed only when the hall itself changes.
  const plan = useMemo(() => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const spots = new Map<string, { x: number; y: number }>();
    for (const place of layout.seats.values()) {
      const [x, , z] = place.position;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const top = 1.6; // room for the screen line
    for (const place of layout.seats.values()) spots.set(place.id, { x: place.position[0] - minX + 0.4, y: (place.position[2] - minZ) * DEPTH + top });
    return { spots, width: maxX - minX + 0.8, height: (maxZ - minZ) * DEPTH + top + 0.6 };
  }, [layout]);

  const friendOf = useMemo(() => {
    const map = new Map<string, PartyMember>();
    for (const member of party) for (const id of member.picks) map.set(id, member);
    return map;
  }, [party]);
  const byId = useMemo(() => new Map(seats.map(seat => [seat.id, seat])), [seats]);

  const fill = (seat: HallSeat) => {
    if (selected.has(seat.id) || own.has(seat.id)) return COLOR.mine;
    const friend = friendOf.get(seat.id);
    if (friend) return friend.color;
    if (seat.state !== 'available') return COLOR.taken;
    return best.has(seat.id) ? COLOR.best : COLOR.available;
  };

  const seatAt = (event: { target: EventTarget }) => {
    const id = (event.target as Element).getAttribute?.('data-id');
    return id ? byId.get(id) ?? null : null;
  };

  const active = byId.get(hoverId ?? '') ?? byId.get(touched ?? '') ?? byId.get(focusedId ?? '') ?? null;
  const activeScore = active && layout.seats.get(active.id) ? seatScore(layout, layout.seats.get(active.id)!) : null;
  const picked = selected.size;

  if (!open) {
    return (
      <button type="button" className="seat-plan-chip" onClick={() => setOpen(true)} aria-expanded="false" aria-label="Show the seat plan">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12M3 7h2m2 0h2m2 0h2M3 10h2m2 0h2m2 0h2M3 13h2m2 0h2m2 0h2" /></svg>
        Seat plan{picked ? <b>{picked}</b> : null}
      </button>
    );
  }

  return (
    <section className="seat-plan" aria-label="Seat plan" onPointerLeave={() => onHover(null)}>
      <header className="seat-plan-head">
        <strong>Seat plan</strong>
        <span className="seat-plan-count">{picked} of {maxSeats} picked</span>
        <button type="button" className="seat-plan-close" onClick={() => setOpen(false)} aria-expanded="true" aria-label="Hide the seat plan">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
        </button>
      </header>
      <svg
        className="seat-plan-map"
        viewBox={`0 0 ${plan.width} ${plan.height}`}
        aria-hidden="true"
        onPointerMove={event => { const seat = seatAt(event); onHover(seat?.id ?? null); }}
        onClick={event => {
          const seat = seatAt(event);
          if (!seat) return;
          setTouched(seat.id);
          if (seat.state === 'available' || selected.has(seat.id)) onPick(seat);
        }}
      >
        <path className="seat-plan-screen" d={`M ${plan.width * 0.18} 0.7 Q ${plan.width / 2} 0.25 ${plan.width * 0.82} 0.7`} />
        {seats.map(seat => {
          const spot = plan.spots.get(seat.id);
          if (!spot) return null;
          const mine = selected.has(seat.id);
          const free = seat.state === 'available' && !friendOf.has(seat.id);
          return (
            <rect
              key={seat.id}
              data-id={seat.id}
              className={['seat-plan-seat', mine && 'is-mine', free && 'is-free', seat.id === hoverId && 'is-hover', seat.id === focusedId && 'is-here'].filter(Boolean).join(' ')}
              x={spot.x - SEAT_W / 2}
              y={spot.y - SEAT_H / 2}
              width={SEAT_W}
              height={SEAT_H}
              rx={0.1}
              fill={fill(seat)}
            />
          );
        })}
      </svg>
      <footer className="seat-plan-foot">
        {active ? (
          <>
            <span className="seat-plan-seatname">
              <b>{active.row}{active.number}</b> {categoryLabel(active.category)}, {formatPrice(active.pricePaise)}
              {activeScore && <small>{activeScore.label}</small>}
            </span>
            {active.id !== focusedId && <button type="button" className="seat-plan-view" onClick={() => onView(active)}>See the view</button>}
          </>
        ) : (
          <span className="seat-plan-tip">Click a seat to pick it. The screen is at the top.</span>
        )}
      </footer>
    </section>
  );
}
