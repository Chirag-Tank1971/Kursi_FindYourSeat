import { AppError } from '../../http/errors';

/** Client-facing booking errors. All are expected outcomes, not bugs. */
export const BookingErrors = {
  eventNotFound: () => new AppError(404, 'EVENT_NOT_FOUND', 'Event not found'),
  saleNotOpen: () => new AppError(409, 'SALE_NOT_OPEN', 'Tickets for this event are not on sale'),
  tooManySeats: (max: number) =>
    new AppError(400, 'TOO_MANY_SEATS', `You can hold at most ${max} seats per booking`),
  invalidSeats: (seatIds: string[]) =>
    new AppError(400, 'INVALID_SEATS', 'Some seats do not exist for this event', { seatIds }),
  seatUnavailable: (seatIds: string[]) =>
    new AppError(409, 'SEAT_UNAVAILABLE', 'Some of the selected seats are no longer available', {
      seatIds,
    }),
  // Lock wait exceeded lock_timeout: the seat is being fought over right now.
  seatBusy: () =>
    new AppError(
      409,
      'SEAT_BUSY',
      'These seats are being booked right now, try again shortly',
      undefined,
      true,
    ),
  activeBookingExists: () =>
    new AppError(
      409,
      'ACTIVE_BOOKING_EXISTS',
      'You already have a booking in progress for this event. Finish or cancel it first.',
    ),
  bookingNotFound: () => new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found'),
  invalidState: (status: string) =>
    new AppError(409, 'INVALID_BOOKING_STATE', `This action is not allowed while ${status}`),
};
