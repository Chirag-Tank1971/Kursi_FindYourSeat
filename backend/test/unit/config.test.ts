import { loadConfig } from '../../src/config/env';

const valid = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379/0',
  JWT_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('applies defaults for optional settings', () => {
    const config = loadConfig(valid);
    expect(config.PORT).toBe(3000);
    expect(config.DB_POOL_MAX).toBe(10);
    expect(config.DB_SCHEMA).toBe('public');
    expect(config.NODE_ENV).toBe('development');
  });

  it('coerces numeric strings from the environment', () => {
    expect(loadConfig({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('fails fast with a readable message when required values are missing', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL[\s\S]*REDIS_URL/);
  });

  it('rejects a database url with the wrong protocol', () => {
    expect(() => loadConfig({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
  });

  describe('SSL guard for remote databases', () => {
    const remote = 'postgres://u:p@aws-0-x.pooler.supabase.com:5432/postgres';

    it('rejects a remote database without sslmode (password would travel in plain text)', () => {
      expect(() => loadConfig({ ...valid, DATABASE_URL: remote })).toThrow(/must use SSL/);
    });

    it('rejects sslmode=disable for a remote database', () => {
      expect(() => loadConfig({ ...valid, DATABASE_URL: `${remote}?sslmode=disable` })).toThrow(
        /must use SSL/,
      );
    });

    it('accepts a remote database with sslmode set', () => {
      expect(() =>
        loadConfig({ ...valid, DATABASE_URL: `${remote}?sslmode=no-verify` }),
      ).not.toThrow();
    });

    it('allows plain connections to local and Docker-network databases', () => {
      for (const host of ['localhost', '127.0.0.1', 'postgres']) {
        expect(() =>
          loadConfig({ ...valid, DATABASE_URL: `postgres://u:p@${host}:5432/db` }),
        ).not.toThrow();
      }
    });
  });

  it('rejects a short JWT secret (it protects every login)', () => {
    expect(() => loadConfig({ ...valid, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('defaults to hold strategy A1 with a 2-minute hold', () => {
    const config = loadConfig(valid);
    expect(config.HOLD_STRATEGY).toBe('pg-lock');
    expect(config.HOLD_DURATION_SECONDS).toBe(120);
  });

  it('rejects an unknown hold strategy', () => {
    expect(() => loadConfig({ ...valid, HOLD_STRATEGY: 'magic' })).toThrow(/HOLD_STRATEGY/);
  });

  it('rejects a schema name that is not a plain identifier (it is embedded in SQL)', () => {
    expect(() => loadConfig({ ...valid, DB_SCHEMA: 'public; DROP TABLE seats' })).toThrow(
      /DB_SCHEMA/,
    );
  });
});
