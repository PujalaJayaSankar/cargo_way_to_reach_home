import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { newId } from './util';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function badRequest(message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(400, 'VALIDATION_ERROR', message, details);
}

export function unauthorized(message = 'Sign in again to continue.'): ApiError {
  return new ApiError(401, 'UNAUTHENTICATED', message);
}

export function forbidden(message = 'You do not have access to this action.'): ApiError {
  return new ApiError(403, 'FORBIDDEN', message);
}

export function notFound(message = 'We could not find that item.'): ApiError {
  return new ApiError(404, 'NOT_FOUND', message);
}

export function conflict(code: string, message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(409, code, message, details);
}

export function unprocessable(code: string, message: string, details?: Record<string, unknown>): ApiError {
  return new ApiError(422, code, message, details);
}

/** Validate input with a zod schema and throw the standard validation error. */
export function parseWith<T>(schema: { parse: (input: unknown) => T }, input: unknown): T {
  try {
    return schema.parse(input);
  } catch (err) {
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
      const first = issues[0];
      throw badRequest(first ? `${first.path}: ${first.message}` : 'Check the request fields.', { issues });
    }
    throw err;
  }
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? newId('req');

    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Something went wrong on our side. Please try again.';
    let details: Record<string, unknown> | undefined;

    if (exception instanceof ApiError) {
      status = exception.status;
      code = exception.code;
      message = exception.message;
      details = exception.details;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      code = status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION_ERROR' : 'HTTP_ERROR';
      message =
        typeof body === 'string'
          ? body
          : ((body as { message?: string | string[] }).message as string) ?? exception.message;
      if (Array.isArray(message)) message = message[0];
    } else if (exception instanceof SyntaxError) {
      status = 400;
      code = 'VALIDATION_ERROR';
      message = 'The request body is not valid JSON.';
    } else {
      // Log server-side only. The client never receives a stack trace.
      // eslint-disable-next-line no-console
      console.error('[api] unhandled error', requestId, exception);
    }

    res.status(status).json({
      error: {
        code,
        message,
        ...(details ? { details } : {}),
        request_id: requestId,
      },
    });
  }
}
