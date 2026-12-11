'use client';

import { Children, useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A row of films on a lit stage: the film in the middle faces you under the
 * projector, the rest turn towards it and fall into the dark.
 *
 * The turning is CSS only (styles.css: Cover Flow): every cover is the subject
 * of its own inline view timeline, so its angle follows its place in the row.
 * This component adds what CSS can't: arrows, a count, mouse dragging, and
 * "click a film at the side to bring it to the middle; click the middle one
 * to open it".
 */
export function CoverFlow({ label, children }: { label: string; children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; left: number; start: number; moved: boolean } | null>(null);
  const swallowClick = useRef(false);
  const [index, setIndex] = useState(0);
  const count = Children.count(children);
  const stage = useRef<HTMLDivElement>(null);

  // A new film in the middle nudges the lamp: it swings towards the side the
  // film came from and settles (styles.css: lamp-swing). Alternating a/b
  // restarts the animation on every change.
  const previous = useRef(index);
  useEffect(() => {
    const element = stage.current;
    if (!element || previous.current === index) return;
    element.style.setProperty('--swing', index > previous.current ? '1' : '-1');
    element.dataset.swing = element.dataset.swing === 'a' ? 'b' : 'a';
    previous.current = index;
  }, [index]);

  // Lights up once, when the row is first well into view.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    if (!window.IntersectionObserver) { element.dataset.lit = ''; return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { element.dataset.lit = ''; observer.disconnect(); }
    }, { threshold: 0.4 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const covers = () => Array.from(track.current?.children ?? []) as HTMLElement[];
  /** The scroll position that puts this cover in the middle. */
  const middleOf = (cover: HTMLElement) => cover.offsetLeft + cover.offsetWidth / 2 - (track.current?.clientWidth ?? 0) / 2;
  const nearest = () => {
    const left = track.current?.scrollLeft ?? 0;
    let best = 0;
    covers().forEach((cover, at) => { if (Math.abs(middleOf(cover) - left) < Math.abs(middleOf(covers()[best]) - left)) best = at; });
    return best;
  };
  const go = (to: number) => {
    const all = covers();
    const cover = all[Math.max(0, Math.min(all.length - 1, to))];
    if (!cover || !track.current) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.current.scrollTo({ left: middleOf(cover), behavior: reduced ? 'instant' : 'smooth' });
  };

  // Keep the count in step with the row, once per frame at most.
  useEffect(() => {
    const element = track.current;
    if (!element) return;
    let frame = 0;
    const update = () => { frame = 0; setIndex(nearest()); };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    element.addEventListener('scroll', onScroll, { passive: true });
    onScroll(); // coming back from a film, the row may already be moved along
    return () => { element.removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); };
    // nearest() only reads the DOM.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="coverflow" role="region" aria-roledescription="carousel" aria-label={label}>
      <div className="coverflow-stage" ref={stage}>
        {/* The spotlight over the middle film: it switches on the first time
            the row comes into view (styles.css: the projector). */}
        <div className="coverflow-lamp" aria-hidden="true"><i /></div>
        <div className="coverflow-dust" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div>
        <div
          className="coverflow-track"
          ref={track}
          onDragStart={event => event.preventDefault()}
          // Mouse: drag the row like film through a gate. Touch and trackpads
          // already scroll it natively.
          onPointerDown={event => {
            if (event.pointerType !== 'mouse' || event.button !== 0 || !track.current) return;
            drag.current = { x: event.clientX, left: track.current.scrollLeft, start: nearest(), moved: false };
          }}
          onPointerMove={event => {
            const state = drag.current;
            const element = track.current;
            if (!state || !element) return;
            const dx = event.clientX - state.x;
            if (!state.moved && Math.abs(dx) > 6) {
              state.moved = true;
              element.setPointerCapture(event.pointerId);
              element.dataset.dragging = '';
            }
            if (state.moved) element.scrollLeft = state.left - dx;
          }}
          onPointerUp={event => {
            const state = drag.current;
            drag.current = null;
            if (!state?.moved || !track.current) return;
            delete track.current.dataset.dragging;
            swallowClick.current = true;
            // A short flick still moves one film along.
            const dx = event.clientX - state.x;
            const to = nearest();
            go(to === state.start && Math.abs(dx) > 40 ? to - Math.sign(dx) : to);
          }}
          onPointerCancel={() => { drag.current = null; if (track.current) delete track.current.dataset.dragging; }}
          onClickCapture={event => {
            if (swallowClick.current) { swallowClick.current = false; event.preventDefault(); event.stopPropagation(); return; }
            const cover = (event.target as HTMLElement).closest<HTMLElement>('.cover');
            if (!cover || !track.current) return;
            // A film off to the side comes to the middle first.
            if (Math.abs(middleOf(cover) - track.current.scrollLeft) > cover.offsetWidth / 3) {
              event.preventDefault();
              event.stopPropagation();
              go(covers().indexOf(cover));
            }
          }}
          onFocusCapture={event => {
            // Tabbing along the row brings each film to the middle.
            const target = event.target as HTMLElement;
            if (!target.matches(':focus-visible')) return;
            const cover = target.closest<HTMLElement>('.cover');
            if (cover) go(covers().indexOf(cover));
          }}
        >
          {Children.map(children, child => <div className="cover">{child}</div>)}
        </div>
      </div>
      {count > 1 && (
        <div className="coverflow-controls">
          <button type="button" aria-label="Previous film" disabled={index === 0} onClick={() => go(index - 1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>
          </button>
          <span className="coverflow-count"><b>{index + 1}</b> of {count}</span>
          <button type="button" aria-label="Next film" disabled={index === count - 1} onClick={() => go(index + 1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
          </button>
        </div>
      )}
    </div>
  );
}

/** Put a cover in the middle of its row at once (used when coming back from a film). */
export function centreCover(card: Element) {
  const cover = card.closest<HTMLElement>('.cover');
  const row = cover?.parentElement;
  if (cover && row?.classList.contains('coverflow-track')) {
    row.scrollLeft = cover.offsetLeft + cover.offsetWidth / 2 - row.clientWidth / 2;
  }
}
