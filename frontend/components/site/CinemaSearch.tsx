'use client';
import { useState } from 'react';

export type Cinema = { id: string; name: string; address: string; city: string };
export function CinemaSearch({ selected, onSelect }: { selected: Cinema | null; onSelect: (cinema: Cinema | null) => void }) {
  const [city, setCity] = useState('');
  const [results, setResults] = useState<Cinema[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const search = async (event: React.FormEvent) => {
    event.preventDefault(); const term = city.trim(); if (term.length < 2) return;
    setBusy(true); setError(''); setResults(null);
    try {
      const response = await fetch(`/api/cinemas?city=${encodeURIComponent(term)}`);
      if (!response.ok) throw new Error('Cinema search is unavailable. Please try again.');
      const data = await response.json() as { cinemas: Omit<Cinema, 'city'>[] };
      setResults(data.cinemas.map(item => ({ ...item, city: term })));
    } catch { setError('Cinema search is unavailable. Please try again.'); } finally { setBusy(false); }
  };
  return <section className="cinema-finder" aria-label="Find a cinema">
    <div><h2>Find a cinema</h2><p>Search for a city in India. Showtimes, seats and bookings are simulated.</p></div>
    <form onSubmit={search} className="cinema-search-form"><label htmlFor="cinema-city">City</label><div><input id="cinema-city" value={city} onChange={event => setCity(event.target.value)} placeholder="e.g. Mumbai" minLength={2} maxLength={80} required /><button className="btn btn-brass" disabled={busy}>{busy ? 'Searching…' : 'Find cinemas'}</button></div></form>
    {selected && <p className="cinema-selected">Selected: {selected.name} · {selected.city} <span className="maps-credit" translate="no">Google Maps</span> <button type="button" className="link-button" onClick={() => onSelect(null)}>Clear</button></p>}
    {error && <p role="alert">{error}</p>}
    {results && <div className="cinema-results">{results.length === 0 ? <p>No cinemas found. Try another city.</p> : results.map(cinema => <button type="button" key={cinema.id} onClick={() => onSelect(cinema)} aria-pressed={selected?.id === cinema.id}><strong>{cinema.name}</strong><span>{cinema.address}</span></button>)}<p className="maps-credit" translate="no">Google Maps</p></div>}
  </section>;
}
