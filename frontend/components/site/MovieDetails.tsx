'use client';

import { useEffect, useLayoutEffect, useRef, useState, ViewTransition } from 'react';
import { jumpTo } from './SmoothScroll';

type Details = { overview: string | null; runtime: number | null; language: string | null; rating: number | null; voteCount: number; genres: string[]; cast: { name: string; character?: string | null }[]; directors: string[]; originalTitle?: string | null; tagline?: string | null; releaseDate?: string | null; status?: string | null; backdropPath?: string | null; posterPath?: string | null; budget?: number | null; revenue?: number | null; countries?: string[]; companies?: string[]; spokenLanguages?: string[] };
const image = (path?: string | null, size = 'w780') => path && /^\/[a-zA-Z0-9_.-]+$/.test(path) ? `https://image.tmdb.org/t/p/${size}${path}` : null;

export function MovieDetails({ id, title, poster, posterName, showtime, onChoose, onBack, bookingError, googleAttribution }: { id?: number | null; title: string; poster?: string | null; posterName?: string; showtime?: string; onChoose?: () => void; onBack: () => void; bookingError?: string; googleAttribution?: boolean }) {
  const [details, setDetails] = useState<Details | null>(null);
  // Start at the top, inside the same commit as the page change, so the
  // poster morph is measured from where the page actually lands.
  useLayoutEffect(() => { jumpTo(0); }, []);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setDetails(null); setError(false);
    fetch(`/api/movies/${id}/details`, { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('unavailable'); return response.json(); })
      .then((data: Details) => setDetails(data))
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [id]);
  // Once the big title has scrolled up under the top bar, a slim bar with the
  // title and the booking button takes its place.
  const heading = useRef<HTMLHeadingElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = heading.current;
    if (!el || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setStuck(!entry.isIntersecting && entry.boundingClientRect.top < 64);
    }, { rootMargin: '-64px 0px 0px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const background = image(details?.backdropPath, 'w1280');
  const cover = image(details?.posterPath || poster, 'w500');
  return <section className="film-page" aria-labelledby="film-title">
    <div className="film-sticky" data-shown={stuck || undefined} inert={!stuck} aria-hidden={!stuck}>
      <div className="film-sticky-inner">
        {cover && <img src={cover} alt="" />}
        <strong>{title}</strong>
        {onChoose && <button className="btn btn-brass" onClick={onChoose}>Book your seat</button>}
      </div>
    </div>
    <button className="back film-back" onClick={onBack}>← Back to movies</button>
    <div className="film-hero">
      {background && <img className="film-backdrop" src={background} alt="" />}
      <div className="film-hero-content">
        {cover && (posterName
          // The same name as the poster on the card you clicked: the browser
          // morphs that poster into this one (see .poster-morph in styles.css).
          ? <ViewTransition name={posterName} share="poster-morph" default="none"><img className="film-poster" src={cover} alt="" /></ViewTransition>
          : <img className="film-poster" src={cover} alt="" />)}
        <div><span className="movie-dialog-kicker">{showtime ? 'Demo screening' : 'Coming soon'}</span><h1 id="film-title" ref={heading}>{title}</h1>
          {details?.tagline && <p className="film-tagline">{details.tagline}</p>}
          {details && <div className="movie-facts">{details.genres.map(genre => <span key={genre}>{genre}</span>)}{details.runtime ? <span>{Math.floor(details.runtime / 60)}h {details.runtime % 60}m</span> : null}{details.language && <span>{details.language.toUpperCase()}</span>}{details.rating != null && <span>★ {details.rating.toFixed(1)} / 10 · TMDB</span>}</div>}
          {showtime && <div className="movie-screening"><strong>Demo screening</strong><span>{showtime}</span>{googleAttribution && <small translate="no">Google Maps</small>}<small>Showtimes and payments are simulated.</small></div>}
          {onChoose ? <button className="btn btn-brass" onClick={onChoose}>Book your seat</button> : <p>Bookings are not available yet.</p>}
          {bookingError && <p role="alert">{bookingError}</p>}
        </div>
      </div>
    </div>
    <div className="film-body">
      {!id ? <p>Movie information is not available for this screening.</p> : error ? <p>Movie details are temporarily unavailable. You can still book available demo screenings.</p> : !details ? <p>Loading movie details…</p> : <>
        <div className="film-copy"><h2>Synopsis</h2><p>{details.overview || 'Synopsis not available.'}</p>
          {details.directors.length > 0 && <><h2>Director{details.directors.length > 1 ? 's' : ''}</h2><p>{details.directors.join(', ')}</p></>}
          {details.cast.length > 0 && <><h2>Cast</h2><ul className="movie-cast">{details.cast.map((person, i) => <li key={`${person.name}-${i}`}><strong>{person.name}</strong>{person.character && <span>{person.character}</span>}</li>)}</ul></>}
        </div>
        <aside className="film-info"><h2>Film information</h2><dl>
          {details.originalTitle && <><dt>Original title</dt><dd>{details.originalTitle}</dd></>}
          {details.releaseDate && <><dt>Release date</dt><dd>{details.releaseDate}</dd></>}
          {details.status && <><dt>Status</dt><dd>{details.status}</dd></>}
          {!!details.countries?.length && <><dt>Production countries</dt><dd>{details.countries.join(', ')}</dd></>}
          {!!details.spokenLanguages?.length && <><dt>Spoken languages</dt><dd>{details.spokenLanguages.join(', ')}</dd></>}
          {!!details.companies?.length && <><dt>Production companies</dt><dd>{details.companies.join(', ')}</dd></>}
          {details.budget != null && <><dt>Budget</dt><dd>${details.budget.toLocaleString('en-US')}</dd></>}
          {details.revenue != null && <><dt>Revenue</dt><dd>${details.revenue.toLocaleString('en-US')}</dd></>}
        </dl></aside>
      </>}
      <p className="movie-dialog-credit">This product uses the TMDB API but is not endorsed or certified by TMDB. <a href="https://www.themoviedb.org/">Movie information by TMDB</a>.</p>
    </div>
  </section>;
}
