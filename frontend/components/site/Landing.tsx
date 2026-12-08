'use client';

import { useEffect, useRef } from 'react';

export type ShowSummary = { id: string; name: string; venue: string; startsAt: string; status: string; highDemand: boolean };
export type Availability = { free: number; total: number };

const day = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', options).format(new Date(value));

/**
 * The house lights. Scrolling through the lobby dims the room around the
 * screen and brings up the projector beam; the show list below sits in the
 * dark auditorium. This is the page's one piece of ambient motion.
 */
function useHouseLights() {
  const lobby = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = lobby.current;
    if (!element) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { element.style.setProperty('--dim', '0.7'); return; }
    let frame = 0;
    const update = () => {
      frame = 0;
      // On wide screens the cinema is held in place (sticky) for a stretch
      // of scrolling; the lights go down over exactly that stretch. Where it
      // isn't held (phones), dim over the first part of the hero instead.
      const track = element.firstElementChild as HTMLElement | null;
      const stage = track?.firstElementChild as HTMLElement | null;
      const held = (track?.offsetHeight ?? 0) - (stage?.offsetHeight ?? 0);
      const distance = held > 80 ? held : element.offsetHeight * 0.6;
      const travelled = window.scrollY - (element.getBoundingClientRect().top + window.scrollY - 64);
      const dim = Math.min(1, Math.max(0, travelled / (distance || 1)));
      element.style.setProperty('--dim', dim.toFixed(3));
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, []);
  return lobby;
}

/** The show list catches the beam once, when it first comes into view. */
function useBeamPass() {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = list.current;
    if (!element || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { element.classList.add('is-lit'); observer.disconnect(); }
    }, { threshold: 0.35 });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return list;
}

export function Landing({ shows, availability, loading, error, onRetry, onChoose }: {
  shows: ShowSummary[];
  availability: Record<string, Availability>;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onChoose: (show: ShowSummary) => void;
}) {
  const lobby = useHouseLights();
  const list = useBeamPass();
  const next = shows[0];
  const nextSeats = next ? availability[next.id] : undefined;

  return (
    <div className="landing">
      <section className="lobby" ref={lobby} aria-labelledby="lobby-title">
        <div className="lobby-track">
        <div className="lobby-stage">
        <div className="lobby-room">
          {/* The photo's own 16:9 frame, scaled to cover the window like a
              background image. Everything placed on the photo (the screen,
              the beam) is positioned in this frame, so it stays on the
              cinema screen however the window crops the picture. */}
          <div className="lobby-frame">
            <img className="lobby-photo" src="/cinema-hero.webp" alt="" fetchPriority="high" />
            <div className="lobby-beam" aria-hidden="true" />
            <div className="lobby-screen">
              <h1 id="lobby-title">Pick the seat, not just the show</h1>
            </div>
          </div>
        </div>
        <div className="lobby-copy">
          <p>Kursi shows you the screen from any seat in the hall before you book it. Walk the rows in 3D, see who&apos;s already sitting where, and keep the seats you like while you pay.</p>
          <div className="lobby-actions">
            <a className="btn btn-brass" href="#shows">Find a show</a>
            {next && nextSeats && (
              <span className="live-count"><i aria-hidden="true" />{nextSeats.free.toLocaleString('en-IN')} seats free for {next.name}</span>
            )}
          </div>
        </div>
        </div>
        </div>
      </section>

      <section className="shows" id="shows" aria-labelledby="shows-title">
        <header className="shows-head">
          <h2 id="shows-title">Showing now</h2>
          <p>Seat counts update live as people book.</p>
        </header>
        {error && <div role="alert" className="notice error">{error} <button onClick={onRetry}>Try again</button></div>}
        {loading ? (
          <p className="shows-empty">Loading shows…</p>
        ) : shows.length === 0 ? (
          <p className="shows-empty">Nothing is on sale right now. New shows appear here as soon as they open.</p>
        ) : (
          <div className="show-list" ref={list}>
            {shows.map((show) => {
              const seats = availability[show.id];
              const share = seats && seats.total ? seats.free / seats.total : null;
              return (
                <article className="show" key={show.id}>
                  <time className="show-date" dateTime={show.startsAt}>
                    <b>{day(show.startsAt, { day: '2-digit' })}</b>
                    <span>{day(show.startsAt, { month: 'short' })}</span>
                    <span>{day(show.startsAt, { weekday: 'short' })}</span>
                  </time>
                  <div className="show-main">
                    <h3>{show.name}</h3>
                    <p>{show.venue}, {day(show.startsAt, { hour: 'numeric', minute: '2-digit' })}</p>
                    {show.highDemand && <p className="show-queue">Popular: you&apos;ll join a short queue before choosing seats.</p>}
                  </div>
                  <div className="show-seats">
                    {share === null ? <span className="show-seats-label">Checking seats…</span> : (
                      <>
                        <span className="seat-meter" aria-hidden="true"><i style={{ width: `${Math.round(share * 100)}%` }} /></span>
                        <span className="show-seats-label">{seats!.free === 0 ? 'Sold out' : `${seats!.free.toLocaleString('en-IN')} of ${seats!.total.toLocaleString('en-IN')} seats free`}</span>
                      </>
                    )}
                  </div>
                  <button className="btn btn-brass" onClick={() => onChoose(show)} disabled={show.status !== 'on_sale' && seats?.free === 0} aria-label={`Choose seats for ${show.name}`}>Choose seats</button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="before" aria-labelledby="before-title">
        <h2 id="before-title">Know the view before you pay</h2>
        <div className="before-points">
          <div>
            <h3>Sit in any seat first</h3>
            <p>Click a seat and the hall turns to show the screen from exactly there: the angle, the distance, the heads in front.</p>
          </div>
          <div>
            <h3>Watch the hall fill up</h3>
            <p>When someone else takes a seat, it greys out on your map the moment it happens. No booking a seat that&apos;s already gone.</p>
          </div>
          <div>
            <h3>Your seats wait for you</h3>
            <p>Once you hold seats, nobody else can take them while you pay. If the hold runs out, they go back on sale.</p>
          </div>
        </div>
      </section>
    </div>
  );
}
