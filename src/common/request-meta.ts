import type { Request } from 'express';

export type RequestMeta = { ip: string | null; userAgent: string | null; sessionId: string | null };

/** Who/where a request came from, for the audit log and the sessions list. */
export function requestMeta(req: Pick<Request, 'ip' | 'get'>, sessionId?: string | null): RequestMeta {
  return { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null, sessionId: sessionId ?? null };
}
