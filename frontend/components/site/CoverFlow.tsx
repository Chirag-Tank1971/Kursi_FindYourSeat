'use client';

import { Children, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { play } from '../sound/sound';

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
export function CoverFlow({ label, filter = '', children }: {
  label: string;
  /** What the row is filtered by: when it changes, the row starts again at its first film. */
  filter?: string;
  children: ReactNode;
}) {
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
  /** Sets the lamp swinging; `amount` is direction and size (1 = a film change). */
  const swing = (amount: number) => {
    const element = stage.current;
    if (!element) return;
    element.style.setProperty('--swing', String(amount));
    element.dataset.swing = element.dataset.swing === 'a' ? 'b' : 'a';
  };
  useEffect(() => {
    const element = stage.current;
    if (!element || previous.current === index) return;
    swing(index > previous.current ? 1 : -1);
    play('tick');
    play('swing');
    previous.current = index;
  }, [index]);

  // The lamp's pull cord. `lit` mirrors data-lit on the stage, which the CSS
  // lights from; `touched` means the visitor has used the cord, so the lamp
  // stops switching itself on.
  const cord = useRef<HTMLButtonElement>(null);
  const cordDrag = useRef<{ y: number; pulled: number } | null>(null);
  const touched = useRef(false);
  const [lit, setLit] = useState(false);
  /** The cord dips and springs back, as if pulled (styles.css: .coverflow-cord). */
  const tug = () => {
    const element = cord.current;
    if (!element) return;
    element.style.setProperty('--pull', '16px');
    window.setTimeout(() => element.style.removeProperty('--pull'), 140);
  };
  const setLamp = (on: boolean) => {
    const element = stage.current;
    if (!element) return;
    if (on) { element.dataset.lit = ''; delete element.dataset.off; }
    else { delete element.dataset.lit; element.dataset.off = ''; }
    // The pull jolts the lamp: the cord hangs on its right, so it tips that way.
    swing(-0.6);
    setLit(on);
    play('lamp');
  };

  // Lights up once, when the row is first well into view.
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    if (!window.IntersectionObserver) { element.dataset.lit = ''; setLit(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      if (touched.current) return;
      tug();
      setLamp(true);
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

  // A new search shows its first match. Quietly: the lamp's swing and tick are
  // for the visitor moving along the row, not for every letter typed.
  const shownFilter = useRef(filter);
  useLayoutEffect(() => {
    if (shownFilter.current === filter) return;
    shownFilter.current = filter;
    if (track.current) track.current.scrollLeft = 0;
    previous.current = 0;
    setIndex(0);
  }, [filter]);

  return (
    <div className="coverflow" role="region" aria-roledescription="carousel" aria-label={label}>
      <div className="coverflow-stage" ref={stage}>
        {/* The spotlight over the middle film: it switches on the first time
            the row comes into view (styles.css: the projector). */}
        <div className="coverflow-lamp">
          <i aria-hidden="true" />
          {/* Pull the cord (click, or drag it down and let go) to switch the lamp. */}
          <button
            ref={cord}
            type="button"
            className="coverflow-cord"
            aria-label="Lamp"
            aria-pressed={lit}
            title={lit ? 'Pull to switch the lamp off' : 'Pull to switch the lamp on'}
            onPointerDown={event => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              cordDrag.current = { y: event.clientY, pulled: 0 };
              event.currentTarget.dataset.held = '';
            }}
            onPointerMove={event => {
              const held = cordDrag.current;
              if (!held) return;
              // The cord gives, then stiffens: it stretches less the further it goes.
              held.pulled = Math.max(0, event.clientY - held.y);
              event.currentTarget.style.setProperty('--pull', `${Math.min(34, 34 * (1 - Math.exp(-held.pulled / 30)))}px`);
            }}
            onPointerUp={event => {
              const held = cordDrag.current;
              cordDrag.current = null;
              delete event.currentTarget.dataset.held;
              event.currentTarget.style.removeProperty('--pull');
              // A drag far enough switches it; a short drag is a click (handled below).
              if (held && held.pulled > 12) { touched.current = true; setLamp(!lit); event.currentTarget.dataset.dragged = ''; }
            }}
            onPointerCancel={event => { cordDrag.current = null; delete event.currentTarget.dataset.held; event.currentTarget.style.removeProperty('--pull'); }}
            onClick={event => {
              if (event.currentTarget.dataset.dragged !== undefined) { delete event.currentTarget.dataset.dragged; return; }
              touched.current = true;
              tug();
              setLamp(!lit);
            }}
          />
        </div>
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
