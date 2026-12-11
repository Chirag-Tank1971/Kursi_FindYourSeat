'use client';

import { type RefObject, useEffect } from 'react';

const MAX_TILT = 7; // degrees at the card's edge

/**
 * Tilt the movie card under the pointer towards it, and move a glare with it.
 * One listener on the container (event delegation) instead of one per card;
 * the card only receives CSS variables, so styles.css decides how they look.
 * Off for touch, no-hover devices and reduced motion.
 */
export function useCardTilt(container: RefObject<HTMLElement | null>, active: boolean, selector = '.show') {
  useEffect(() => {
    const root = container.current;
    if (!root || !active) return;
    const query = window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)');
    let card: HTMLElement | null = null;
    let frame = 0;
    let x = 0;
    let y = 0;

    const reset = (el: HTMLElement) => {
      delete el.dataset.tilt;
      el.style.removeProperty('--tilt-x');
      el.style.removeProperty('--tilt-y');
      el.style.removeProperty('--glare-x');
      el.style.removeProperty('--glare-y');
    };
    const paint = () => {
      frame = 0;
      if (!card) return;
      const box = card.getBoundingClientRect();
      const u = Math.min(1, Math.max(0, (x - box.left) / box.width));
      const v = Math.min(1, Math.max(0, (y - box.top) / box.height));
      card.dataset.tilt = '';
      card.style.setProperty('--tilt-x', `${((0.5 - v) * 2 * MAX_TILT).toFixed(2)}deg`);
      card.style.setProperty('--tilt-y', `${((u - 0.5) * 2 * MAX_TILT).toFixed(2)}deg`);
      card.style.setProperty('--glare-x', `${(u * 100).toFixed(1)}%`);
      card.style.setProperty('--glare-y', `${(v * 100).toFixed(1)}%`);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || !query.matches) return;
      const next = (event.target as Element | null)?.closest<HTMLElement>(selector) ?? null;
      if (next !== card) {
        if (card) reset(card);
        card = next;
      }
      x = event.clientX;
      y = event.clientY;
      if (card && !frame) frame = requestAnimationFrame(paint);
    };
    const leave = () => {
      if (card) reset(card);
      card = null;
    };

    root.addEventListener('pointermove', move);
    root.addEventListener('pointerleave', leave);
    return () => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(frame);
      if (card) reset(card);
    };
  }, [container, active, selector]);
}
