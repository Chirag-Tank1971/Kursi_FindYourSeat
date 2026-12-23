import type { Pool } from 'pg';
import { importMovies, pickShowing } from '../../src/scripts/import-movies';

const film = (id: number, original_language: string) => ({
  id,
  title: `Film ${id}`,
  poster_path: null,
  overview: '',
  release_date: '2026-12-01',
  original_language,
});

describe('TMDB screening import', () => {
  afterEach(() => jest.restoreAllMocks());

  it('lists the films in Indian cinemas now, closes the rest, and keeps dates ahead', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ results: [film(101, 'hi'), film(102, 'en')] }),
    } as Response);
    const query = jest.fn((sql: string, _params?: unknown[]) =>
      Promise.resolve(sql.includes('RETURNING id') ? { rows: [{ id: 'event-id' }] } : { rows: [] }),
    );
    const release = jest.fn();
    const db = { connect: () => Promise.resolve({ query, release }) } as unknown as Pool;
    expect(await importMovies(db, 'secret')).toBe(2);
    const urls = jest.mocked(fetch).mock.calls.map(([url]) => new URL((url as URL).href));
    expect(
      urls.every(
        (url) => url.pathname === '/3/movie/now_playing' && url.searchParams.get('region') === 'IN',
      ),
    ).toBe(true);
    const sql = query.mock.calls.map(([text]) => text);
    expect(sql.filter((text) => text.includes('INSERT INTO events'))).toHaveLength(2);
    // A film whose screening date has passed gets a new one.
    expect(sql.find((text) => text.includes('INSERT INTO events'))).toContain('starts_at = CASE');
    expect(sql.filter((text) => text.includes('INSERT INTO seats'))).toHaveLength(2);
    const close = query.mock.calls.find(([text]) => text.includes("SET status = 'closed'"));
    expect(close?.[1]).toEqual([[101, 102]]);
    expect(query).toHaveBeenLastCalledWith('COMMIT');
    expect(release).toHaveBeenCalled();
  });

  it('takes Indian and English films in turn, filling from either side', () => {
    const movies = [film(1, 'hi'), film(2, 'te'), film(3, 'te'), film(4, 'en'), film(5, 'ko')];
    expect(pickShowing(movies).map((movie) => movie.id)).toEqual([1, 4, 2, 3]);
    expect(pickShowing(movies, 3).map((movie) => movie.id)).toEqual([1, 4, 2]);
  });

  it('does not touch the database when TMDB fails or returns nothing', async () => {
    const connect = jest.fn();
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 401 } as Response);
    await expect(importMovies({ connect } as unknown as Pool, 'invalid')).rejects.toThrow('401');
    jest
      .mocked(fetch)
      .mockResolvedValue({ ok: true, json: () => Promise.resolve({ results: [] }) } as Response);
    await expect(importMovies({ connect } as unknown as Pool, 'x')).rejects.toThrow('no films');
    expect(connect).not.toHaveBeenCalled();
  });
});
