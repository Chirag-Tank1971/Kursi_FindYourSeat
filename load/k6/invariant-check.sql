-- Run only against the same isolated database and schema used for the test.
-- Each query must return zero rows; investigate any returned row.
SELECT event_id, seat_id, count(*) AS active_rows
FROM booking_seats WHERE status = 'active'
GROUP BY event_id, seat_id HAVING count(*) > 1;

SELECT p.id, p.status, b.status AS booking_status
FROM payments p JOIN payment_orders o ON o.id = p.order_id JOIN bookings b ON b.id = o.booking_id
WHERE p.status IN ('CAPTURED', 'REFUND_PENDING') AND b.status <> 'CONFIRMED'
  AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.payment_id = p.id);
