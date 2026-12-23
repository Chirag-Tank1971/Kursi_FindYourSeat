'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { indianCities } from './india-locations';
import { LocationCombobox } from './LocationCombobox';
import { FALLBACK, FORMAT_NOTES, releaseOptions, type Format, type ReleaseOptions } from './release-options';
import { useBrowserStep } from './useBrowserStep';

export type Cinema = { id: string; name: string; address: string; city: string };
export type DemoChoice = { cinema: Cinema; language: string; format: Format; showtime: string };
const STEPS = ['format', 'location', 'shows'] as const;
const STEP_LABELS = ['Experience', 'Cinema', 'Showtime'];
function days() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return Array.from({ length: 7 }, (_, i) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
}
export function BookingFlow({ title, movieId, onBack, onChoose, error }: { title: string; movieId?: number | null; onBack: () => void; onChoose: (choice: DemoChoice) => Promise<void>; error: string }) {
  const [step, setStep] = useState<'format' | 'location' | 'shows'>('format');
  // This film's languages and formats, from its details (release-options.ts).
  const [options, setOptions] = useState<ReleaseOptions | null>(movieId ? null : FALLBACK);
  useEffect(() => {
    if (!movieId) return;
    const controller = new AbortController();
    fetch(`/api/movies/${movieId}/details`, { signal: controller.signal })
      .then(response => { if (!response.ok) throw new Error('unavailable'); return response.json(); })
      .then((film: { language: string | null; genres: string[]; runtime: number | null; budget?: number | null }) => setOptions(releaseOptions(film)))
      .catch(() => { if (!controller.signal.aborted) setOptions(FALLBACK); });
    return () => controller.abort();
  }, [movieId]);
  const [language, setLanguage] = useState('');
  const [format, setFormat] = useState<Format>('2D');
  // Start on the original language; keep a choice only if this film offers it.
  useEffect(() => {
    if (!options) return;
    setLanguage(current => (options.languages.includes(current) ? current : options.original ?? options.languages[0]!));
    setFormat(current => (options.formats.includes(current) ? current : '2D'));
  }, [options]);
  const [state, setState] = useState(''); const [city, setCity] = useState('');
  const matchedState = Object.keys(indianCities).find(item => item.toLocaleLowerCase('en-IN') === state.trim().toLocaleLowerCase('en-IN'));
  const [results, setResults] = useState<Cinema[]>([]); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const dates = useMemo(days, []); const [date, setDate] = useState(dates[0]!);
  // Which way the steps are moving, so each one slides in from that side.
  const order = STEPS.indexOf(step);
  const motion = useRef<{ order: number; direction: 'forward' | 'back' }>({ order, direction: 'forward' });
  if (motion.current.order !== order) motion.current = { order, direction: order > motion.current.order ? 'forward' : 'back' };
  const direction = motion.current.direction;
  // The showtime you clicked stays lit while its screening is prepared.
  const [chosen, setChosen] = useState('');
  useBrowserStep('screening', step, { step, language, format, state, city, results, date }, value => {
    setStep(value.step); setLanguage(value.language); setFormat(value.format);
    setState(value.state); setCity(value.city); setResults(value.results); setDate(value.date); setMessage('');
  });
  const useLocation = () => {
    if (!navigator.geolocation) { setMessage('Location is unavailable. Enter your state and city instead.'); return; }
    setBusy(true); setMessage('');
    navigator.geolocation.getCurrentPosition(position => {
      void fetch('/api/cinemas/nearby', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ latitude: position.coords.latitude, longitude: position.coords.longitude }) })
        .then(response => { if (!response.ok) throw new Error(); return response.json(); })
        .then((data: { cinemas: Omit<Cinema, 'city'>[] }) => { setCity('Nearby'); setState('Your location'); setResults(data.cinemas.map(c => ({ ...c, city: 'Nearby' }))); setStep('shows'); })
        .catch(() => setMessage('Could not find nearby cinemas. Enter your state and city instead.'))
        .finally(() => setBusy(false));
    }, () => { setBusy(false); setMessage('Location permission was denied or unavailable. Enter your state and city instead.'); }, { timeout: 10000, maximumAge: 300000 });
  };
  const search = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setMessage('');
    try { const params = new URLSearchParams({ city: city.trim(), state: state.trim() }); const response = await fetch(`/api/cinemas?${params}`); if (!response.ok) throw new Error();
      const data = await response.json() as { cinemas: Omit<Cinema, 'city'>[] }; setResults(data.cinemas.map(c => ({ ...c, city: city.trim() }))); setStep('shows');
    } catch { setMessage('Could not find cinemas. Please try again.'); } finally { setBusy(false); }
  };
  return <section className="booking-flow" aria-label="Choose a screening">
    <button className="back" onClick={() => step === 'format' ? onBack() : setStep(step === 'shows' ? 'location' : 'format')}>← Back</button>
    <p className="movie-dialog-kicker">{title} · Demo booking</p>
    <ol className="flow-progress" aria-label="Booking steps" style={{ '--progress': order / (STEPS.length - 1) } as React.CSSProperties}>
      {STEP_LABELS.map((label, i) => <li key={label} className={i < order ? 'is-done' : i === order ? 'is-current' : ''} aria-current={i === order ? 'step' : undefined}>{label}</li>)}
    </ol>
    <div className="flow-step" key={step} data-direction={direction}>
    {step === 'format' && <><h1>Choose your experience</h1><p>The languages and formats this film would play in here, from its original language and genres. Screenings are simulated for the demo.</p>
      {!options ? <div className="flow-options-loading" role="status" aria-label="Loading this film's languages and formats"><i /><i /><i /></div> : <>
      <fieldset><legend>Language</legend><div className="flow-options">{options.languages.map(v => <button key={v} type="button" aria-pressed={language === v} onClick={() => setLanguage(v)}>{v}{v === options.original && <small>Original</small>}</button>)}</div></fieldset>
      <fieldset><legend>Format</legend><div className="flow-options">{options.formats.map(v => <button key={v} type="button" aria-pressed={format === v} onClick={() => setFormat(v)}>{v}<small>{FORMAT_NOTES[v]}</small></button>)}</div></fieldset>
      </>}
      <button className="btn btn-brass" disabled={!options || !language} onClick={() => setStep('location')}>Continue</button></>}
    {step === 'location' && <><h1>Where are you watching?</h1><p>Enter a state and city in India to find cinemas.</p><form onSubmit={search} className="flow-location"><LocationCombobox label="State" value={state} onChange={value => { setState(value); setCity(''); }} options={Object.keys(indianCities)} placeholder="e.g. Maharashtra" /><LocationCombobox label="City" value={city} onChange={setCity} options={matchedState ? indianCities[matchedState] : []} placeholder="e.g. Mumbai" /><small>Suggestions include major cities; you can enter another city.</small><div className="flow-location-actions"><button className="btn btn-brass" disabled={busy}>{busy ? 'Searching…' : 'Find cinemas'}</button><button type="button" className="btn btn-outline" disabled={busy} onClick={useLocation}>Use my location</button></div><small>With your permission, your location is sent to Google Maps to find nearby cinemas.</small></form>{message && <p role="alert">{message}</p>}</>}
    {step === 'shows' && <><h1>Choose a cinema and time</h1><p>{city}, {state} · {language} · {format}. Cinemas from Google Maps; all screenings and seats are simulated.</p>
      <div className="flow-dates" aria-label="Choose date">{dates.map(d => <button key={d} type="button" aria-pressed={date === d} onClick={() => setDate(d)}><span>{new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`))}</span><strong>{new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`))}</strong></button>)}</div>
      {results.length === 0 ? <p>No cinemas found. Try another city.</p> : <div className="flow-cinemas">{results.map(cinema => <article key={cinema.id}><h2>{cinema.name}</h2><p>{cinema.address}</p><div className="flow-options">{['11:00', '14:00', '18:00', '21:00'].map(t => { const iso = new Date(`${date}T${t}:00+05:30`).toISOString(); const key = `${cinema.id}@${iso}`; return <button key={t} type="button" className="flow-time" data-chosen={chosen === key || undefined} disabled={busy || Date.parse(iso) <= Date.now()} onClick={() => { setBusy(true); setChosen(key); void onChoose({ cinema, language, format, showtime: iso }).finally(() => { setBusy(false); setChosen(''); }); }}>{t}</button>; })}</div></article>)}<span className="maps-credit" translate="no">Google Maps</span></div>}
      {error && <p role="alert">{error}</p>}</>}
    </div>
  </section>;
}
