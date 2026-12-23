'use client';

import dynamic from 'next/dynamic';
import { type CSSProperties, startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, ViewTransition } from 'react';
import { MovieDetails } from './MovieDetails';
import { BookingFlow, type DemoChoice } from './BookingFlow';
import { clearBrowserSteps, useBrowserStep } from './useBrowserStep';
import { useSeatView } from './useSeatView';
import { jumpTo } from './SmoothScroll';
import { useCardTilt } from './useCardTilt';
import { CoverFlow, centreCover } from './CoverFlow';
import { matchesFilm } from './film-search';
import { curtains, onSoundChange, soundOn, whenAudioRuns } from '../sound/sound';

export type ShowSummary = { id: string; name: string; venue: string; startsAt: string; status: string; highDemand: boolean; tmdbMovieId?: number | null; moviePosterPath?: string | null; movieOverview?: string | null; movieReleaseDate?: string | null };
export type Availability = { free: number; total: number };

const day = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', options).format(new Date(value));

/**
 * The line over a film's title: its release date from TMDB ("Released 17 Dec",
 * or "Releasing 25 Dec" while it is still to come). The show's own date is
 * only a demo placeholder; the real date and time are chosen when booking.
 */
function releaseLine(show: ShowSummary): { label: string; dateTime: string } {
  const release = show.movieReleaseDate;
  if (!release || !/^\d{4}-\d{2}-\d{2}$/.test(release)) {
    return { label: day(show.startsAt, { weekday: 'short', day: 'numeric', month: 'short' }), dateTime: show.startsAt };
  }
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const at = `${release}T12:00:00Z`;
  const thisYear = release.slice(0, 4) === today.slice(0, 4);
  const date = day(at, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
  return { label: `${release > today ? 'Releasing' : 'Released'} ${date}`, dateTime: release };
}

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
    // Out of sight, its dust, flicker and grain stop (styles.css: data-away):
    // a running CSS animation costs work on every frame even when off-screen.
    const watcher = window.IntersectionObserver && new IntersectionObserver(([entry]) => { element.toggleAttribute('data-away', !entry?.isIntersecting); });
    if (watcher) watcher.observe(element);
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
    return () => { watcher?.disconnect(); window.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame); };
  }, []);
  return lobby;
}

/**
 * Dust in the projector beam: fixed, scattered positions (the same on server
 * and browser) inside the beam's cone, each mote drifting on its own clock.
 */
const DUST: CSSProperties[] = Array.from({ length: 16 }, (_, i) => {
  const rand = (n: number) => { const x = Math.sin(i * 127.1 + n * 311.7) * 43758.5453; return x - Math.floor(x); };
  // % down the frame: in the dark air between the projector and the top of the
  // screen (13.6%), where dust catches the light; lower down the screen is behind it.
  const y = -1 + rand(1) * 14;
  const spread = 5 + (Math.max(0, y) / 53) * 21; // the cone widens towards the screen
  return {
    '--x': `${(50 + (rand(2) * 2 - 1) * spread * 0.85).toFixed(2)}%`,
    '--y': `${y.toFixed(2)}%`,
    '--size': `${(1.2 + rand(3) * 2.2).toFixed(2)}px`,
    '--drift': `${(14 + rand(4) * 16).toFixed(1)}s`,
    '--delay': `${(-rand(5) * 30).toFixed(1)}s`,
    '--dx': `${((rand(6) * 2 - 1) * 2.4).toFixed(2)}cqi`,
    '--dy': `${(-1 - rand(7) * 2.5).toFixed(2)}cqi`,
  } as CSSProperties;
});

/** Three.js is only fetched for the curtain run, never on the server. */
const StageCurtains = dynamic(() => import('./StageCurtains'), { ssr: false });

/** The curtains run open once per page load, not every time you come back to the list. */
let curtainsOpened = false;

type CurtainState = 'closed' | 'preparing' | 'live' | 'reveal' | 'css' | 'static';

/**
 * The hero screen's stage curtains.
 *   closed:    first visit; stand-ins hold the screen shut while 3D loads
 *   preparing: coming back; the photo shows open curtains while 3D loads
 *   live:      3D curtains running open (headline not projected yet)
 *   reveal:    3D curtains on stage and interactive; photo without curtains behind
 *   css:       no 3D (slow or failed): the stand-ins slide open instead
 *   static:    just the photo (reduced motion, or after the css fallback)
 *
 * Phones, touch screens, low-core machines and Data Saver never load the 3D
 * curtains (three.js is most of the home page's JavaScript): they go straight
 * to the CSS curtains. `allow3d` starts false and is decided after hydration,
 * so the server HTML and the first client render match.
 */
function lightDevice(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return window.matchMedia('(max-width: 640px), (pointer: coarse)').matches
    || (navigator.hardwareConcurrency ?? 8) <= 4
    || !!connection?.saveData;
}

function useStageCurtain() {
  const [intro] = useState(() => !curtainsOpened);
  const [state, setState] = useState<CurtainState>(intro ? 'closed' : 'preparing');
  const [allow3d, setAllow3d] = useState(false);
  // On arrival the curtains wait, closed, for the visitor's first click or key
  // press: browsers keep a page silent until then, and the opening should be
  // heard. They don't wait when sound is already allowed or switched off, and
  // they open anyway (silently) if the visitor scrolls on or after 8 seconds.
  const [hold, setHold] = useState(intro);
  useEffect(() => {
    if (!hold) return;
    let live = true;
    const release = () => { if (live) setHold(false); };
    if (!soundOn()) { release(); return; }
    // Opens the moment sound can play: straight away where the site may play
    // sound already, else on the first click or key press.
    const stopWaiting = whenAudioRuns(release);
    const options = { capture: true, passive: true };
    window.addEventListener('pointerdown', release, options);
    window.addEventListener('keydown', release, options);
    // The visitor scrolling on (wheel or finger), not any scroll: smooth scrolling
    // and layout settling also fire scroll events.
    window.addEventListener('wheel', release, options);
    window.addEventListener('touchmove', release, options);
    const stopListening = onSoundChange(on => { if (!on) release(); });
    const timer = window.setTimeout(release, 8000);
    return () => {
      live = false;
      window.removeEventListener('pointerdown', release, options);
      window.removeEventListener('keydown', release, options);
      window.removeEventListener('wheel', release, options);
      window.removeEventListener('touchmove', release, options);
      stopListening();
      stopWaiting();
      window.clearTimeout(timer);
    };
  }, [hold]);
  useEffect(() => {
    if (state !== 'closed' && state !== 'preparing') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { curtainsOpened = true; setState('static'); return; }
    if (lightDevice()) { setState(state === 'closed' ? 'css' : 'static'); return; }
    setAllow3d(true);
    // If the 3D curtains haven't drawn in time, fall back.
    const slow = window.setTimeout(() => setState(current => (current === 'closed' ? 'css' : current === 'preparing' ? 'static' : current)), 3500);
    return () => window.clearTimeout(slow);
  }, [state]);
  // The CSS curtains' sound, timed to their animation (curtain-left/right in
  // styles.css: 2.4s after a 0.2s pause). The 3D curtains make their own,
  // from their physics (StageCurtains.tsx).
  useEffect(() => {
    if (state !== 'css' || hold) return;
    const began = performance.now();
    // The click that opens them also starts the audio device, which can take a
    // moment (Bluetooth headphones, a busy machine). Whenever it is ready, play
    // the rest of the opening in step with the curtains.
    return whenAudioRuns(() => {
      const late = (performance.now() - began) / 1000;
      if (late < 1.5) curtains.run(Math.max(0, 0.2 - late), 2.4 - Math.max(0, late - 0.2));
    });
  }, [state, hold]);
  useEffect(() => {
    if (state !== 'css' || hold) return;
    const done = window.setTimeout(() => { curtainsOpened = true; setState('static'); }, 3000);
    return () => window.clearTimeout(done);
  }, [state, hold]);
  return {
    state,
    intro,
    allow3d,
    /** Waiting for the first click before opening (see above). */
    hold: hold && (state === 'closed' || state === 'live' || state === 'css'),
    open: () => setHold(false),
    onReady: () => setState(current => (current === 'closed' ? 'live' : current === 'preparing' ? 'reveal' : current)),
    onReveal: () => { curtainsOpened = true; setState(current => (current === 'live' ? 'reveal' : current)); },
    onError: () => setState(current => (current === 'closed' || current === 'live' ? 'css' : 'static')),
  };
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
  const next = shows[0];
  const nextSeats = next ? availability[next.id] : undefined;
  const [movieSection, setMovieSection] = useState<'showing' | 'upcoming'>('showing');
  const [bookingFlow, setBookingFlow] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [selectedMovie, setSelectedMovie] = useState<{ id?: number | null; title: string; poster?: string | null; show?: ShowSummary; release?: string; posterName?: string } | null>(null);
  // Opening a film and coming back are React transitions, so the poster
  // (named the same in the list and on the film page) morphs between the two.
  const returningTo = useRef<string | null>(null);
  const openMovie = (movie: NonNullable<typeof selectedMovie>) => startTransition(() => setSelectedMovie(movie));
  const closeMovie = () => {
    returningTo.current = selectedMovie?.posterName ?? '';
    startTransition(() => setSelectedMovie(null));
  };
  // Back on the list: bring the card you came from into view, inside the same
  // commit, so its poster has somewhere to morph back to.
  useLayoutEffect(() => {
    if (selectedMovie || returningTo.current === null) return;
    const name = returningTo.current;
    returningTo.current = null;
    const card = name ? document.querySelector(`[data-poster="${name}"]`) : null;
    if (card) centreCover(card);
    const target = card ?? document.getElementById('shows');
    if (target) {
      const box = target.getBoundingClientRect();
      jumpTo(box.top + window.scrollY - (card ? (window.innerHeight - box.height) / 2 : 0));
    }
  }, [selectedMovie]);
  const [upcoming, setUpcoming] = useState<{ id: number; title: string; poster_path: string | null; release_date: string }[]>([]);
  const [upcomingState, setUpcomingState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [upcomingRetry, setUpcomingRetry] = useState(0);
  // One search box for both lists; it filters as you type.
  const [search, setSearch] = useState('');
  const searchBox = useRef<HTMLInputElement>(null);
  const query = search.trim();
  const foundShows = useMemo(() => shows.filter(show => matchesFilm(show.name, query)), [shows, query]);
  const foundUpcoming = useMemo(() => upcoming.filter(movie => matchesFilm(movie.title, query)), [upcoming, query]);
  const found = movieSection === 'showing' ? foundShows.length : foundUpcoming.length;
  const clearSearch = () => { setSearch(''); searchBox.current?.focus(); };
  const openShow = (show: ShowSummary) => openMovie({ id: show.tmdbMovieId, title: show.name, poster: show.moviePosterPath, show, posterName: `poster-show-${show.id}` });
  const openUpcoming = (movie: (typeof upcoming)[number]) => openMovie({ id: movie.id, title: movie.title, poster: movie.poster_path, release: movie.release_date, posterName: `poster-film-${movie.id}` });
  /** Nothing in this list: say so, and point to the other list if the film is there. */
  const noMatch = (elsewhere: number, other: 'showing' | 'upcoming') => (
    <div className="shows-nomatch">
      <p>{elsewhere ? <>“{query}” isn&apos;t {other === 'upcoming' ? 'showing yet' : 'in the upcoming list'}.</> : <>No film matches “{query}”.</>}</p>
      {elsewhere > 0 && <button type="button" className="btn btn-brass" onClick={() => setMovieSection(other)}>
        {other === 'upcoming' ? `See ${elsewhere === 1 ? 'it' : `${elsewhere} matches`} in Upcoming` : `See ${elsewhere === 1 ? 'it' : `${elsewhere} matches`} in Showing now`}
      </button>}
      <button type="button" className="btn btn-outline" onClick={clearSearch}>Clear search</button>
    </div>
  );
  const curtain = useStageCurtain();
  const seatTag = useSeatView(lobby, !selectedMovie);
  const showsSection = useRef<HTMLElement>(null);
  useCardTilt(showsSection, !selectedMovie);
  useBrowserStep('movie', selectedMovie ? `${selectedMovie.show?.id ?? selectedMovie.id}:${bookingFlow}` : 'list', { selectedMovie, bookingFlow }, value => {
    setSelectedMovie(value.selectedMovie); setBookingFlow(value.bookingFlow); setBookingError('');
  }, { scrollTop: false }); // Landing places the scroll itself, so the poster can morph to and from its card.
  useEffect(() => {
    const controller = new AbortController();
    setUpcomingState('loading');
    fetch('/api/movies/upcoming', { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('unavailable'); return response.json(); })
      .then((data: { movies: typeof upcoming }) => { setUpcoming(data.movies); setUpcomingState('ready'); })
      .catch(() => { if (!controller.signal.aborted) setUpcomingState('error'); });
    return () => controller.abort();
  }, [upcomingRetry]);

  if (selectedMovie && bookingFlow) return <BookingFlow title={selectedMovie.title} movieId={selectedMovie.id} onBack={() => setBookingFlow(false)} error={bookingError} onChoose={async choice => { setBookingError(''); try { await onChoose(selectedMovie.show!, choice); } catch (err: unknown) { setBookingError(err instanceof Error ? err.message : 'Could not prepare the demo screening. Please try again.'); } }} />;
  if (selectedMovie) return <MovieDetails id={selectedMovie.id} title={selectedMovie.title} poster={selectedMovie.poster} posterName={selectedMovie.posterName}
    showtime={selectedMovie.show ? 'Choose a demo cinema and showtime' : undefined}
    onChoose={selectedMovie.show && selectedMovie.show.status === 'on_sale' ? () => { clearBrowserSteps('screening'); setBookingFlow(true); jumpTo(0); } : undefined}
    onBack={closeMovie} />;

  return (
    <div className="landing">
      <section className="lobby" ref={lobby} aria-labelledby="lobby-title" data-curtain={curtain.state} data-hold={curtain.hold || undefined}>
        <div className="lobby-track">
        <div className="lobby-stage">
        <div className="lobby-room">
          {/* The photo's own 16:9 frame, scaled to cover the window like a
              background image. Everything placed on the photo (the screen,
              the beam) is positioned in this frame, so it stays on the
              cinema screen however the window crops the picture. */}
          <div className="lobby-frame">
            <img className="lobby-photo" src="/cinema-hero.webp" alt="" fetchPriority="high" />
            {/* The same photo with its curtains painted out, shown once the
                3D curtains have taken their place. */}
            <img className="lobby-photo lobby-photo-stage" src="/cinema-hero-stage.webp" alt="" />
            <div className="lobby-beam" aria-hidden="true" />
            {/* Dust drifting through the projector beam. */}
            <div className="beam-dust" aria-hidden="true">
              {DUST.map((mote, index) => <i key={index} style={mote} />)}
            </div>
            {/* The black masking around the screen, seen when the screen
                turns to show the view from another seat. */}
            <div className="screen-masking" aria-hidden="true" />
            {/* The screen is its own layer (cut from the photo) so it can turn
                in 3D; it carries the projected headline, film grain and flicker. */}
            <div className="lobby-screen">
              <img className="screen-surface" src="/cinema-hero.webp" alt="" aria-hidden="true" />
              <div className="screen-film">
                <h1 id="lobby-title">Pick the seat, not just the show</h1>
              </div>
            </div>
            {/* While the 3D curtains load: a still of their own first frame,
                so the hand-over to live 3D can't be seen. */}
            {curtain.state === 'closed' && <img className="stage-curtains-still" src="/stage-curtains-closed.webp" alt="" aria-hidden="true" fetchPriority="high" />}
            {/* No 3D (slow or failed): the photo's own curtains, cut out and
                drawn across the screen, slide open by themselves instead. */}
            {curtain.state === 'css' && <>
              <div className="photo-curtain photo-curtain-left" aria-hidden="true"><img src="/cinema-hero.webp" alt="" /></div>
              <div className="photo-curtain photo-curtain-right" aria-hidden="true"><img src="/cinema-hero.webp" alt="" /></div>
            </>}
            {curtain.allow3d && curtain.state !== 'css' && curtain.state !== 'static' && (
              <StageCurtains intro={curtain.intro} hold={curtain.hold} onReady={curtain.onReady} onReveal={curtain.onReveal} onError={curtain.onError} />
            )}
            {curtain.hold && (
              <button type="button" className="curtain-cue" onClick={curtain.open}>
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 8h3l4-3.5v11L6 12H3z" /><path d="M13 7.5a3.5 3.5 0 0 1 0 5M15.5 5a7 7 0 0 1 0 10" /></svg>
                Start the show
              </button>
            )}
          </div>
          <div className="seat-tag" ref={seatTag} aria-hidden="true" data-on="false" />
        </div>
        <div className="lobby-copy">
          <p>Kursi shows you the screen from any seat in the hall before you book it. Walk the rows in 3D, see who&apos;s already sitting where, and keep the seats you like while you pay.</p>
          <div className="lobby-actions">
            <a className="btn btn-brass" href="#shows">Find a show</a>
            {next && nextSeats && (
              <span className="live-count"><i aria-hidden="true" />{nextSeats.free.toLocaleString('en-IN')} seats free for {next.name}</span>
            )}
          </div>
          <p className="seat-hint">Point at any seat in the hall to see the screen from there.</p>
        </div>
        </div>
        </div>
      </section>

      <section className="shows" id="shows" ref={showsSection} aria-labelledby="shows-title">
        <header className="shows-head">
          <h2 id="shows-title">{movieSection === 'showing' ? 'Showing now' : 'Coming soon'}</h2>
          <p>{movieSection === 'showing' ? 'Demo screenings and simulated payments. Seat counts update as people book.' : 'Upcoming Indian theatrical releases. Dates may change.'}</p>
        </header>
        <div className="shows-tools">
        <div className="movie-switch" role="group" aria-label="Movie listings" data-active={movieSection}>
          <button type="button" aria-pressed={movieSection === 'showing'} onClick={() => setMovieSection('showing')}>Showing now</button>
          <button type="button" aria-pressed={movieSection === 'upcoming'} onClick={() => setMovieSection('upcoming')}>Upcoming</button>
        </div>
        <form className="film-search" role="search" onSubmit={event => {
          event.preventDefault();
          // Enter opens the film once the search is down to one.
          if (!query || found !== 1) return;
          if (movieSection === 'showing') openShow(foundShows[0]!); else openUpcoming(foundUpcoming[0]!);
        }}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5 5" /></svg>
          <input
            ref={searchBox}
            type="search"
            aria-label="Search films by title"
            placeholder="Search films"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={80}
            value={search}
            onChange={event => setSearch(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && search) { event.preventDefault(); setSearch(''); } }}
          />
          <span className="film-search-count" role="status">{query ? `${found} ${found === 1 ? 'film' : 'films'}` : ''}</span>
          {search && <button type="button" aria-label="Clear search" onClick={clearSearch}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg></button>}
        </form>
        </div>
        <div hidden={movieSection !== 'showing'}>
        {error && <div role="alert" className="notice error">{error} <button onClick={onRetry}>Try again</button></div>}
        {loading ? (
          <p className="shows-empty">Loading shows…</p>
        ) : shows.length === 0 ? (
          <p className="shows-empty">Nothing is on sale right now. New shows appear here as soon as they open.</p>
        ) : foundShows.length === 0 ? noMatch(foundUpcoming.length, 'upcoming') : (
          <CoverFlow label="Films showing now" filter={query}>
            {foundShows.map((show) => {
              return (
                <article className="show" key={show.id} data-poster={`poster-show-${show.id}`}>
                  <button className="show-card-link" type="button" aria-label={`View details for ${show.name}`} onClick={() => openShow(show)} />
                  <div className="show-art">
                    {show.tmdbMovieId && show.moviePosterPath && /^\/[a-zA-Z0-9_.-]+$/.test(show.moviePosterPath)
                      ? <ViewTransition name={`poster-show-${show.id}`} share="poster-morph" default="none"><img className="show-poster" src={`https://image.tmdb.org/t/p/w500${show.moviePosterPath}`} alt="" loading="lazy" /></ViewTransition>
                      : <div className="show-art-fallback" aria-hidden="true"><span>kursi</span><b>THE<br />BIG<br />SCREEN</b></div>}
                    <span className="show-art-tag">Demo screening</span>
                  </div>
                  <div className="show-content">
                  <time className="show-date" dateTime={releaseLine(show).dateTime}>{releaseLine(show).label}</time>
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
          </CoverFlow>
        )}
        </div>
        <section className="upcoming" aria-label="Upcoming movies" hidden={movieSection !== 'upcoming'}>
          {upcomingState === 'loading' ? <p className="shows-empty">Loading upcoming movies…</p>
            : upcomingState === 'error' ? <p className="shows-empty">Upcoming movies are temporarily unavailable. <button type="button" className="hall3d-full" onClick={() => setUpcomingRetry(value => value + 1)}>Try again</button></p>
            : upcoming.length === 0 ? <p className="shows-empty">No upcoming movies available right now.</p>
            : foundUpcoming.length === 0 ? noMatch(foundShows.length, 'showing')
            : <CoverFlow label="Upcoming films" filter={query}>{foundUpcoming.map(movie => <article className="show" key={movie.id} data-poster={`poster-film-${movie.id}`}>
              <button className="show-card-link" type="button" aria-label={`View details for ${movie.title}`} onClick={() => openUpcoming(movie)} />
              <div className="show-art">{movie.poster_path && /^\/[a-zA-Z0-9_.-]+$/.test(movie.poster_path)
                ? <ViewTransition name={`poster-film-${movie.id}`} share="poster-morph" default="none"><img className="show-poster" src={`https://image.tmdb.org/t/p/w500${movie.poster_path}`} alt="" loading="lazy" /></ViewTransition>
                : <div className="show-art-fallback" aria-hidden="true"><span>kursi</span><b>COMING<br />SOON</b></div>}
                <span className="show-art-tag">Coming soon</span></div>
              <div className="show-content"><time className="show-date" dateTime={movie.release_date}>Expected {day(`${movie.release_date}T12:00:00Z`, { day: 'numeric', month: 'short', year: 'numeric' })}</time><div className="show-main"><h3>{movie.title}</h3><p>Bookings not available</p></div><span className="show-discover">Explore the film <span aria-hidden="true">↗</span></span></div>
            </article>)}</CoverFlow>}
        </section>
        {(shows.some(show => show.tmdbMovieId) || upcoming.length > 0) && <aside className="movie-credit" aria-label="Movie data credits">
          <a href="https://www.themoviedb.org/" target="_blank" rel="noreferrer"><img src="/tmdb-logo.svg" alt="The Movie Database" /></a>
          <span>This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
        </aside>}
      </section>

      <section className="before" aria-labelledby="before-title">
        <div className="before-stage">
          <h2 id="before-title">Know the view before you pay</h2>
          {/* As this section scrolls past, the little screen is seen from three
              seats in turn (styles.css: .before-view). Decoration only. */}
          <div className="before-view" aria-hidden="true">
            <div className="before-room"><img src="/cinema-hero-stage.webp" alt="" loading="lazy" /></div>
            <div className="before-heads" />
            <div className="before-map"><i /></div>
            <p className="before-captions"><span>Row A, seat 3</span><span>Row G, seat 12</span><span>Row N, seat 22</span></p>
          </div>
        </div>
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
