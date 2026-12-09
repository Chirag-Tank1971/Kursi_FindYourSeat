import express from 'express';
import request from 'supertest';
import { upcomingRouter } from '../../src/http/routes/upcoming';

describe('upcoming movies', () => {
  afterEach(() => jest.restoreAllMocks());
  it('returns 503 without a configured token', async () => {
    const app = express().use(upcomingRouter());
    expect((await request(app).get('/movies/upcoming')).status).toBe(503);
  });
  it('filters past releases, deduplicates and caches results', async () => {
    const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    const json = () =>
      Promise.resolve({
        results: [
          { id: 1, title: 'Upcoming', poster_path: null, release_date: future },
          { id: 2, title: 'Old', poster_path: null, release_date: '2000-01-01' },
        ],
      });
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json } as Response);
    const app = express().use(upcomingRouter('token'));
    const first = await request(app).get('/movies/upcoming');
    expect(first.status).toBe(200);
    expect(first.body.movies).toHaveLength(1);
    await request(app).get('/movies/upcoming');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
