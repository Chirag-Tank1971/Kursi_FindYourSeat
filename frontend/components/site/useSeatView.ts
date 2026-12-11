'use client';

import { type RefObject, useEffect, useRef } from 'react';

/** Where the seats are in the hero photo, as fractions of the photo frame's height. */
const SEATS_TOP = 0.62; // the front row, just below the stage
const SEATS_BOTTOM = 1;
const ROWS = 'ABCDEFGHJKLMN'; // cinemas skip I
const SEATS_PER_ROW = 24;

/**
 * "The view from your seat" on the hero.
 *
 * Point at a seat in the photo and the screen turns to how it looks from
 * there: from the sides it is seen at an angle, from the front rows you look
 * up at it, from the back it is flatter and smaller. A small tag names the
 * seat. Leaving the seats eases the screen back to straight on.
 *
 * Sets --ry, --rx and --s on .lobby-screen (see styles.css), eased every
 * frame, and moves the returned tag element. Mouse and pen only, and nothing
 * at all with reduced motion.
 */
export function useSeatView(lobby: RefObject<HTMLElement | null>, active: boolean) {
  const tag = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const room = lobby.current?.querySelector<HTMLElement>('.lobby-room');
    const frame = room?.querySelector<HTMLElement>('.lobby-frame');
    const screen = frame?.querySelector<HTMLElement>('.lobby-screen');
    if (!room || !frame || !screen) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (!window.matchMedia('(hover: hover)').matches) return;

    const target = { ry: 0, rx: 0, s: 1 };
    const now = { ry: 0, rx: 0, s: 1 };
    let frameId = 0;

    const tick = () => {
      frameId = 0;
      let moving = false;
      for (const key of ['ry', 'rx', 's'] as const) {
        const gap = target[key] - now[key];
        now[key] += gap * 0.1; // a head turning, not a snap
        if (Math.abs(gap) > 0.001) moving = true;
      }
      screen.style.setProperty('--ry', `${now.ry.toFixed(3)}deg`);
      screen.style.setProperty('--rx', `${now.rx.toFixed(3)}deg`);
      screen.style.setProperty('--s', now.s.toFixed(4));
      if (moving) frameId = requestAnimationFrame(tick);
    };
    const settle = () => { if (!frameId) frameId = requestAnimationFrame(tick); };

    const hideTag = () => { if (tag.current) tag.current.dataset.on = 'false'; };
    const reset = () => { target.ry = 0; target.rx = 0; target.s = 1; hideTag(); settle(); };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const box = frame.getBoundingClientRect();
      const fx = (event.clientX - box.left) / box.width;
      const fy = (event.clientY - box.top) / box.height;
      const roomBox = room.getBoundingClientRect();
      const overSeats = fy >= SEATS_TOP && fy <= SEATS_BOTTOM && fx >= 0 && fx <= 1 && event.clientY <= roomBox.bottom;
      // Links and buttons in the hero keep their own pointer.
      if (!overSeats || (event.target as HTMLElement).closest('a,button')) { reset(); return; }
      const across = Math.max(-1, Math.min(1, (fx - 0.5) * 2)); // -1 far left .. 1 far right
      const back = (fy - SEATS_TOP) / (SEATS_BOTTOM - SEATS_TOP); // 0 front row .. 1 back
      const near = 1 - back;
      // Sitting to the left, the screen's right side is further away, and the
      // closer you sit the stronger the angle. Front rows look up at it.
      target.ry = -across * (7 + 15 * near);
      target.rx = 3 + 9 * near * near;
      target.s = 1 + 0.05 * near - 0.03 * back;
      settle();
      const element = tag.current;
      if (element) {
        const row = ROWS[Math.min(ROWS.length - 1, Math.floor(back * ROWS.length))];
        const seat = 1 + Math.min(SEATS_PER_ROW - 1, Math.floor(fx * SEATS_PER_ROW));
        element.textContent = `Row ${row}, seat ${seat}`;
        element.style.transform = `translate(${event.clientX - roomBox.left}px, ${event.clientY - roomBox.top}px)`;
        element.dataset.on = 'true';
      }
    };

    room.addEventListener('pointermove', onMove);
    room.addEventListener('pointerleave', reset);
    return () => {
      room.removeEventListener('pointermove', onMove);
      room.removeEventListener('pointerleave', reset);
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [lobby, active]);
  return tag;
}
