'use client';

import dynamic from 'next/dynamic';
import { Component, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { categoryColor, categoryLabel } from '../components/hall/seat-category';
import { AccountPage, type AccountMode, type AccountValues } from '../components/site/AccountPage';
import { Dashboard } from '../components/site/Dashboard';
import { type Availability, Landing } from '../components/site/Landing';
import { Ticket } from '../components/site/Ticket';
import { HoldTimer } from '../components/site/HoldTimer';
import { SeatGrid } from '../components/seats/SeatGrid';
import { PartyBar } from '../components/party/PartyBar';
import { newPartyId, partyLink, useParty } from '../components/party/useParty';
import { jumpTo, SmoothScroll } from '../components/site/SmoothScroll';
import type { DemoChoice } from '../components/site/BookingFlow';
import { clearBrowserSteps, useBrowserStep } from '../components/site/useBrowserStep';
import { play } from '../components/sound/sound';
import { SoundToggle } from '../components/sound/SoundToggle';

// Three.js needs the browser (WebGL), and it is the heaviest part of the app:
// load it only on the booking page and never during the server render.
const Hall3D = dynamic(() => import('../components/hall/Hall3D'), {
  ssr: false,
  loading: () => <div className="hall3d hall3d-loading">Setting the stageâ€¦</div>,
});

function VisibleHall({ children, onUnavailable }: { children: ReactNode; onUnavailable: () => void }) {
  const placeholder = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const open = () => { if (supportsWebGL()) setVisible(true); else onUnavailable(); };
    if (!placeholder.current || !window.IntersectionObserver) { open(); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { observer.disconnect(); open(); }
    });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [onUnavailable]);
  return visible ? children : <div ref={placeholder} className="hall3d hall3d-loading">3D auditorium</div>;
}

function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!context;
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
type DashboardBooking = Booking & { eventName: string; venue: string; startsAt: string };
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
  const [page, setPage] = useState<'home' | 'login' | 'signup' | 'dashboard'>('home');
  const [pendingScreening, setPendingScreening] = useState<{ item: Event; choice: DemoChoice } | null>(null);
  const [justConfirmed, setJustConfirmed] = useState(false);
  // A seat number clicked on the ticket or the held list: the hall opens that seat.
  const [hallSeat, setHallSeat] = useState<{ id: string; at: number } | null>(null);
  const showSeatInHall = (seat: { id: string }) => {
    if (webgl) setView('3d');
    setHallSeat({ id: seat.id, at: Date.now() });
  };
  const [history, setHistory] = useState<DashboardBooking[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [events, setEvents] = useState<Event[]>([]);
  const [availability, setAvailability] = useState<Record<string, Availability>>({});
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
  // Booking together: the party you are in (for one show), and the seat you
  // are looking at, which the party sees live.
  const [party, setParty] = useState<{ id: string; eventId: string } | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const showSeatList = useCallback(() => { setWebgl(false); setView('list'); }, []);
  const holdKey = useRef('');
  const paymentKey = useRef('');
  const checkoutKey = useRef('');
  const restored = useRef(false);
  const seatRequest = useRef(0);
  const currentEventId = useRef('');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useBrowserStep('page', `${page}:${event?.id ?? ''}`, { page, event }, value => {
    setPage(value.page); setEvent(value.event); setError(''); setSeatNotice('');
  });

  const loadEvents = useCallback(async () => {
    try { const data = await api<{ events: Event[] }>('/events'); setEvents(data.events); setError(''); }
    catch { setError('Could not reach the booking service. Check that the API is running and try again.'); }
    finally { setLoading(false); }
  }, []);
  // Seats free per show, for the show list. Refreshed whenever you come back
  // to the list, so it reflects bookings made in the meantime.
  useEffect(() => {
    if (event || page !== 'home' || !events.length) return;
    let current = true;
    void Promise.all(events.map(async (item) => {
      const data = await api<{ seats: Seat[] }>(`/events/${item.id}/seats`);
      return [item.id, { free: data.seats.filter((seat) => seat.state === 'available').length, total: data.seats.length }] as const;
    })).then((entries) => { if (current) setAvailability(Object.fromEntries(entries)); }).catch(() => {});
    return () => { current = false; };
  }, [events, event, page]);
  useEffect(() => { void loadEvents(); const saved = localStorage.getItem('kursi-session') || sessionStorage.getItem('kursi-session'); if (saved) { try { const session = JSON.parse(saved) as { token: string; name: string }; setToken(session.token); setDisplayName(session.name); } catch { localStorage.removeItem('kursi-session'); sessionStorage.removeItem('kursi-session'); } } }, [loadEvents]);
  useEffect(() => {
    if (!token || !events.length || restored.current) return;
    restored.current = true;
    const saved = sessionStorage.getItem('kursi-booking');
    if (!saved) return;
    try {
      const reference = JSON.parse(saved) as { id: string; eventId: string };
      void Promise.all([api<Booking>(`/bookings/${reference.id}`, { headers: { authorization: `Bearer ${token}` } }), events.find((item) => item.id === reference.eventId) ?? api<Event>(`/events/${reference.eventId}`)])
        .then(([value, selectedEvent]) => { if (['HELD', 'PAYMENT_PENDING', 'CONFIRMED'].includes(value.status)) { setRemaining(Math.max(0, Math.ceil((Date.parse(value.expiresAt) - Date.now()) / 1000))); setEvent(selectedEvent); setBooking(value); } else sessionStorage.removeItem('kursi-booking'); })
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
  const partyHere = party && event?.id === party.eventId ? party : null;
  // What the party sees of you: your picks, or once held, your booked seats.
  const sharedPicks = useMemo(() => booking ? booking.seats.map((seat) => seat.id) : selected, [booking, selected]);
  const partyRoom = useParty({ eventId: partyHere?.eventId ?? null, partyId: partyHere?.id ?? null, token, picks: sharedPicks, looking });
  // A soft chime when a friend joins the party (not for people already there when you arrive).
  const friendCount = useRef(-1); // -1: no live snapshot seen yet
  useEffect(() => {
    if (partyRoom.status !== 'live') { if (!partyRoom.active) friendCount.current = -1; return; }
    const count = partyRoom.others.length;
    if (friendCount.current >= 0 && count > friendCount.current) play('join');
    friendCount.current = count;
  }, [partyRoom.others.length, partyRoom.status, partyRoom.active]);
  // Opened from an invite link (?show=…&party=…): open that show and join.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const show = params.get('show');
    const id = params.get('party');
    if (!show || !id || !/^[\w-]{1,64}$/.test(show) || !/^[A-Za-z0-9_-]{16,40}$/.test(id)) return; // the API checks both properly
    setParty({ id, eventId: show });
    api<Event>(`/events/${show}`)
      .then((item) => { chooseEvent(item); setParty({ id, eventId: show }); })
      .catch(() => { setParty(null); setError('That invite link is for a show that is no longer available.'); });
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const startParty = () => {
    if (!event) return;
    const id = newPartyId();
    setParty({ id, eventId: event.id });
    window.history.replaceState(window.history.state, '', `?show=${event.id}&party=${id}`);
  };
  const leaveParty = () => {
    setParty(null);
    if (window.location.search) window.history.replaceState(window.history.state, '', window.location.pathname);
  };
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
  // Errors propagate (with the API's code) to the account form, which shows
  // them next to the fields. On success you go back to where you were: the
  // show you were booking, or the home page.
  const accountSubmit = async (mode: AccountMode, values: AccountValues) => {
    const data = await api<{ token: string; user: { name: string } }>(`/auth/${mode}`, {
      method: 'POST',
      body: JSON.stringify(mode === 'signup' ? values : { email: values.email, password: values.password }),
    });
    sessionStorage.removeItem('kursi-session');
    localStorage.setItem('kursi-session', JSON.stringify({ token: data.token, name: data.user.name }));
    setToken(data.token); setDisplayName(data.user.name); setError(''); setPage('home'); restored.current = false;
    if (pendingScreening) {
      try { await prepareScreening(pendingScreening.item, pendingScreening.choice, data.token); }
      catch { setError('Signed in, but the demo screening could not be opened. Please choose a time again.'); }
      finally { setPendingScreening(null); }
    }
    jumpTo(0);
  };
  const resumeBooking = (item: { id: string; eventId: string }) => run(async () => {
    const selectedEvent = events.find(event => event.id === item.eventId) ?? await api<Event>(`/events/${item.eventId}`);
    const current = await api<Booking>(`/bookings/${item.id}`, { headers: { authorization: `Bearer ${token}` } });
    sessionStorage.setItem('kursi-booking', JSON.stringify({ id: current.id, eventId: current.eventId }));
    setEvent(selectedEvent); setBooking(current); setOrder(null); setPage('home');
  });
  useEffect(() => {
    if (page !== 'dashboard' || !token) return;
    let current = true;
    setHistoryLoading(true); setError('');
    api<{ bookings: DashboardBooking[] }>('/bookings', { headers: { authorization: `Bearer ${token}` } })
      .then(result => { if (current) setHistory(result.bookings); })
      .catch(err => { if (current) setError(err.message); })
      .finally(() => { if (current) setHistoryLoading(false); });
    return () => { current = false; };
  }, [page, token]);
  const chooseEvent = (item: Event) => { setJustConfirmed(false); setEvent(item); setSeats([]); setSelected([]); setSeatNotice(''); setWaiting(null); setBooking(null); setOrder(null); setError(''); holdKey.current = ''; paymentKey.current = ''; checkoutKey.current = ''; };
  const prepareScreening = async (item: Event, choice: DemoChoice, accessToken: string) => {
    const screening = await api<{ eventId: string }>('/cinemas/demo-screening', { method: 'POST', headers: { authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ eventId: item.id, placeId: choice.cinema.id, city: choice.cinema.city, language: choice.language, format: choice.format, showtime: choice.showtime }) });
    const selected = await api<Event>(`/events/${screening.eventId}`); chooseEvent(selected); jumpTo(0);
  };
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
    // Only a confirmation that happens now prints the ticket; reopening a
    // confirmed booking later just shows it.
    if (updated.status === 'CONFIRMED') setJustConfirmed(true);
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
  const pickGroup = (ids: string[]) => {
    if (!event || booking || ids.length > event.maxSeatsPerBooking) return;
    if (!ids.every(id => seats.some(seat => seat.id === id && seat.state === 'available'))) return;
    holdKey.current = '';
    play('pick');
    setSelected(ids);
  };
  const toggle = (seat: Seat) => {
    const friend = partyRoom.others.find((member) => member.picks.includes(seat.id));
    if (friend && !selected.includes(seat.id)) { play('blocked'); setSeatNotice(`${friend.name} has chosen ${seat.row}${seat.number}. Pick a seat next to them instead.`); return; }
    if (seat.state !== 'available' || booking) { play('blocked'); return; }
    const limit = event?.maxSeatsPerBooking || 6;
    play(selected.includes(seat.id) ? 'unpick' : selected.length < limit ? 'pick' : 'blocked');
    setSelected((current) => current.includes(seat.id) ? current.filter((id) => id !== seat.id) : current.length < limit ? [...current, seat.id] : current); holdKey.current = ''; };
  const activeBooking = !!booking && ['HELD', 'PAYMENT_PENDING'].includes(booking.status) && remaining > 0;
  const leaveEvent = () => { if (activeBooking) return; leaveParty(); clearBrowserSteps('movie', 'screening'); sessionStorage.removeItem('kursi-booking'); setEvent(null); setBooking(null); setOrder(null); };

  const step = booking?.status === 'CONFIRMED' ? 3 : booking ? 2 : 1;
  const showList = () => { leaveEvent(); setPendingScreening(null); setPage('home'); setError(''); requestAnimationFrame(() => { const shows = document.getElementById('shows'); if (shows) jumpTo(shows.getBoundingClientRect().top + window.scrollY); }); };
  return <main className={`shell page-${event && page === 'home' ? 'booking' : page}`}>
    <SmoothScroll />
    <header className="topbar">
      <button className="wordmark" onClick={() => { leaveEvent(); setPage('home'); jumpTo(0); }} disabled={activeBooking} aria-label="Kursi home"><img src="/kursi-mark.svg" alt="" className="brand-mark" />kursi<span className="brand-dot" aria-hidden="true">.</span></button>
      <nav className="top-actions" aria-label="Account">
        <SoundToggle />
        <button className="nav-link" disabled={activeBooking} onClick={showList}>Shows</button>
        {token ? <><button className="nav-link" aria-current={page === 'dashboard' ? 'page' : undefined} disabled={activeBooking} onClick={() => { setPage('dashboard'); setError(''); }}>My bookings</button><button className="nav-link" disabled={activeBooking} onClick={() => { clearBrowserSteps('movie', 'screening'); localStorage.removeItem('kursi-session'); sessionStorage.removeItem('kursi-session'); sessionStorage.removeItem('kursi-booking'); setToken(''); setDisplayName(''); setBooking(null); setEvent(null); setHistory([]); setPage('home'); restored.current = false; }}>Sign out</button></>
          : <><button className="nav-link" aria-current={page === 'login' ? 'page' : undefined} onClick={() => { setPage('login'); setError(''); }}>Log in</button><button className="btn btn-outline nav-signup" onClick={() => { setPage('signup'); setError(''); }}>Create account</button></>}
      </nav>
    </header>
    {page === 'login' || page === 'signup' ? (
      <>{pendingScreening && <p className="booking-signin-notice" role="status">Log in or create an account to continue to your selected seats.</p>}<AccountPage mode={page} onModeChange={(mode) => setPage(mode)} onSubmit={accountSubmit} onBack={showList} /></>
    ) : page === 'dashboard' ? (
      <Dashboard name={displayName} bookings={history} loading={historyLoading} error={error} busy={busy} onOpen={resumeBooking} onFindShow={showList} />
    ) : !event ? (
      <Landing shows={events} availability={availability} loading={loading} error={error} onRetry={() => { setLoading(true); void loadEvents(); }} onChoose={async (item, choice) => {
        if (!token) { setPendingScreening({ item: item as Event, choice }); setPage('login'); jumpTo(0); return; }
        try {
          await prepareScreening(item as Event, choice, token);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            localStorage.removeItem('kursi-session'); sessionStorage.removeItem('kursi-session');
            setToken(''); setDisplayName(''); restored.current = false;
            setPendingScreening({ item: item as Event, choice }); setPage('login'); jumpTo(0); return;
          }
          throw err;
        }
      }} />
    ) : (
      <section className="booking-page" aria-labelledby="booking-title">
        <button className="back" onClick={leaveEvent} disabled={activeBooking}>Back to shows</button>
        <header className="booking-header">
          <div>
            <h1 id="booking-title">{event.name}</h1>
            <p>{event.venue}, {date(event.startsAt, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</p>
          </div>
          <ol className="steps" aria-label="Booking steps">
            {['Choose seats', 'Pay', 'Done'].map((label, i) => (
              <li key={label} className={i + 1 < step ? 'is-done' : i + 1 === step ? 'is-current' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
                <span aria-hidden="true">{i + 1}</span>{label}
              </li>
            ))}
          </ol>
        </header>
        {error && <div role="alert" className="notice error">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
        {seatNotice && <div role="status" className="notice seat-notice">{seatNotice}<button onClick={() => setSeatNotice('')}>Dismiss</button></div>}

        {!token ? (
          <div className="gate">
            <h2>What should we call you?</h2>
            <p>Your name goes on the booking. This is a demo, so there&apos;s no password and no real payment.</p>
            <form onSubmit={(e) => { e.preventDefault(); login(); }}>
              <label htmlFor="name">Your name</label>
              <div className="login-input">
                <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. alex" minLength={2} maxLength={40} required autoComplete="name" />
                <button className="btn btn-brass" disabled={busy}>Start booking</button>
              </div>
            </form>
            <p className="gate-alt">Have an account? <button className="link-button" onClick={() => { setPage('login'); setError(''); }}>Log in</button> and this show stays open.</p>
          </div>
        ) : event.highDemand && !waiting?.admissionToken && !booking ? (
          <div className="gate">
            <h2>{waiting ? `You're number ${waiting.position} in the queue` : 'This show is popular'}</h2>
            <p>{waiting ? 'Keep this page open. When itâ€™s your turn, the seat map opens here by itself.' : 'Join the queue and youâ€™ll choose seats when itâ€™s your turn. Your place is kept while this page stays open.'}</p>
            {!waiting && <button className="btn btn-brass" disabled={busy} onClick={join}>Join the queue</button>}
          </div>
        ) : (
          <div className="booking-layout">
            <div className="seat-panel">
              <div className="panel-heading">
                <div>
                  <h2>Choose your seats</h2>
                  <p>Pick up to {event.maxSeatsPerBooking} seats. Click any seat in the hall to see the screen from it. Nothing is held until you press Hold these seats.</p>
                </div>
                <div className="seat-controls">
                  <span className={`live-indicator ${liveStatus}`} role="status"><i />{liveStatus === 'live' ? 'Live seat updates' : liveStatus === 'reconnecting' ? 'Reconnecting, checking every few seconds' : 'Connecting to live updates'}</span>
                  <div className="view-toggle" role="group" aria-label="How to show the seats">
                    {webgl && <button aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D hall</button>}
                    <button aria-pressed={view === 'list'} onClick={() => setView('list')}>Seat list</button>
                  </div>
                </div>
              </div>
              <PartyBar active={!!partyHere} status={partyRoom.status} members={partyRoom.members} selfId={partyRoom.self?.id ?? null}
                onStart={startParty} onLeave={leaveParty} link={partyHere ? partyLink(partyHere.eventId, partyHere.id) : null} />
              <div className="category-strip" aria-label="Seat categories">
                {categories.map(({ category, min, max }) => (
                  <div key={category} className="category-item"><strong><i style={{ background: categoryColor(category) }} />{categoryLabel(category)}</strong><span>{min === max ? money(min) : `${money(min)} to ${money(max)}`}</span></div>
                ))}
              </div>
              {view === '3d' && webgl ? (
                seats.length === 0 ? <div className="hall3d hall3d-loading">Loading seatsâ€¦</div> : (
                  <VisibleHall key={event.id} onUnavailable={showSeatList}>
                    <Hall3DBoundary onError={showSeatList}>
                      <Hall3D seats={seats} selectedIds={selected} ownSeatIds={booking?.seats.map((seat) => seat.id) ?? []} canSelect={!booking} maxSeats={event.maxSeatsPerBooking} onToggle={toggle} onGroup={pickGroup} formatPrice={money} showSeat={hallSeat} party={partyRoom.others} onLook={setLooking} />
                    </Hall3DBoundary>
                  </VisibleHall>
                )
              ) : (
                <>
                  <div className="legend"><span><i className="legend-available" /> Available</span><span><i className="legend-selected" /> Chosen</span><span><i className="legend-unavailable" /> Taken</span></div>
                  <div className="stage" aria-hidden="true">Screen</div>
                  <SeatGrid seats={seats} selectedIds={selected} ownIds={booking?.seats.map((seat) => seat.id) ?? []} canSelect={!booking} maxSeats={event.maxSeatsPerBooking} onToggle={toggle} formatPrice={money} party={partyRoom.others} onLook={setLooking} />
                </>
              )}
            </div>

            <aside className="summary" aria-label="Your booking">
              {booking?.status === 'CONFIRMED' ? (
                <>
                  <h2>You&apos;re booked</h2>
                  <p className="summary-lead">Your seats are confirmed. This is a demo, so no money was taken.</p>
                  <Ticket ticket={{ ...booking, eventName: event.name, venue: event.venue, startsAt: event.startsAt }} printing={justConfirmed} onSeat={webgl ? showSeatInHall : undefined} />
                  {webgl && <p className="summary-hint">Tap a seat number to see your view in the hall.</p>}
                  <button className="btn btn-outline wide summary-more" onClick={() => { setPage('dashboard'); setError(''); }}>See all my tickets</button>
                </>
              ) : (
                <>
                  <h2>{booking ? (remaining > 0 ? 'Your seats are held' : 'Your hold ended') : 'Your seats'}</h2>
                  <div className="summary-event">
                    <div className="mini-poster" aria-hidden="true" />
                    <div><strong>{event.name}</strong><p>{event.venue}</p><span>{date(event.startsAt, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></div>
                  </div>
                  <div className="dashed" />
                  {booking ? (
                    <>
                      <div className="summary-label">Held seats <span>{booking.seats.length}</span></div>
                      <div className="selection-list">{booking.seats.map((seat) => <div key={seat.id}>
                        {webgl ? <button type="button" className="ticket-seat" onClick={() => showSeatInHall(seat)} aria-label={`Show section ${seat.section}, row ${seat.row}, seat ${seat.number} in the hall`}>Section {seat.section}, {seat.row}{seat.number}</button> : <>Section {seat.section}, {seat.row}{seat.number}</>}
                        <strong>{money(seat.pricePaise)}</strong></div>)}</div>
                      <div className="total"><span>Total</span><strong>{money(booking.amountPaise)}</strong></div>
                      {remaining > 0 ? (
                        <>
                          <HoldTimer remaining={remaining} expiresAt={booking.expiresAt} />
                          {!order ? (
                            <button className="btn btn-brass wide" disabled={busy} onClick={startPayment}>Continue to payment</button>
                          ) : (
                            <>
                              <p className="demo-note">This is a pretend payment. No money is taken.</p>
                              <button className="btn btn-brass wide" disabled={busy} onClick={() => checkout('captured')}>Pay {money(booking.amountPaise)}</button>
                              <button className="text-button" disabled={busy} onClick={() => checkout('failed')}>Try a failed payment</button>
                            </>
                          )}
                          {order && <button className="text-button" disabled={busy} onClick={refreshBooking}>Check payment status</button>}
                          {booking.status === 'HELD' && <button className="text-button" disabled={busy} onClick={cancel}>Release these seats</button>}
                        </>
                      ) : (
                        <>
                          <p className="summary-lead">These seats are back on sale. Choose again to book.</p>
                          <button className="btn btn-brass wide" onClick={() => { sessionStorage.removeItem('kursi-booking'); setBooking(null); setOrder(null); void refreshSeats(event.id); }}>Choose seats again</button>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="summary-label">Chosen <span>{chosen.length} of {event.maxSeatsPerBooking}</span></div>
                      {chosen.length ? (
                        <div className="selection-list">{chosen.map((seat) => <div key={seat.id}>Section {seat.section}, {seat.row}{seat.number}<strong>{money(seat.pricePaise)}</strong></div>)}</div>
                      ) : (
                        <p className="no-selection">No seats chosen yet. Click a seat in the hall to see its view, then choose it.</p>
                      )}
                      <div className="total"><span>Total</span><strong>{money(total)}</strong></div>
                      <button className="btn btn-brass wide" disabled={busy || !chosen.length || event.status !== 'on_sale'} onClick={hold}>Hold these seats</button>
                      <p className="fine-print">Held seats are kept for you while you pay. Nobody else can take them.</p>
                    </>
                  )}
                </>
              )}
            </aside>
          </div>
        )}
      </section>
    )}
    <footer className="site-footer"><span className="footer-logo"><img src="/kursi-mark.svg" alt="" className="brand-mark" />kursi<span className="brand-dot" aria-hidden="true">.</span></span><p>Kursi is a demo booking system. Payments are simulated and no money is taken.</p><a className="footer-link" href="/how-its-built">How it&rsquo;s built</a></footer>
  </main>;
}
