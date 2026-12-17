import type { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';

export const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'entity.parse.failed') {
      response.status(400).json({ message: 'Invalid JSON request body.' });
      return;
    }
    if (error.type === 'entity.too.large') {
      response.status(413).json({ message: 'Request body is too large.' });
      return;
    }
  }

  if (error instanceof ZodError) {
    response.status(400).json({ message: 'Invalid request data' });
    return;
  }

  if (error instanceof ApiError) {
    response.status(error.statusCode).json({ message: error.message });
    return;
  }

  if (error instanceof mongoose.Error.ValidationError) {
    response.status(400).json({ message: 'Invalid data' });
    return;
  }

  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  ) {
    response.status(409).json({ message: 'An account with this email already exists' });
    return;
  }

  const rawMessage =
    error instanceof Error ? error.message : JSON.stringify(error);
  const rawStack = error instanceof Error ? error.stack : undefined;
  const secrets = [
    env.JWT_SECRET,
    env.MONGODB_URI,
    env.GEMINI_API_KEY ?? '',
  ].filter(Boolean);
  const sanitize = (value: string) =>
    secrets.reduce(
      (sanitized, secret) =>
        sanitized.split(secret).join('[redacted]'),
      value,
    )
      .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[redacted]')
      .replace(/mongodb(?:\+srv)?:\/\/[^@\s]+@[^\s]+/gi, '[redacted-mongodb-uri]')
      .replace(/([?&]key=)[^&\s"'`]+/gi, '$1[redacted]')
      .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, 'Bearer [redacted]');

  console.error('Unhandled server error', {
    name: error instanceof Error ? error.name : typeof error,
    message: sanitize(rawMessage).slice(0, 2_000),
    stack: rawStack ? sanitize(rawStack).slice(0, 8_000) : undefined,
  });
  response.status(500).json({ message: 'Internal server error' });
};
