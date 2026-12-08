import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { catchError, retry, throwError, timer } from 'rxjs';
import { ApiError } from './api-error';

const CORRELATION_HEADER = '{{CORRELATION_HEADER}}';
const MAX_RETRIES = {{MAX_RETRIES}};
const API_URL_PREFIX = '{{API_URL_PREFIX}}';
const BASE_DELAY_MS = 300;
const MAX_DELAY_MS = 5_000;
const RETRYABLE_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']);
const RETRYABLE_STATUS = new Set([0, 408, 429, 500, 502, 503, 504]);

function newCorrelationId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
}

function backoff(attempt: number, error: HttpErrorResponse): number {
  const retryAfter = Number(error.headers?.get('Retry-After'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, MAX_DELAY_MS);
  const exponential = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
  return exponential / 2 + Math.random() * (exponential / 2);
}

/**
 * Correlation id + retry with backoff for idempotent calls + ProblemDetails → ApiError.
 * Register with provideHttpClient(withInterceptors([apiInterceptor])).
 */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (API_URL_PREFIX && !req.url.startsWith(API_URL_PREFIX)) return next(req);

  const correlationId = req.headers.get(CORRELATION_HEADER) ?? newCorrelationId();
  const request = req.headers.has(CORRELATION_HEADER) ? req : req.clone({ setHeaders: { [CORRELATION_HEADER]: correlationId } });
  const canRetry = RETRYABLE_METHODS.has(request.method);

  return next(request).pipe(
    retry({
      count: canRetry ? MAX_RETRIES : 0,
      delay: (error: unknown, attempt: number) =>
        error instanceof HttpErrorResponse && RETRYABLE_STATUS.has(error.status)
          ? timer(backoff(attempt, error))
          : throwError(() => error),
    }),
    catchError((error: unknown) =>
      throwError(() =>
        error instanceof HttpErrorResponse
          ? ApiError.fromHttpError(error, error.headers?.get(CORRELATION_HEADER) ?? correlationId)
          : error,
      ),
    ),
  );
};
