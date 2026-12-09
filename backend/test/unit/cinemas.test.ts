import express from 'express';
import request from 'supertest';
import { cinemasRouter } from '../../src/http/routes/cinemas';

describe('cinema search', () => {
  afterEach(() => jest.restoreAllMocks());

  it('searches nearby locations only with valid coordinates', async () => {
    const mock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({ places: [{ id: 'place-id', displayName: { text: 'Cinema' } }] }),
      } as Response);
    const app = express().use(express.json()).use(cinemasRouter('secret'));
    expect(
      (await request(app).post('/cinemas/nearby').send({ latitude: 999, longitude: 0 })).status,
    ).toBe(400);
    const response = await request(app)
      .post('/cinemas/nearby')
      .send({ latitude: 19.07, longitude: 72.87 });
    expect(response.status).toBe(200);
    expect(response.body.cinemas[0].name).toBe('Cinema');
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('searches Google Places for cinemas and keeps the API key private', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          places: [
            {
              id: 'place-id',
              displayName: { text: 'Cinema' },
              formattedAddress: 'Mumbai, India',
            },
          ],
        }),
    } as Response);
    const response = await request(express().use(cinemasRouter('secret-key'))).get(
      '/cinemas?city=Mumbai',
    );
    expect(response.status).toBe(200);
    expect(response.body.cinemas).toEqual([
      { id: 'place-id', name: 'Cinema', address: 'Mumbai, India' },
    ]);
    expect(JSON.stringify(response.body)).not.toContain('secret-key');
  });
  it('validates city and reports missing configuration', async () => {
    const app = express().use(cinemasRouter());
    expect((await request(app).get('/cinemas?city=1')).status).toBe(400);
    expect((await request(app).get('/cinemas?city=Mumbai')).status).toBe(503);
  });
});
