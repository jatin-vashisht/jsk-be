import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * One error shape for every response: `{ code, message, fieldErrors?, details? }`.
 * `code` is stable (the frontend switches on it); `message` is plain English for the screen.
 */
export type ErrorBody = {
  code: string;
  message: string;
  fieldErrors?: Record<string, string>;
  details?: Record<string, unknown>;
};

export class AppError extends HttpException {
  constructor(status: HttpStatus, code: string, message: string, details?: Record<string, unknown>) {
    super({ code, message, ...(details ? { details } : {}) } satisfies ErrorBody, status);
  }
}

/** Field-level errors (shown under the inputs). 400 for bad values, 409 for "already taken". */
export class FieldErrors extends HttpException {
  constructor(fieldErrors: Record<string, string>, status: HttpStatus.BAD_REQUEST | HttpStatus.CONFLICT = HttpStatus.BAD_REQUEST) {
    super(
      { code: status === HttpStatus.CONFLICT ? 'CONFLICT' : 'VALIDATION_FAILED', message: 'Please correct the highlighted fields.', fieldErrors } satisfies ErrorBody,
      status,
    );
  }
}

export const Errors = {
  unauthenticated: () => new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Please sign in to continue.'),
  forbidden: (message = "You don't have permission to do this.") => new AppError(HttpStatus.FORBIDDEN, 'FORBIDDEN', message),
  notFound: (what = 'Record') => new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', `${what} not found.`),
};
