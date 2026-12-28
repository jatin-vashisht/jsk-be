import { createTestApp, type TestApp } from './helpers/app';

/** Definition of done: every endpoint is documented in Swagger with its response shape. */
type Op = { tags?: string[]; summary?: string; security?: unknown[]; responses: Record<string, { content?: Record<string, { schema?: unknown }> }> };
const PUBLIC = ['get /api/v1/health', 'post /api/v1/auth/staff/login', 'post /api/v1/auth/staff/otp/verify', 'post /api/v1/auth/otp/resend', 'post /api/v1/auth/member/login', 'post /api/v1/auth/member/otp/verify'];

describe('OpenAPI document (/api/docs-json)', () => {
  let t: TestApp;
  let ops: [string, Op][];
  const saved = process.env.SWAGGER_ENABLED;

  beforeAll(async () => {
    process.env.SWAGGER_ENABLED = 'true';
    t = await createTestApp();
    const doc = (await t.request().get('/api/docs-json').expect(200)).body as { paths: Record<string, Record<string, Op>> };
    ops = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([m, op]) => [`${m} ${path}`, op] as [string, Op]));
  });
  afterAll(async () => {
    process.env.SWAGGER_ENABLED = saved;
    await t.close();
  });

  it('serves the Swagger UI page', async () => {
    const res = await t.request().get('/api/docs').expect(200);
    expect(res.text).toContain('swagger-ui');
  });

  it('documents every route with a tag and a summary', () => {
    expect(ops.length).toBeGreaterThanOrEqual(12);
    for (const [key, op] of ops) {
      expect(op.tags?.length, key).toBeGreaterThan(0);
      expect(op.summary, key).toBeTruthy();
    }
  });

  it('every route documents its success response and its schema (JSON, CSV…)', () => {
    for (const [key, op] of ops) {
      if (op.responses['204']) continue; // no body
      const ok = op.responses['200'] ?? op.responses['201'];
      expect(ok, `${key} has no 2xx response`).toBeDefined();
      if (key === 'get /api/v1/health') continue;
      const schemas = Object.values(ok.content ?? {}).map((c) => c.schema);
      expect(schemas.some(Boolean), `${key} has no response schema`).toBe(true);
    }
  });

  it('documents the Staff module (all super-admin routes)', () => {
    const staffOps = ops.filter(([k]) => k.includes('/api/v1/staff'));
    expect(staffOps.length).toBeGreaterThanOrEqual(15);
    expect(staffOps.every(([, op]) => op.tags?.includes('Staff'))).toBe(true);
  });

  it('marks every non-public route as needing the session cookie', () => {
    for (const [key, op] of ops) {
      if (PUBLIC.includes(key)) continue;
      expect(op.security?.length, `${key} is not marked as cookie-protected`).toBeGreaterThan(0);
    }
  });
});
