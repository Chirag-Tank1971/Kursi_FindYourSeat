'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { categoryColor, categoryLabel } from '../components/hall/seat-category';

// Three.js needs the browser (WebGL), and it is the heaviest part of the app:
// load it only on the booking page and never during the server render.
const Hall3D = dynamic(() => import('../components/hall/Hall3D'), {
  ssr: false,
  loading: () => <div className="hall3d hall3d-loading">Setting the stage…</div>,
});

function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

/** If the 3D view crashes (e.g. the GPU context is lost), fall back to the seat list. */
class Hall3DBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type Event = { id: string; name: string; venue: string; startsAt: string; status: string; highDemand: boolean; maxSeatsPerBooking: number };
type Seat = { id: string; section: string; row: string; number: number; pricePaise: number; category: 'classic' | 'prime' | 'premium' | 'recliner' | 'wheelchair' | 'companion'; state: 'available' | 'held' | 'sold' };
type Booking = { id: string; eventId: string; status: string; expiresAt: string; amountPaise: number; seats: Seat[] };
type Order = { orderId: string; amountPaise: number; currency: string };
type Waiting = { position: number; admissionToken?: string };
class ApiError extends Error { constructor(message: string, readonly status: number, readonly code?: string) { super(message); } }

const money = (amount: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(amount / 100);
const date = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', options).format(new Date(value));

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { ...options, headers: { 'content-type': 'application/json', ...options.headers }, cache: 'no-store' });
  const body = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string; details?: { message?: string }[] } };
  // Prefer the specific validation reason (e.g. which characters a name allows) over the generic message.
  if (!response.ok) throw new ApiError(body.error?.details?.[0]?.message || body.error?.message || `Request failed (${response.status})`, response.status, body.error?.code);
  return body as T;
}

export default function Home() {
  const [events, setEvents] = useState<Event[]>([]);
  const [event, setEvent] = useState<Event | null>(null);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [booking, setBooking] = useState<Booking | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [remaining, setRemaining] = useState(0);
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'reconnecting'>('connecting');
  const [seatNotice, setSeatNotice] = useState('');
  const [view, setView] = useState<'3d' | 'list'>('3d');
  const [webgl, setWebgl] = useState(true);
  useEffect(() => { if (!supportsWebGL()) { setWebgl(false); setView('list'); } }, []);
  const holdKey = useRef('');
  const paymentKey = useRef('');
  const checkoutKey = useRef('');
  const restored = useRef(false);
  const seatRequest = useRef(0);
  const currentEventId = useRef('');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const loadEvents = useCallback(async () => {
    try { const data = await api<{ events: Event[] }>('/events'); setEvents(data.events); setError(''); }
    catch { setError('Could not reach the booking service. Check that the API is running and try again.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void loadEvents(); const saved = sessionStorage.getItem('kursi-session'); if (saved) { try { const session = JSON.parse(saved) as { token: string; name: string }; setToken(session.token); setDisplayName(session.name); } catch { sessionStorage.removeItem('kursi-session'); } } }, [loadEvents]);
  useEffect(() => {
    if (!token || !events.length || restored.current) return;
    restored.current = true;
    const saved = sessionStorage.getItem('kursi-booking');
    if (!saved) return;
    try {
      const reference = JSON.parse(saved) as { id: string; eventId: string };
      const selectedEvent = events.find((item) => item.id === reference.eventId);
      if (!selectedEvent) return;
      void api<Booking>(`/bookings/${reference.id}`, { headers: { authorization: `Bearer ${token}` } })
        .then((value) => { if (['HELD', 'PAYMENT_PENDING', 'CONFIRMED'].includes(value.status)) { setRemaining(Math.max(0, Math.ceil((Date.parse(value.expiresAt) - Date.now()) / 1000))); setEvent(selectedEvent); setBooking(value); } else sessionStorage.removeItem('kursi-booking'); })
        .catch(() => setError('Could not restore your booking. Refresh the page to try again.'));
    } catch { sessionStorage.removeItem('kursi-booking'); }
  }, [token, events]);

  const refreshSeats = useCallback(async (id: string) => {
    const request = ++seatRequest.current;
    const data = await api<{ seats: Seat[] }>(`/events/${id}/seats`);
    if (id !== currentEventId.current || request !== seatRequest.current) return;
    setSeats(data.seats);
    if (selectedRef.current.some((seatId) => !data.seats.some((seat) => seat.id === seatId && seat.state === 'available'))) {
      setSeatNotice('A selected seat is no longer available. Please choose another.');
      holdKey.current = '';
    }
    setSelected((current) => current.filter((seatId) => data.seats.some((seat) => seat.id === seatId && seat.state === 'available')));
  }, []);
  useEffect(() => {
    if (!event) return;
    currentEventId.current = event.id;
    setLiveStatus('connecting');
    void refreshSeats(event.id).catch(() => setError('Could not load the seat map.'));
    const timer = setInterval(() => { void refreshSeats(event.id).catch(() => {}); }, 15000);
    const stream = new EventSource(`/api/events/${event.id}/seats/stream`);
    const refresh = () => { void refreshSeats(event.id).catch(() => {}); };
    stream.onopen = () => setLiveStatus('live');
    stream.onerror = () => setLiveStatus('reconnecting');
    stream.addEventListener('invalidate', refresh); stream.addEventListener('resync', refresh);
    return () => { currentEventId.current = ''; ++seatRequest.current; clearInterval(timer); stream.close(); };
  }, [event, refreshSeats]);
  useEffect(() => {
    if (!event || !token || !waiting || waiting.admissionToken) return;
    const timer = setInterval(() => { void api<Waiting>(`/events/${event.id}/waiting-room/status`, { headers: { authorization: `Bearer ${token}` } }).then(setWaiting).catch((err: Error) => setError(err.message)); }, 4000);
    return () => clearInterval(timer);
  }, [event, token, waiting]);
  useEffect(() => {
    if (!booking || !['HELD', 'PAYMENT_PENDING'].includes(booking.status)) return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((Date.parse(booking.expiresAt) - Date.now()) / 1000)));
    tick(); const timer = setInterval(tick, 1000); return () => clearInterval(timer);
  }, [booking]);

  const chosen = useMemo(() => seats.filter((seat) => selected.includes(seat.id)), [seats, selected]);
  const sections = useMemo(() => [...new Set(seats.map((seat) => seat.section))], [seats]);
  const categories = useMemo(() => [...new Set(seats.map((seat) => seat.category || 'classic'))].sort((a, b) => ['classic', 'prime', 'premium', 'recliner', 'wheelchair', 'companion'].indexOf(a) - ['classic', 'prime', 'premium', 'recliner', 'wheelchair', 'companion'].indexOf(b)).map((category) => {
    const prices = seats.filter((seat) => (seat.category || 'classic') === category).map((seat) => seat.pricePaise);
    return { category, min: Math.min(...prices), max: Math.max(...prices) };
  }), [seats]);
  const total = chosen.reduce((sum, seat) => sum + seat.pricePaise, 0);
  const auth = { authorization: `Bearer ${token}` };
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action(); } catch (err) { setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.'); } finally { setBusy(false); } };

  const login = () => run(async () => {
    const data = await api<{ token: string; user: { name: string } }>('/auth/demo-session', { method: 'POST', body: JSON.stringify({ name: name.trim() }) });
    setToken(data.token); setDisplayName(data.user.name); sessionStorage.setItem('kursi-session', JSON.stringify({ token: data.token, name: data.user.name }));
  });
  const chooseEvent = (item: Event) => { setEvent(item); setSeats([]); setSelected([]); setSeatNotice(''); setWaiting(null); setBooking(null); setOrder(null); setError(''); holdKey.current = ''; paymentKey.current = ''; checkoutKey.current = ''; };
  const join = () => run(async () => { if (!event) return; setWaiting(await api<Waiting>(`/events/${event.id}/waiting-room/join`, { method: 'POST', headers: auth })); });
  const hold = () => run(async () => {
    if (!event || !chosen.length) return;
    holdKey.current ||= crypto.randomUUID();
    const headers: Record<string, string> = { ...auth, 'idempotency-key': holdKey.current };
    if (waiting?.admissionToken) headers['x-admission-token'] = waiting.admissionToken;
    let result: Booking;
    try { result = await api<Booking>('/bookings', { method: 'POST', headers, body: JSON.stringify({ eventId: event.id, seatIds: chosen.map((seat) => seat.id) }) }); }
    catch (err) { if (err instanceof ApiError && err.code === 'ADMISSION_REQUIRED') setWaiting(null); if (err instanceof ApiError && err.status < 500 && !['SEAT_BUSY', 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'ADMISSION_REQUIRED'].includes(err.code || '')) holdKey.current = ''; throw err; }
    sessionStorage.setItem('kursi-booking', JSON.stringify({ id: result.id, eventId: event.id }));
    setRemaining(Math.max(0, Math.ceil((Date.parse(result.expiresAt) - Date.now()) / 1000))); setBooking(result); setSelected([]); holdKey.current = '';
    void refreshSeats(event.id).catch(() => {});
  });
  const cancel = () => run(async () => { if (!booking || !event) return; await api(`/bookings/${booking.id}`, { method: 'DELETE', headers: auth }); sessionStorage.removeItem('kursi-booking'); setBooking(null); setOrder(null); paymentKey.current = ''; checkoutKey.current = ''; await refreshSeats(event.id); });
  const startPayment = () => run(async () => {
    if (!booking) return; paymentKey.current ||= crypto.randomUUID();
    const result = await api<Order & { expiresAt: string }>(`/bookings/${booking.id}/payment`, { method: 'POST', headers: { ...auth, 'idempotency-key': paymentKey.current }, body: '{}' });
    setOrder(result); setRemaining(Math.max(0, Math.ceil((Date.parse(result.expiresAt) - Date.now()) / 1000))); setBooking({ ...booking, status: 'PAYMENT_PENDING', expiresAt: result.expiresAt }); paymentKey.current = '';
  });
  const checkout = (outcome: 'captured' | 'failed') => run(async () => {
    if (!order || !booking) return; checkoutKey.current ||= crypto.randomUUID();
    await api(`/dev/fake-checkout/${order.orderId}`, { method: 'POST', headers: { ...auth, 'idempotency-key': checkoutKey.current }, body: JSON.stringify({ outcome }) });
    checkoutKey.current = '';
    const updated = await api<Booking>(`/bookings/${booking.id}`, { headers: auth }); setBooking(updated);
    if (outcome === 'failed') setError('That simulated payment failed. Your hold is still active, so you can try again.');
    if (event) void refreshSeats(event.id).catch(() => {});
  });
  const refreshBooking = () => run(async () => {
    if (!booking) return;
    const current = await api<Booking>(`/bookings/${booking.id}`, { headers: auth });
    setBooking(current);
    if (!['HELD', 'PAYMENT_PENDING', 'CONFIRMED'].includes(current.status)) {
      sessionStorage.removeItem('kursi-booking');
      setOrder(null);
      setRemaining(0);
    }
    if (event) void refreshSeats(event.id).catch(() => {});
  });
  const toggle = (seat: Seat) => { if (seat.state !== 'available' || booking) return; setSelected((current) => current.includes(seat.id) ? current.filter((id) => id !== seat.id) : current.length < (event?.maxSeatsPerBooking || 6) ? [...current, seat.id] : current); holdKey.current = ''; };
  const activeBooking = !!booking && ['HELD', 'PAYMENT_PENDING'].includes(booking.status) && remaining > 0;
  const leaveEvent = () => { if (activeBooking) return; sessionStorage.removeItem('kursi-booking'); setEvent(null); setBooking(null); setOrder(null); };

  return <main className="shell">
    <header className="topbar"><button className="wordmark" onClick={leaveEvent} disabled={activeBooking}>kursi<span>.</span></button><div className="top-actions"><span className="demo-pill"><span /> DEMO EXPERIENCE</span>{token ? <button className="user-pill" disabled={activeBooking} onClick={() => { sessionStorage.removeItem('kursi-session'); sessionStorage.removeItem('kursi-booking'); setToken(''); setDisplayName(''); setBooking(null); setEvent(null); restored.current = false; }}> {displayName} <span> / sign out</span></button> : <span className="top-caption">A better way to be there.</span>}</div></header>
    {!event ? <section className="landing">
      <div className="hero"><div className="hero-copy"><div className="eyebrow"><span className="spark">✳</span> GOOD TIMES, GREAT SEATS</div><h1>Be there<br /><em>for the</em> <span>moment.</span></h1><p>Find your place in the room. Discover what&apos;s on, pick your seat, and make it a night to remember.</p><a className="button primary" href="#events">Explore events <span>✳</span></a><div className="hero-note"><div className="avatar-stack"><i>✳</i><i>♫</i><i>★</i></div><span>Made for the moments<br /><strong>worth showing up for.</strong></span></div></div><div className="hero-art" aria-hidden="true"><div className="poster-disc"/><div className="poster-copy"><small>THE FEELING OF</small><b>BEING<br />THERE<span>✳</span></b><small>LIVE IS A LITTLE DIFFERENT.</small></div><div className="poster-sticker">YOUR<br/>SEAT<br/>AWAITS <span>✦</span></div><div className="poster-foot">KURSI PRESENTS <span>THE LIVE COLLECTION / 001</span></div></div></div>
      <div className="ticker" aria-hidden="true"><span>MAKE SOME MEMORIES</span><b>✳</b><span>THE BEST SEAT IS YOURS</span><b>✳</b><span>SHOW UP FOR THE GOOD STUFF</span><b>✳</b><span>MAKE SOME MEMORIES</span></div>
      <section className="events" id="events"><div className="section-heading"><div><div className="eyebrow">THE LINEUP <span> / 01</span></div><h2>Find your next <em>favorite.</em></h2><p>Good stories start with a ticket. Pick a show and we&apos;ll save you a seat.</p></div><span className="section-side">CURATED FOR THE<br />MEMORY MAKERS ✳</span></div>
      {error && <div role="alert" className="notice error">{error} <button onClick={() => { setLoading(true); void loadEvents(); }}>Try again</button></div>}
      {loading ? <div className="empty">Finding the good stuff...</div> : events.length === 0 ? <div className="empty">No events on sale right now. Check back soon.</div> : <div className="event-grid">{events.map((item, i) => <button key={item.id} className={`event-card theme-${i % 3}`} onClick={() => chooseEvent(item)}><div className="event-art"><span className="event-label">KURSI PRESENTS</span><span className="event-art-title">{item.name}</span><span className="event-art-bottom">A MOMENT WORTH KEEPING <span>NO. {String(i + 1).padStart(2, '0')}</span></span></div><div className="event-detail"><div className="event-date">{date(item.startsAt, { day: '2-digit', month: 'short' }).toUpperCase()}</div><div><h3>{item.name}</h3><p>{item.venue} · {date(item.startsAt, { hour: 'numeric', minute: '2-digit' })}</p></div><span className="event-icon">✳</span></div></button>)}</div>}</section>
      <div className="bottom-banner"><span>THE SHOW IS BETTER WITH YOU THERE.</span><b>See you in the crowd. ✳</b></div>
    </section> : <section className="booking-page"><button className="back" onClick={leaveEvent} disabled={activeBooking}>← All events</button><div className="booking-header"><div><div className="eyebrow"><span className="spark">✳</span> LET&apos;S GET YOU IN</div><h1>{event.name}<span>.</span></h1><p>{event.venue} <span>·</span> {date(event.startsAt, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</p></div><div className="step-indicator"><span className="active">01 <b>YOUR SEATS</b></span><span className={booking ? 'active' : ''}>02 <b>CHECKOUT</b></span><span className={booking?.status === 'CONFIRMED' ? 'active' : ''}>03 <b>YOU&apos;RE IN</b></span></div></div>
      {error && <div role="alert" className="notice error">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
      {seatNotice && <div role="status" className="notice seat-notice">{seatNotice}<button onClick={() => setSeatNotice('')}>Dismiss</button></div>}
      {!token ? <div className="login-card"><div className="round-icon">✳</div><div className="eyebrow">FIRST THINGS FIRST</div><h2>What should we<br /><em>call you?</em></h2><p>Enter your name to start a private demo session. No password or payment details are needed.</p><form onSubmit={(e) => { e.preventDefault(); login(); }}><label htmlFor="name">YOUR NAME</label><div className="login-input"><input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. alex" minLength={2} maxLength={40} required /><button className="button primary" disabled={busy}>Let&apos;s go ✳</button></div></form></div> : event.highDemand && !waiting?.admissionToken && !booking ? <div className="login-card"><div className="round-icon">✳</div><div className="eyebrow">A LITTLE ANTICIPATION</div><h2>Good things are<br /><em>worth the wait.</em></h2><p>{waiting ? `You're number ${waiting.position} in line. Keep this page open; we’ll let you in when it’s your turn.` : 'This is a popular one. Join the waiting room and we’ll save your place in line.'}</p>{!waiting && <button className="button primary" disabled={busy} onClick={join}>Join the waiting room ✳</button>}</div> : <div className="booking-layout"><div className="seat-panel"><div className="panel-heading"><div><div className="eyebrow">THE BEST VIEW IS YOURS</div><h2>Pick your <em>spot.</em></h2><p>Choose up to {event.maxSeatsPerBooking} seats. Click any seat in the hall to see the view from it. Your hold countdown starts when you reserve your seats.</p></div><div className="seat-controls"><span className={`live-indicator ${liveStatus}`} role="status"><i />{liveStatus === 'live' ? 'Live seat updates' : liveStatus === 'reconnecting' ? 'Reconnecting - checking periodically' : 'Connecting to live updates'}</span><div className="view-toggle" role="group" aria-label="How to show the seats">{webgl && <button aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D hall</button>}<button aria-pressed={view === 'list'} onClick={() => setView('list')}>Seat list</button></div></div></div><div className="category-strip" aria-label="Seat categories">{categories.map(({ category, min, max }) => <div key={category} className="category-item"><strong><i style={{ background: categoryColor(category) }} />{categoryLabel(category)}</strong><span>{min === max ? money(min) : `${money(min)} - ${money(max)}`}</span></div>)}</div>{view === '3d' && webgl ? (seats.length === 0 ? <div className="hall3d hall3d-loading">Loading seats…</div> : <Hall3DBoundary onError={() => { setWebgl(false); setView('list'); }}><Hall3D seats={seats} selectedIds={selected} ownSeatIds={booking?.seats.map((seat) => seat.id) ?? []} canSelect={!booking} maxSeats={event.maxSeatsPerBooking} onToggle={toggle} formatPrice={money} /></Hall3DBoundary>) : <><div className="legend"><span><i className="legend-available"/> Available</span><span><i className="legend-selected"/> Selected</span><span><i className="legend-unavailable"/> Unavailable</span></div><div className="stage">THE STAGE <span>✳</span></div><div className="seat-map">{seats.length === 0 ? <div className="empty">Loading seats...</div> : sections.map((section) => <div className="seat-section" key={section}><div className="seat-section-head"><strong>SECTION {section}</strong><span>{money(seats.find((s) => s.section === section)?.pricePaise || 0)} / SEAT</span></div>{[...new Set(seats.filter((s) => s.section === section).map((s) => s.row))].map((row) => <div className="seat-row" key={row}><span className="row-label">{row}</span><span className="row-category">{categoryLabel(seats.find((seat) => seat.section === section && seat.row === row)?.category || 'classic')}</span><div className="seat-list">{seats.filter((s) => s.section === section && s.row === row).map((seat) => <button key={seat.id} className={`seat ${seat.state !== 'available' ? 'unavailable' : ''} ${selected.includes(seat.id) ? 'selected' : ''}`} disabled={seat.state !== 'available' || !!booking} aria-label={`${categoryLabel(seat.category || 'classic')}, section ${section}, row ${row}, seat ${seat.number}, ${seat.state}`} aria-pressed={selected.includes(seat.id)} onClick={() => toggle(seat)}>{seat.number}</button>)}</div></div>)}</div>)}</div></>}</div>
      <aside className="summary"><div className="summary-top"><div className="eyebrow">YOUR NIGHT OUT</div><h2>{booking?.status === 'CONFIRMED' ? <>You&apos;re <em>in.</em></> : <>The <em>details.</em></>}</h2></div><div className="summary-event"><div className="mini-poster">✳</div><div><strong>{event.name}</strong><p>{event.venue}</p><span>{date(event.startsAt, { day: 'numeric', month: 'short', year: 'numeric' })}</span></div></div><div className="dashed"/>{booking ? <><div className="summary-label">YOUR BOOKING <span>{booking.seats.length} SEAT{booking.seats.length === 1 ? '' : 'S'}</span></div><div className="selection-list">{booking.seats.map((seat) => <div key={seat.id}>Section {seat.section} · {seat.row}{seat.number} <strong>{money(seat.pricePaise)}</strong></div>)}</div><div className="total"><span>Total</span><strong>{money(booking.amountPaise)}</strong></div>{booking.status === 'CONFIRMED' ? <div className="confirmation"><div className="ticket-header"><span>ADMIT {booking.seats.length}</span><span>SIMULATED BOOKING</span></div><b>All yours!</b><p>Your demo booking is confirmed. We&apos;ll see you there.</p><div className="ticket-event">{event.name}<small>{event.venue}</small></div><div className="ticket-bottom"><small>BOOKING {booking.id.slice(0, 8).toUpperCase()}</small><span aria-hidden="true" className="ticket-bars" /></div></div> : <><div className="timer">◷ Hold expires in <strong>{Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</strong></div>{!order ? <button className="button primary wide" disabled={busy || remaining === 0} onClick={startPayment}>Continue to checkout ✳</button> : <><p className="demo-note">This is a simulated payment. No money will be charged.</p><button className="button primary wide" disabled={busy || remaining === 0} onClick={() => checkout('captured')}>Simulate payment ✳</button><button className="text-button" disabled={busy || remaining === 0} onClick={() => checkout('failed')}>Simulate a failed payment</button></>}{order && <button className="text-button" disabled={busy} onClick={refreshBooking}>Refresh booking status</button>}{booking.status === 'HELD' && <button className="text-button" disabled={busy} onClick={cancel}>Release my seats</button>}{remaining === 0 && <button className="text-button" onClick={() => { sessionStorage.removeItem('kursi-booking'); setBooking(null); setOrder(null); void refreshSeats(event.id); }}>Hold expired · choose again</button>}</>}</> : <><div className="summary-label">YOUR SEATS <span>{chosen.length} / {event.maxSeatsPerBooking}</span></div>{chosen.length ? <div className="selection-list">{chosen.map((seat) => <div key={seat.id}>Section {seat.section} · {seat.row}{seat.number}<strong>{money(seat.pricePaise)}</strong></div>)}</div> : <div className="no-selection"><span>✳</span><p>No seats picked yet.<br />The best ones are waiting.</p></div>}<div className="total"><span>Total</span><strong>{money(total)}</strong></div><button className="button primary wide" disabled={busy || !chosen.length || event.status !== 'on_sale'} onClick={hold}>Hold my seats ✳</button><p className="fine-print">Seats are reserved only after you confirm your selection.</p></>}</aside></div>}
    </section>}
    <footer><span className="footer-logo">kursi<span>.</span></span><p>Made for the moments that move you.</p><span>A BOOKING SYSTEM DEMO · NO REAL PAYMENTS</span></footer>
  </main>;
}
