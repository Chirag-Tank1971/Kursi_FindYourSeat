import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

// Deliberately require a separate, disposable database. The HTTP address alone
// cannot tell us whether the API is connected to a shared or hosted database.
const base = __ENV.BASE_URL;
const eventId = __ENV.EVENT_ID;
const runId = __ENV.RUN_ID;
const scenario = __ENV.SCENARIO || 'rush';
if (__ENV.CONFIRM_ISOLATED_DATABASE !== 'YES' || !base || !eventId || !/^[A-Za-z0-9_-]{1,12}$/.test(runId || '')) {
  throw new Error('Set BASE_URL, EVENT_ID, RUN_ID (1-12 safe characters), and CONFIRM_ISOLATED_DATABASE=YES for a disposable database');
}
if (!['rush', 'hot'].includes(scenario)) throw new Error('SCENARIO must be rush or hot');

export const options = {
  vus: Number(__ENV.VUS || 100),
  duration: __ENV.DURATION || '30s',
  thresholds: { http_req_failed: ['rate<0.01'], 'http_req_duration{name:hold}': ['p(95)<3000'] },
};

// Seat contention and validation conflicts are expected outcomes, not HTTP failures.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409, 429));
let token;
const holdSuccess = new Counter('holds_success');
const holdConflict = new Counter('holds_conflict');
const holdThrottled = new Counter('holds_throttled');
const holdError = new Counter('holds_error');

export function setup() {
  const response = http.get(`${base}/events/${eventId}/seats`, { tags: { name: 'seat-map' } });
  if (response.status !== 200) throw new Error(`Seat map failed: HTTP ${response.status}`);
  const seats = response.json('seats').filter((seat) => seat.state === 'available').map((seat) => seat.id);
  if (!seats.length) throw new Error('No available seats in the disposable event');
  return { seats: scenario === 'hot' ? seats.slice(0, 10) : seats.slice(0, 200) };
}

export default function (data) {
  if (!token) {
    const login = http.post(`${base}/auth/dev-login`, JSON.stringify({ name: `load-${runId}-${__VU}` }), {
      headers: { 'content-type': 'application/json' }, tags: { name: 'dev-login' },
    });
    if (!check(login, { 'login succeeded': (r) => r.status === 200 })) return;
    token = login.json('token');
  }
  const seatId = data.seats[Math.floor(Math.random() * data.seats.length)];
  const response = http.post(`${base}/bookings`, JSON.stringify({ eventId, seatIds: [seatId] }), {
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`,
      'idempotency-key': `${runId}-${__VU}-${__ITER}` }, tags: { name: 'hold' },
  });
  if (response.status === 201) holdSuccess.add(1);
  else if (response.status === 409) holdConflict.add(1);
  else if (response.status === 429) holdThrottled.add(1);
  else holdError.add(1);
  check(response, { 'hold returned an expected status': (r) => [201, 409, 429].includes(r.status) });
  sleep(0.1);
}
