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
    const { rows } = await deps.db.query<{ table_name: string }>(
      `SELECT c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND NOT c.relrowsecurity`,
    );
    expect(rows.map((r) => r.table_name)).toEqual([]);
  });
});
