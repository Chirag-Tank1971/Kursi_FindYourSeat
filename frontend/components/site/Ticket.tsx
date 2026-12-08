import type { ReactNode } from 'react';

export type TicketSeat = { id: string; section: string; row: string; number: number };
export type TicketData = {
  id: string;
  status: string;
  amountPaise: number;
  seats: TicketSeat[];
  eventName: string;
  venue: string;
  startsAt: string;
};

const STATUS: Record<string, { label: string; tone: 'ok' | 'wait' | 'off' }> = {
  CONFIRMED: { label: 'Confirmed', tone: 'ok' },
  HELD: { label: 'Held, waiting for payment', tone: 'wait' },
  PAYMENT_PENDING: { label: 'Payment in progress', tone: 'wait' },
  EXPIRED: { label: 'Hold ended', tone: 'off' },
  CANCELLED: { label: 'Released', tone: 'off' },
  REFUND_PENDING: { label: 'Refund on its way', tone: 'off' },
  REFUNDED: { label: 'Refunded', tone: 'off' },
};

export function ticketStatus(status: string) {
  return STATUS[status] ?? { label: status.charAt(0) + status.slice(1).toLowerCase().replaceAll('_', ' '), tone: 'off' as const };
}

const format = (value: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', options).format(new Date(value));
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);

/** Seats grouped by section and row: "Section A, row F: 11, 12". */
function seatLines(seats: TicketSeat[]) {
  const groups = new Map<string, TicketSeat[]>();
  for (const seat of seats) {
    const key = `Section ${seat.section}, row ${seat.row}`;
    groups.set(key, [...(groups.get(key) ?? []), seat]);
  }
  return [...groups].map(([key, list]) => ({ key, seats: list.sort((a, b) => a.number - b.number) }));
}

/**
 * A cinema ticket: the show on the left, a perforated stub on the right with
 * the count, price and reference. Narrow containers stack the stub below.
 */
export function Ticket({ ticket, action, printing = false, onSeat }: {
  ticket: TicketData;
  action?: ReactNode;
  printing?: boolean;
  /** When given, each seat number becomes a button that shows that seat. */
  onSeat?: (seat: TicketSeat) => void;
}) {
  const status = ticketStatus(ticket.status);
  return (
    <article className={`ticket tone-${status.tone}${printing ? ' is-printing' : ''}`} aria-label={`${ticket.eventName}, ${status.label}`}>
      <div className="ticket-body">
      <div className="ticket-main">
        <p className="ticket-status"><i aria-hidden="true" />{status.label}</p>
        <h3>{ticket.eventName}</h3>
        <dl className="ticket-facts">
          <div><dt>Date</dt><dd>{format(ticket.startsAt, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</dd></div>
          <div><dt>Time</dt><dd>{format(ticket.startsAt, { hour: 'numeric', minute: '2-digit' })}</dd></div>
          <div><dt>Venue</dt><dd>{ticket.venue}</dd></div>
        </dl>
        <ul className="ticket-seats" aria-label="Seats">
          {seatLines(ticket.seats).map(({ key, seats }) => (
            <li key={key}>
              {key}:{' '}
              {seats.map((seat, i) => (
                <span key={seat.id}>
                  {i > 0 && ', '}
                  {onSeat ? (
                    <button type="button" className="ticket-seat" onClick={() => onSeat(seat)} aria-label={`Show section ${seat.section}, row ${seat.row}, seat ${seat.number} in the hall`}>
                      {seat.number}
                    </button>
                  ) : seat.number}
                </span>
              ))}
            </li>
          ))}
        </ul>
      </div>
      <div className="ticket-stub">
        <span className="ticket-admit">Admit {ticket.seats.length}</span>
        <strong className="ticket-price">{money(ticket.amountPaise)}</strong>
        <span className="ticket-ref">Ref {ticket.id.slice(0, 8).toUpperCase()}</span>
        <span className="ticket-code" aria-hidden="true" />
        {action}
      </div>
      </div>
    </article>
  );
}
