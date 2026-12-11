'use client';

import { Ticket, type TicketData } from './Ticket';

export type DashboardItem = TicketData & { eventId: string; expiresAt: string };

const ACTIVE = new Set(['CONFIRMED', 'HELD', 'PAYMENT_PENDING']);

/** Your tickets: what's coming up first, then everything that's over. */
export function Dashboard({ name, bookings, loading, error, busy, onOpen, onFindShow }: {
  name: string;
  bookings: DashboardItem[];
  loading: boolean;
  error: string;
  busy: boolean;
  onOpen: (item: DashboardItem) => void;
  onFindShow: () => void;
}) {
  const now = Date.now();
  const upcoming = bookings.filter((item) => ACTIVE.has(item.status) && Date.parse(item.startsAt) > now)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const past = bookings.filter((item) => !upcoming.includes(item));
  const held = upcoming.filter((item) => item.status !== 'CONFIRMED').length;

  const action = (item: DashboardItem) => {
    if (!ACTIVE.has(item.status)) return undefined;
    const label = item.status === 'CONFIRMED' ? 'Open booking' : 'Finish booking';
    return <button className={`btn ${item.status === 'CONFIRMED' ? 'btn-outline' : 'btn-brass'} ticket-action`} disabled={busy} onClick={() => onOpen(item)}>{label}</button>;
  };

  return (
    <section className="dashboard" aria-labelledby="dashboard-title">
      <header className="dashboard-head">
        <div>
          <h1 id="dashboard-title">Your tickets</h1>
          <p>Signed in as {name}.{held > 0 && ` ${held === 1 ? 'One booking is' : `${held} bookings are`} waiting for payment.`}</p>
        </div>
        <button className="btn btn-brass" onClick={onFindShow}>Find a show</button>
      </header>

      {error && <div role="alert" className="notice error">{error}</div>}

      {loading ? (
        <div className="ticket-list" aria-busy="true" aria-label="Loading your tickets">
          <div className="ticket-placeholder" /><div className="ticket-placeholder" />
        </div>
      ) : bookings.length === 0 ? (
        <div className="dashboard-empty">
          <h2>No tickets yet</h2>
          <p>When you book seats, your tickets show up here, with the seats, the time and a reference to show at the door.</p>
          <button className="btn btn-brass" onClick={onFindShow}>Find a show</button>
        </div>
      ) : (
        <>
          <section className="ticket-group" aria-labelledby="upcoming-title">
            <h2 id="upcoming-title">Coming up <span>{upcoming.length}</span></h2>
            {upcoming.length ? (
              <div className="ticket-list">{upcoming.map((item) => <Ticket key={item.id} ticket={item} action={action(item)} tearable />)}</div>
            ) : (
              <p className="ticket-none">Nothing booked ahead. <button className="link-button" onClick={onFindShow}>See what&apos;s showing</button></p>
            )}
          </section>
          {past.length > 0 && (
            <section className="ticket-group is-past" aria-labelledby="past-title">
              <h2 id="past-title">Past and released <span>{past.length}</span></h2>
              <div className="ticket-list">{past.map((item) => <Ticket key={item.id} ticket={item} action={action(item)} tearable />)}</div>
            </section>
          )}
        </>
      )}
    </section>
  );
}
