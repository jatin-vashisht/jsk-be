import { createTestApp, type TestApp } from './helpers/app';

describe('GET /api/v1/health', () => {
  let t: TestApp;
  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());

  it('is public and reports the database and Redis as up', async () => {
    const res = await t.request().get('/api/v1/health').expect(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'up', redis: 'up' } });
  });

  it('answers unknown routes with the standard error shape', async () => {
    const res = await t.request().get('/api/v1/does-not-exist').expect(404);
    expect(res.body).toMatchObject({ code: 'NOT_FOUND', message: expect.any(String) });
  });

  it('marks every API reply as not cacheable and sends no ETag (Vercel must never cache, hold or share a reply)', async () => {
    for (const path of ['/api/v1/health', '/api/v1/no-such-route']) {
      const r = await t.request().get(path);
      expect(r.headers['cache-control']).toBe('no-store');
      expect(r.headers.etag).toBeUndefined();
    }
  });

  it('sets basic security headers', async () => {
    const res = await t.request().get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
