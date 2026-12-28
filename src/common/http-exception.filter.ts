import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ZodValidationException } from 'nestjs-zod';
import { ZodError } from 'zod';
import type { ErrorBody } from './errors';

const STATUS_CODES: Partial<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  423: 'LOCKED',
  429: 'TOO_MANY_REQUESTS',
};

/** Stack plus the chain of causes (Drizzle wraps the driver error, e.g. a pool timeout, as `cause`). Logs only. */
function describe(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  let out = e.stack ?? e.message;
  let c: unknown = e.cause;
  for (let i = 0; c && i < 5; i++, c = (c as { cause?: unknown }).cause) {
    const code = (c as { code?: unknown }).code;
    out += `\nCaused by: ${c instanceof Error ? c.message : String(c)}${code ? ` (${String(code)})` : ''}`;
  }
  return out;
}

/** Turns every thrown error into the standard `{ code, message, fieldErrors? }` body. */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, body } = this.toBody(exception);
    if (status >= 500) this.logger.error(describe(exception));
    res.status(status).json(body);
  }

  private toBody(exception: unknown): { status: number; body: ErrorBody } {
    if (exception instanceof ZodValidationException) {
      const zodError = exception.getZodError() as Pick<ZodError, 'issues'> | undefined;
      const fieldErrors: Record<string, string> = {};
      for (const issue of zodError?.issues ?? []) {
        const key = issue.path.map(String).join('.') || '_';
        fieldErrors[key] ??= issue.message;
      }
      return { status: 400, body: { code: 'VALIDATION_FAILED', message: 'Please correct the highlighted fields.', fieldErrors } };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      // Upload over the size limit (multer, before our checks run).
      if (status === HttpStatus.PAYLOAD_TOO_LARGE) return { status, body: { code: 'FILE_TOO_LARGE', message: 'The file is larger than 5 MB.' } };
      const response = exception.getResponse();
      if (typeof response === 'object' && response && 'code' in response && 'message' in response) {
        return { status, body: response as ErrorBody };
      }
      const raw = typeof response === 'string' ? response : (response as { message?: unknown }).message;
      const message = Array.isArray(raw) ? raw.join('; ') : typeof raw === 'string' ? raw : exception.message;
      return { status, body: { code: STATUS_CODES[status] ?? `HTTP_${status}`, message } };
    }
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, body: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } };
  }
}
