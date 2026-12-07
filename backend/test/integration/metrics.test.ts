import request from 'supertest';
import { createApp } from '../../src/http/app';
import { createTestDeps, type TestDeps } from '../helpers/deps';

describe('metrics', () => {
  let deps: TestDeps;
  beforeAll(() => {
    deps = createTestDeps({ ENABLE_METRICS: true });
  });
  afterAll(() => deps.close());

  it('exposes metrics only when enabled and does not label arbitrary paths', async () => {
    const app = createApp(deps);
    await request(app).get('/random-secret-looking-path');
    await request(app).get('/events/not-a-uuid');
    const response = await request(app).get('/metrics');
    expect(response.status).toBe(200);
    expect(response.text).toContain('http_request_duration_seconds');
    expect(response.text).toContain('route="/events/:id"');
    expect(response.text).not.toContain('random-secret-looking-path');
    const disabled = createApp({ ...deps, config: { ...deps.config, ENABLE_METRICS: false } });
    expect((await request(disabled).get('/metrics')).status).toBe(404);
  });
});
