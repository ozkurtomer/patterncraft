import { HttpErrorResponse } from '@angular/common/http';

/** Shape of an ASP.NET Core ProblemDetails / ValidationProblemDetails body. */
export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  code?: string;
  traceId?: string;
  errors?: Record<string, string[]>;
}

/** Normalised API failure used across the app. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: string,
    readonly code?: string,
    readonly errors: Record<string, string[]> = {},
    readonly correlationId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }

  get isValidationError(): boolean {
    return this.status === 400 && Object.keys(this.errors).length > 0;
  }

  static fromHttpError(error: HttpErrorResponse, correlationId?: string): ApiError {
    if (error.status === 0) {
      return new ApiError(0, '{{NETWORK_ERROR_MESSAGE}}', undefined, 'network', {}, correlationId);
    }
    const body = parseProblem(error.error);
    return new ApiError(
      error.status,
      body.title ?? error.statusText ?? `HTTP ${error.status}`,
      body.detail,
      body.code,
      body.errors ?? {},
      correlationId ?? body.traceId,
    );
  }
}

function parseProblem(body: unknown): ProblemDetails {
  if (body && typeof body === 'object') return body as ProblemDetails;
  if (typeof body === 'string') {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === 'object') return parsed as ProblemDetails;
    } catch {
      return { detail: body };
    }
  }
  return {};
}
