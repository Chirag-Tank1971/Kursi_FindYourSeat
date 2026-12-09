import type { Pool } from 'pg';
import { importMovies } from '../../src/scripts/import-movies';

describe('TMDB screening import', () => {
  afterEach(() => jest.restoreAllMocks());

  it('creates a separate screening and seat map for each movie', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          results: [
            {
              id: 101,
              title: 'Film One',
              poster_path: '/one.jpg',
              overview: '',
              release_date: '2026-01-01',
            },
            { id: 102, title: 'Film Two', poster_path: null, overview: '', release_date: '' },
          ],
        }),
    } as Response);
    const query = jest.fn((sql: string) =>
      Promise.resolve(sql.includes('RETURNING id') ? { rows: [{ id: 'event-id' }] } : { rows: [] }),
    );
    const release = jest.fn();
    const db = { connect: () => Promise.resolve({ query, release }) } as unknown as Pool;
    expect(await importMovies(db, 'secret')).toBe(2);
    const urls = jest.mocked(fetch).mock.calls.map(([url]) => new URL((url as URL).href));
    expect(
      urls.map((url) => [
        url.searchParams.get('with_origin_country'),
        url.searchParams.get('with_original_language'),
      ]),
    ).toEqual([
      ['IN', 'hi'],
      ['US', 'en'],
    ]);
    expect(
      urls.every(
        (url) =>
          url.searchParams.get('region') === 'IN' &&
          url.searchParams.get('with_release_type') === '2|3',
      ),
    ).toBe(true);
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO events'))).toHaveLength(2);
    expect(query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO seats'))).toHaveLength(2);
    expect(query).toHaveBeenLastCalledWith('COMMIT');
    expect(release).toHaveBeenCalled();
  });

  it('does not touch the database when TMDB fails', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 401 } as Response);
    const connect = jest.fn();
    await expect(importMovies({ connect } as unknown as Pool, 'invalid')).rejects.toThrow('401');
    expect(connect).not.toHaveBeenCalled();
  });
});
