'use client';

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { categoryLabel } from '../hall/seat-category';
import { computeHallLayout, seatScore } from '../hall/seat-layout';
import { initials, type PartyMember } from '../party/types';
import { buildGrid, GRID_KEYS, moveInGrid, type GridKey } from './seat-grid-nav';

export interface GridSeatData {
  id: string;
  section: string;
  row: string;
  number: number;
  pricePaise: number;
  category: 'classic' | 'prime' | 'premium' | 'recliner' | 'wheelchair' | 'companion';
  state: 'available' | 'held' | 'sold';
}

/**
 * The seat map without 3D: a WAI-ARIA grid.
 *
 * - One Tab stop for the whole map (roving tabindex); arrow keys, Home/End and
 *   Page Up/Down move (seat-grid-nav.ts), Space or Enter chooses.
 * - Each seat is announced with its row, category, price, state and the same
 *   view rating the 3D hall shows, so a screen-reader user gets what a
 *   sighted user reads off the hall.
 * - A polite live region reports what changed: your picks, and seats other
 *   people just took (the server pushes those; see page.tsx's seat stream).
 * - Party members' picks and where they are looking show on the seats.
 */
export function SeatGrid({ seats, selectedIds, ownIds, canSelect, maxSeats, onToggle, formatPrice, party = [], onLook }: {
  seats: GridSeatData[];
  selectedIds: string[];
  ownIds: string[];
  canSelect: boolean;
  maxSeats: number;
  onToggle: (seat: GridSeatData) => void;
  formatPrice: (paise: number) => string;
  party?: PartyMember[];
  onLook?: (seatId: string | null) => void;
}) {
  const grid = useMemo(() => buildGrid(seats), [seats]);
  // View ratings depend only on where seats are, not on who has them.
  const layoutKey = seats.map(seat => seat.id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => computeHallLayout(seats), [layoutKey]);
  const viewLabel = (id: string) => {
    const place = layout.seats.get(id);
    return place ? seatScore(layout, place).label : '';
  };

  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const own = useMemo(() => new Set(ownIds), [ownIds]);
  const partyPick = useMemo(() => {
    const map = new Map<string, PartyMember>();
    for (const member of party) for (const id of member.picks) map.set(id, member);
    return map;
  }, [party]);
  const partyLooking = useMemo(() => {
    const map = new Map<string, PartyMember[]>();
    for (const member of party) if (member.looking) map.set(member.looking, [...(map.get(member.looking) ?? []), member]);
    return map;
  }, [party]);

  // The one seat that takes Tab focus: the first free seat until you move.
  const [active, setActive] = useState<string | null>(null);
  const activeId = active && seats.some(seat => seat.id === active) ? active : (seats.find(seat => seat.state === 'available') ?? seats[0])?.id ?? null;
  const gridRef = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState('');

  // Seats that someone else has just taken: flash them, and say so.
  const previous = useRef<Map<string, string> | null>(null);
  const [justTaken, setJustTaken] = useState<Set<string>>(new Set());
  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(seats.map(seat => [seat.id, seat.state]));
    if (!before) return;
    const taken = seats.filter(seat => seat.state !== 'available' && before.get(seat.id) === 'available' && !own.has(seat.id));
    if (!taken.length) return;
    setJustTaken(new Set(taken.map(seat => seat.id)));
    setAnnouncement(taken.length === 1
      ? `Seat ${taken[0]!.row}${taken[0]!.number} in section ${taken[0]!.section} was just taken.`
      : `${taken.length} seats were just taken.`);
    const timer = window.setTimeout(() => setJustTaken(new Set()), 1600);
    return () => window.clearTimeout(timer);
  }, [seats, own]);

  const describe = (seat: GridSeatData) => {
    const state = own.has(seat.id) ? 'in your booking'
      : selected.has(seat.id) ? 'chosen'
      : partyPick.has(seat.id) ? `chosen by ${partyPick.get(seat.id)!.name}`
      : seat.state === 'available' ? 'available' : 'taken';
    const view = viewLabel(seat.id);
    return `Row ${seat.row}, seat ${seat.number}, ${categoryLabel(seat.category)}, ${formatPrice(seat.pricePaise)}, ${state}${view ? `, ${view.toLowerCase()}` : ''}`;
  };

  const choose = (seat: GridSeatData) => {
    const label = `${seat.row}${seat.number}`;
    if (own.has(seat.id)) return setAnnouncement(`${label} is already in your booking.`);
    if (!canSelect) return setAnnouncement('You already have seats on hold. Release them to pick different ones.');
    if (seat.state !== 'available') return setAnnouncement(`${label} is taken.`);
    const friend = partyPick.get(seat.id);
    if (friend) return setAnnouncement(`${friend.name} has chosen ${label}.`);
    const picking = !selected.has(seat.id);
    if (picking && selected.size >= maxSeats) return setAnnouncement(`You can pick up to ${maxSeats} seats per booking.`);
    onToggle(seat);
    setAnnouncement(picking ? `${label} chosen, ${selected.size + 1} of ${maxSeats}.` : `${label} removed.`);
  };

  const focusSeat = (id: string) => {
    setActive(id);
    gridRef.current?.querySelector<HTMLElement>(`[data-seat="${CSS.escape(id)}"]`)?.focus();
    onLook?.(id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!activeId) return;
    if (event.key === ' ' || event.key === 'Enter') {
      const seat = seats.find(item => item.id === activeId);
      if (seat) { event.preventDefault(); choose(seat); }
      return;
    }
    if (!GRID_KEYS.includes(event.key)) return;
    event.preventDefault();
    const next = moveInGrid(grid, activeId, event.key as GridKey, event.ctrlKey || event.metaKey);
    if (next) focusSeat(next);
  };

  if (!seats.length) return <div className="seat-map"><div className="empty">Loading seats…</div></div>;

  return (
    <div className="seat-grid">
      <p id="seat-grid-help" className="seat-grid-help">
        Use the arrow keys to move between seats, Page Up and Page Down to change section, and Space or Enter to choose.
      </p>
      <div
        ref={gridRef}
        className="seat-map"
        role="grid"
        aria-label="Seats. The screen is at the top."
        aria-describedby="seat-grid-help"
        aria-multiselectable="true"
        onKeyDown={onKeyDown}
        onPointerLeave={() => onLook?.(null)}
      >
        {grid.map(({ section, rows }) => (
          <div className="seat-section" role="rowgroup" key={section} aria-label={`Section ${section}`}>
            <div className="seat-section-head" aria-hidden="true">
              <strong>Section {section}</strong>
              <span>{formatPrice(rows[0]?.seats[0]?.pricePaise ?? 0)} per seat</span>
            </div>
            {rows.map(({ row, seats: rowSeats }) => (
              <div className="seat-row" role="row" key={row}>
                <span className="row-label" role="rowheader" aria-label={`Section ${section}, row ${row}`}>{row}</span>
                <span className="row-category" aria-hidden="true">{categoryLabel(rowSeats[0]?.category ?? 'classic')}</span>
                <div className="seat-list" role="presentation">
                  {rowSeats.map(seat => {
                    const friend = partyPick.get(seat.id);
                    const lookers = partyLooking.get(seat.id);
                    const mine = selected.has(seat.id) || own.has(seat.id);
                    const taken = seat.state !== 'available' && !own.has(seat.id);
                    return (
                      <div
                        key={seat.id}
                        data-seat={seat.id}
                        role="gridcell"
                        tabIndex={seat.id === activeId ? 0 : -1}
                        aria-selected={mine}
                        aria-disabled={taken || (!!friend && !mine) || undefined}
                        aria-label={describe(seat)}
                        title={`${seat.row}${seat.number} · ${viewLabel(seat.id)}`}
                        className={[
                          'seat',
                          taken && 'unavailable',
                          mine && 'selected',
                          friend && !mine && 'party-pick',
                          lookers && 'party-looking',
                          justTaken.has(seat.id) && 'just-taken',
                        ].filter(Boolean).join(' ')}
                        style={friend || lookers ? { '--party': (friend ?? lookers![0]!).color } as CSSProperties : undefined}
                        onClick={() => { setActive(seat.id); choose(seat); }}
                        onFocus={() => { setActive(seat.id); onLook?.(seat.id); }}
                        onPointerEnter={() => onLook?.(seat.id)}
                      >
                        {seat.number}
                        {friend && !mine && <span className="seat-party-badge" aria-hidden="true" data-initials={initials(friend.name)} />}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="seat-grid-live" role="status" aria-live="polite">{announcement}</p>
    </div>
  );
}
