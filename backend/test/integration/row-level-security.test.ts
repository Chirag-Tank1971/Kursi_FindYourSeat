import { createTestDeps, type TestDeps } from '../helpers/deps';

/**
 * Supabase exposes `public` tables through its REST API. RLS (with no policies)
 * keeps them closed. This test makes sure no table is ever added without it.
 */
describe('row level security', () => {
  let deps: TestDeps;

  beforeAll(() => {
    deps = createTestDeps();
  });
  afterAll(() => deps.close());

  it('is enabled on every application table', async () => {
    const { rows } = await deps.db.query<{ table_name: string; rls: boolean }>(
      `SELECT c.relname AS table_name, c.relrowsecurity AS rls
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema()
         AND c.relkind = 'r'
       ORDER BY 1`,
    );
    // Guard against a vacuous pass on an empty schema.
    expect(rows.map((r) => r.table_name)).toEqual(
      expect.arrayContaining(['events', 'seats', 'pgmigrations']),
    );
    expect(rows.filter((r) => !r.rls).map((r) => r.table_name)).toEqual([]);
  });
});
