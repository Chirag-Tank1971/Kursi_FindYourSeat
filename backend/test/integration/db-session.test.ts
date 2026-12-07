import { createTestDeps, type TestDeps } from '../helpers/deps';

/**
 * The pool sets per-connection settings as startup parameters. Supabase's
 * session pooler sits between us and Postgres, so verify they really arrive.
 */
describe('database session settings', () => {
  let deps: TestDeps;

  beforeAll(() => {
    deps = createTestDeps();
  });
  afterAll(() => deps.close());

  it('applies schema, timeouts and application name on every connection', async () => {
    const { rows } = await deps.db.query<Record<string, string>>(
      `SELECT current_schema() AS schema,
              current_setting('statement_timeout') AS statement_timeout,
              current_setting('lock_timeout') AS lock_timeout,
              current_setting('idle_in_transaction_session_timeout') AS idle_tx_timeout,
              current_setting('application_name') AS app`,
    );
    expect(rows[0]).toEqual({
      schema: 'kursi_test',
      statement_timeout: '5s',
      lock_timeout: '2s',
      idle_tx_timeout: '10s',
      app: 'kursi',
    });
  });
});
