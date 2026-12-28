import { BadRequestException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import { ZodValidationException } from 'nestjs-zod';
import { z } from 'zod';
import { Clock, FixedClock } from './clock';
import { AppError, Errors } from './errors';
import { HttpExceptionFilter } from './http-exception.filter';
import { requestMeta } from './request-meta';
import { toCsv } from './csv';

/** Runs the filter against a fake Express response and returns what it sent. */
function filtered(exception: unknown) {
  let status = 0;
  let body: unknown;
  const res = { status: (s: number) => ((status = s), res), json: (b: unknown) => (body = b) };
  const host = { switchToHttp: () => ({ getResponse: () => res }) } as never;
  const filter = new HttpExceptionFilter();
  (filter as unknown as { logger: { error: () => void } }).logger = { error: () => undefined };
  filter.catch(exception, host);
  return { status, body };
}

describe('HttpExceptionFilter: every error has the same shape', () => {
  it('passes AppError through with its code and details', () => {
    expect(filtered(new AppError(HttpStatus.LOCKED, 'ACCOUNT_LOCKED', 'Locked', { retryAfterMinutes: 15 }))).toEqual({
      status: 423,
      body: { code: 'ACCOUNT_LOCKED', message: 'Locked', details: { retryAfterMinutes: 15 } },
    });
  });

  it('turns zod validation errors into fieldErrors (first message per field)', () => {
    const r = z.object({ login: z.string().min(1, 'Enter your login'), nested: z.object({ n: z.number() }) }).safeParse({ login: '', nested: { n: 'x' } });
    const { status, body } = filtered(new ZodValidationException(r.error));
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: 'VALIDATION_FAILED', fieldErrors: { login: 'Enter your login', 'nested.n': expect.any(String) } });
  });

  it('maps plain Nest exceptions to a stable code', () => {
    expect(filtered(new NotFoundException('Cannot GET /x'))).toEqual({ status: 404, body: { code: 'NOT_FOUND', message: 'Cannot GET /x' } });
    expect(filtered(new BadRequestException(['a is bad', 'b is bad'])).body).toEqual({ code: 'BAD_REQUEST', message: 'a is bad; b is bad' });
    expect(filtered(new HttpException('Teapot', 418)).body).toEqual({ code: 'HTTP_418', message: 'Teapot' });
  });

  it('never leaks internals of unexpected errors', () => {
    expect(filtered(new Error('password=hunter2 at db.ts:12'))).toEqual({ status: 500, body: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });

  it('logs the underlying cause of an unexpected error (e.g. the database driver message behind "Failed query")', () => {
    const logged: string[] = [];
    const res = { status: () => res, json: () => undefined };
    const filter = new HttpExceptionFilter();
    (filter as unknown as { logger: { error: (m: string) => void } }).logger = { error: (m) => logged.push(m) };
    const err = new Error('Failed query: select 1', { cause: Object.assign(new Error('timeout exceeded when trying to connect'), { code: 'ETIMEDOUT' }) });
    filter.catch(err, { switchToHttp: () => ({ getResponse: () => res }) } as never);
    expect(logged[0]).toContain('Failed query: select 1');
    expect(logged[0]).toContain('Caused by: timeout exceeded when trying to connect (ETIMEDOUT)');
  });

  it('has ready-made common errors', () => {
    expect(filtered(Errors.notFound('Member')).body).toEqual({ code: 'NOT_FOUND', message: 'Member not found.' });
    expect(filtered(Errors.forbidden()).status).toBe(403);
    expect(filtered(Errors.unauthenticated()).status).toBe(401);
  });
});

describe('Clock', () => {
  it('real clock: now() is the current time and today() is in the society zone', () => {
    const c = new Clock({ APP_TIMEZONE: 'Asia/Kolkata' });
    expect(Math.abs(c.now().getTime() - Date.now())).toBeLessThan(1000);
    expect(c.today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(c.timeZone).toBe('Asia/Kolkata');
  });

  it('fixed clock can be set and advanced (and hands out copies)', () => {
    const c = new FixedClock('2026-11-30T23:00:00+05:30');
    expect(c.today()).toBe('2026-11-30');
    c.advance(2 * 3_600_000);
    expect(c.today()).toBe('2026-12-01');
    c.now().setFullYear(2000);
    expect(c.today()).toBe('2026-12-01');
  });
});

describe('requestMeta', () => {
  it('takes the IP, user agent and session; missing values become null', () => {
    const req = (ip: string | undefined, ua: string | undefined) => ({ ip, get: (h: string) => (h === 'user-agent' ? ua : undefined) }) as never;
    expect(requestMeta(req('10.0.0.5', 'Chrome'), 's-1')).toEqual({ ip: '10.0.0.5', userAgent: 'Chrome', sessionId: 's-1' });
    expect(requestMeta(req(undefined, undefined))).toEqual({ ip: null, userAgent: null, sessionId: null });
  });
});

describe('toCsv', () => {
  it('quotes cells with commas, quotes or line breaks and leaves empty cells blank', () => {
    expect(toCsv([['A', 'B'], ['Head Office, Badli', 'Say "hi"'], [null, 5], ['two\nlines', undefined]])).toBe('A,B\n"Head Office, Badli","Say ""hi"""\n,5\n"two\nlines",\n');
  });
});
