import express from 'express';
import request from 'supertest';
import { cinemasRouter } from '../../src/http/routes/cinemas';
import { DEMO_EVENT_ID, seed } from '../../src/scripts/seed';
import { createTestDeps, resetDatabase, type TestDeps } from '../helpers/deps';

describe('cinema demo screenings', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps();
  });
  beforeEach(async () => {
    await resetDatabase(deps.db);
    await seed(deps.db);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => deps.close());
  it('creates independent seats per cinema and reuses the same screening', async () => {
    jest.spyOn(global, 'fetch').mockImplementation((url) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            id: (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url)
              .split('/')
              .pop(),
            types: ['movie_theater'],
          }),
      } as Response),
    );
    const app = express().use(express.json()).use(cinemasRouter('secret', deps.db));
    const showtime = new Date(Date.now() + 86400000).toISOString();
    const make = (placeId: string) =>
      request(app).post('/cinemas/demo-screening').send({
        eventId: DEMO_EVENT_ID,
        placeId,
        city: 'Mumbai',
        language: 'Hindi',
        format: '2D',
        showtime,
      });
    const first = await make('place_a');
    const again = await make('place_a');
    const second = await make('place_b');
    const later = await request(app)
      .post('/cinemas/demo-screening')
      .send({
        eventId: DEMO_EVENT_ID,
        placeId: 'place_a',
        city: 'Mumbai',
        language: 'Hindi',
        format: '2D',
        showtime: new Date(Date.now() + 2 * 86400000).toISOString(),
      });
    const alternate = await request(app)
      .post('/cinemas/demo-screening')
      .send({
        eventId: DEMO_EVENT_ID,
        placeId: 'place_a',
        city: 'Mumbai',
        language: 'English',
        format: '3D',
        showtime,
      });
    expect(first.status).toBe(200);
    expect(again.body.eventId).toBe(first.body.eventId);
    expect(second.body.eventId).not.toBe(first.body.eventId);
    expect(later.body.eventId).not.toBe(first.body.eventId);
    expect(alternate.body.eventId).not.toBe(first.body.eventId);
    const seats = await deps.db.query<{ event_id: string; count: string }>(
      'SELECT event_id, count(*) FROM seats WHERE event_id = ANY($1::uuid[]) GROUP BY event_id',
      [[first.body.eventId, second.body.eventId]],
    );
    expect(seats.rows.map((row) => Number(row.count))).toEqual([500, 500]);
  });
});
