import type { NextFunction, Request, Response } from 'express';

/**
 * Requests per IP address on the sign-in endpoints (password, code, resend), in fixed windows (SKIP-AUTH-7).
 * Per-account lockout and code resend limits already exist; this stops one address trying many accounts or
 * flooding the code emails. In memory: the API runs as one process (the worker never serves HTTP).
 */
export class SignInLimit {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** True when this request is allowed; counts it. */
  take(key: string): { ok: boolean; retryAfterSeconds: number } {
    const t = this.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
      return { ok: true, retryAfterSeconds: 0 };
    }
    h.count++;
    return { ok: h.count <= this.max, retryAfterSeconds: Math.ceil((h.resetAt - t) / 1000) };
  }

  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'POST') return next();
      const r = this.take(req.ip ?? 'unknown');
      if (r.ok) return next();
      res.setHeader('Retry-After', String(r.retryAfterSeconds));
      res.status(429).json({ statusCode: 429, code: 'TOO_MANY_REQUESTS', message: `Too many sign-in attempts from this network. Try again in ${minutes(r.retryAfterSeconds)}.`, fieldErrors: {} });
    };
  }
}

/** 61 s → "2 minutes", 30 s → "1 minute". */
export function minutes(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60));
  return m === 1 ? '1 minute' : `${m} minutes`;
}
