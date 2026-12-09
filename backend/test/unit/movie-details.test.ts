import express from 'express';
import request from 'supertest';
import { movieDetailsRouter } from '../../src/http/routes/movie-details';

describe('movie details', () => {
  afterEach(() => jest.restoreAllMocks());
  it('returns movie facts and caches the result', async () => {
    const mocked = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          title: 'Movie',
          overview: 'Story',
          runtime: 120,
          original_language: 'hi',
          vote_average: 8,
          vote_count: 10,
          genres: [{ name: 'Drama' }],
          credits: {
            cast: [{ name: 'Actor', character: 'Hero' }],
            crew: [{ name: 'Director', job: 'Director' }],
          },
        }),
    } as Response);
    const app = express().use(movieDetailsRouter('secret'));
    const response = await request(app).get('/movies/42/details');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      overview: 'Story',
      genres: ['Drama'],
      directors: ['Director'],
      cast: [{ name: 'Actor', character: 'Hero' }],
    });
    await request(app).get('/movies/42/details');
    expect(mocked).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid IDs and handles a missing token', async () => {
    const app = express().use(movieDetailsRouter());
    expect((await request(app).get('/movies/no/details')).status).toBe(400);
    expect((await request(app).get('/movies/42/details')).status).toBe(503);
  });
});
