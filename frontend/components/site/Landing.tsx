'use client';

import { useEffect, useRef, useState } from 'react';
import { MovieDetails } from './MovieDetails';
import { BookingFlow, type DemoChoice } from './BookingFlow';
import { clearBrowserSteps, useBrowserStep } from './useBrowserStep';

export type ShowSummary = { id: string; name: string; venue: string; startsAt: string; status: string; highDemand: boolean; tmdbMovieId?: number | null; moviePosterPath?: string | null; movieOverview?: string | null };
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
  onChoose: (show: ShowSummary, choice: DemoChoice) => Promise<void>;
}) {
  const lobby = useHouseLights();
  const list = useBeamPass();
  const next = shows[0];
  const nextSeats = next ? availability[next.id] : undefined;
  const [movieSection, setMovieSection] = useState<'showing' | 'upcoming'>('showing');
  const [bookingFlow, setBookingFlow] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [selectedMovie, setSelectedMovie] = useState<{ id?: number | null; title: string; poster?: string | null; show?: ShowSummary; release?: string } | null>(null);
  const [upcoming, setUpcoming] = useState<{ id: number; title: string; poster_path: string | null; release_date: string }[]>([]);
  const [upcomingState, setUpcomingState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [upcomingRetry, setUpcomingRetry] = useState(0);
  useBrowserStep('movie', selectedMovie ? `${selectedMovie.show?.id ?? selectedMovie.id}:${bookingFlow}` : 'list', { selectedMovie, bookingFlow }, value => {
    setSelectedMovie(value.selectedMovie); setBookingFlow(value.bookingFlow); setBookingError('');
  });
  useEffect(() => {
    const controller = new AbortController();
    setUpcomingState('loading');
    fetch('/api/movies/upcoming', { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('unavailable'); return response.json(); })
      .then((data: { movies: typeof upcoming }) => { setUpcoming(data.movies); setUpcomingState('ready'); })
      .catch(() => { if (!controller.signal.aborted) setUpcomingState('error'); });
    return () => controller.abort();
  }, [upcomingRetry]);

  if (selectedMovie && bookingFlow) return <BookingFlow title={selectedMovie.title} onBack={() => setBookingFlow(false)} error={bookingError} onChoose={async choice => { setBookingError(''); try { await onChoose(selectedMovie.show!, choice); } catch (err: unknown) { setBookingError(err instanceof Error ? err.message : 'Could not prepare the demo screening. Please try again.'); } }} />;
  if (selectedMovie) return <MovieDetails id={selectedMovie.id} title={selectedMovie.title} poster={selectedMovie.poster}
    showtime={selectedMovie.show ? 'Choose a demo cinema and showtime' : undefined}
    onChoose={selectedMovie.show && selectedMovie.show.status === 'on_sale' ? () => { clearBrowserSteps('screening'); setBookingFlow(true); window.scrollTo({ top: 0 }); } : undefined}
    onBack={() => { setSelectedMovie(null); requestAnimationFrame(() => document.getElementById('shows')?.scrollIntoView()); }} />;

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
          <h2 id="shows-title">{movieSection === 'showing' ? 'Showing now' : 'Coming soon'}</h2>
          <p>{movieSection === 'showing' ? 'Demo screenings and simulated payments. Seat counts update as people book.' : 'Upcoming Indian theatrical releases. Dates may change.'}</p>
        </header>
        <div className="movie-switch" role="group" aria-label="Movie listings">
          <button type="button" aria-pressed={movieSection === 'showing'} onClick={() => setMovieSection('showing')}>Showing now</button>
          <button type="button" aria-pressed={movieSection === 'upcoming'} onClick={() => setMovieSection('upcoming')}>Upcoming</button>
        </div>
        <div hidden={movieSection !== 'showing'}>
        {error && <div role="alert" className="notice error">{error} <button onClick={onRetry}>Try again</button></div>}
        {loading ? (
          <p className="shows-empty">Loading shows…</p>
        ) : shows.length === 0 ? (
          <p className="shows-empty">Nothing is on sale right now. New shows appear here as soon as they open.</p>
        ) : (
          <div className="show-list" ref={list}>
            {shows.map((show) => {
              return (
                <article className="show" key={show.id}>
                  <button className="show-card-link" type="button" aria-label={`View details for ${show.name}`} onClick={() => { setSelectedMovie({ id: show.tmdbMovieId, title: show.name, poster: show.moviePosterPath, show }); window.scrollTo({ top: 0 }); }} />
                  <div className="show-art">
                    {show.tmdbMovieId && show.moviePosterPath && /^\/[a-zA-Z0-9_.-]+$/.test(show.moviePosterPath)
                      ? <img className="show-poster" src={`https://image.tmdb.org/t/p/w500${show.moviePosterPath}`} alt="" loading="lazy" />
                      : <div className="show-art-fallback" aria-hidden="true"><span>kursi</span><b>THE<br />BIG<br />SCREEN</b></div>}
                    <span className="show-art-tag">Demo screening</span>
                  </div>
                  <div className="show-content">
                  <time className="show-date" dateTime={show.startsAt}>
                    {day(show.startsAt, { weekday: 'short', day: 'numeric', month: 'short' })} · {day(show.startsAt, { hour: 'numeric', minute: '2-digit' })}
                  </time>
                  <div className="show-main">
                    <h3>{show.name}</h3>
                    <p>{show.venue}</p>
                    {show.highDemand && <p className="show-queue">Popular: you&apos;ll join a short queue before choosing seats.</p>}
                  </div>
                  <span className="show-discover">Explore the film <span aria-hidden="true">↗</span></span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        </div>
        <section className="upcoming" aria-label="Upcoming movies" hidden={movieSection !== 'upcoming'}>
          {upcomingState === 'loading' ? <p className="shows-empty">Loading upcoming movies…</p>
            : upcomingState === 'error' ? <p className="shows-empty">Upcoming movies are temporarily unavailable. <button type="button" className="hall3d-full" onClick={() => setUpcomingRetry(value => value + 1)}>Try again</button></p>
            : upcoming.length === 0 ? <p className="shows-empty">No upcoming movies available right now.</p>
            : <div className="show-list">{upcoming.map(movie => <article className="show" key={movie.id}>
              <button className="show-card-link" type="button" aria-label={`View details for ${movie.title}`} onClick={() => { setSelectedMovie({ id: movie.id, title: movie.title, poster: movie.poster_path, release: movie.release_date }); window.scrollTo({ top: 0 }); }} />
              <div className="show-art">{movie.poster_path && /^\/[a-zA-Z0-9_.-]+$/.test(movie.poster_path)
                ? <img className="show-poster" src={`https://image.tmdb.org/t/p/w500${movie.poster_path}`} alt="" loading="lazy" />
                : <div className="show-art-fallback" aria-hidden="true"><span>kursi</span><b>COMING<br />SOON</b></div>}
                <span className="show-art-tag">Coming soon</span></div>
              <div className="show-content"><time className="show-date" dateTime={movie.release_date}>Expected {day(`${movie.release_date}T12:00:00Z`, { day: 'numeric', month: 'short', year: 'numeric' })}</time><div className="show-main"><h3>{movie.title}</h3><p>Bookings not available</p></div><span className="show-discover">Explore the film <span aria-hidden="true">↗</span></span></div>
            </article>)}</div>}
        </section>
        {(shows.some(show => show.tmdbMovieId) || upcoming.length > 0) && <aside className="movie-credit" aria-label="Movie data credits">
          <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer"><img src="/tmdb-logo.svg" alt="The Movie Database" /></a>
          <span>This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
        </aside>}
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
