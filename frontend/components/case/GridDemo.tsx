'use client';

import { useEffect, useMemo, useState } from 'react';
import { SeatGrid, type GridSeatData } from '../seats/SeatGrid';
import type { PartyMember } from '../party/types';

const ROWS: { row: string; category: GridSeatData['category']; price: number }[] = [
  { row: 'A', category: 'classic', price: 22000 },
  { row: 'B', category: 'classic', price: 22000 },
  { row: 'C', category: 'prime', price: 32000 },
  { row: 'D', category: 'recliner', price: 52000 },
];
const TAKEN = new Set(['A-A-4', 'A-A-5', 'A-B-9', 'A-C-1', 'A-C-2', 'A-D-6']);
const FRIEND_PICKS = ['A-C-5', 'A-C-6'];
// Where the pretend friend's eyes wander while you try the keyboard.
const WANDER = ['A-C-7', 'A-B-6', 'A-D-4', 'A-C-8', 'A-B-3'];

const seats: GridSeatData[] = ROWS.flatMap(({ row, category, price }) =>
  Array.from({ length: 10 }, (_, i) => {
    const id = `A-${row}-${i + 1}`;
    return { id, section: 'A', row, number: i + 1, pricePaise: price, category, state: TAKEN.has(id) ? 'sold' : 'available' } as const;
  }),
);

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

/** The real seat grid from the booking page, on made-up seats, with a made-up friend. */
export function GridDemo() {
  const [selected, setSelected] = useState<string[]>([]);
  const [look, setLook] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = window.setInterval(() => setLook(n => (n + 1) % WANDER.length), 2600);
    return () => window.clearInterval(timer);
  }, []);

  const party = useMemo<PartyMember[]>(
    () => [{ id: 'demo-friend', name: 'Priya Shah', color: '#5fb3d9', picks: FRIEND_PICKS, looking: WANDER[look] }],
    [look],
  );

  return (
    <div className="case-demo">
      <div className="stage" aria-hidden="true">Screen</div>
      <SeatGrid
        seats={seats}
        selectedIds={selected}
        ownIds={[]}
        canSelect
        maxSeats={4}
        formatPrice={rupees}
        party={party}
        onToggle={seat => {
          if (FRIEND_PICKS.includes(seat.id)) return;
          setSelected(now => (now.includes(seat.id) ? now.filter(id => id !== seat.id) : now.length < 4 ? [...now, seat.id] : now));
        }}
      />
    </div>
  );
}
