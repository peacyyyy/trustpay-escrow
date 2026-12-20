import { timingSafeEqual } from 'crypto';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../utils/logger.js';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface CsrfProtectionOptions {
  /**
   * Allowed origins (or a getter returning them). Defaults to `env.corsOrigins`.
   */
  allowedOrigins?: string[] | (() => string[]);
}

function getSingleHeader(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'string') {
    return value[0];
  }
  return undefined;
}

/**
 * Normalizes an Origin or Referer URL into its canonical `<scheme>://<host>[:<port>]` origin.
 * Returns null for missing, malformed, non-HTTP(S), or `"null"` origins.
 */
export function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Extracts the request origin from `Origin` (preferred) or falls back to `Referer`
 * only when `Origin` is not present.
 */
export function extractRequestOrigin(req: Request): string | null {
  const rawOrigin = getSingleHeader(req.headers.origin);
  if (rawOrigin !== undefined) {
    return normalizeOrigin(rawOrigin);
  }
  const rawReferer = getSingleHeader(req.headers.referer);
  if (rawReferer !== undefined) {
    return normalizeOrigin(rawReferer);
  }
  return null;
}

export function hasCookieAuthentication(req: Request): boolean {
  return Boolean(req.cookies?.token || req.cookies?.trustpay_session);
}

export function hasExplicitBearerAuth(req: Request): boolean {
  const authHeader = getSingleHeader(req.headers.authorization);
  return typeof authHeader === 'string' && /^Bearer\s+\S+/i.test(authHeader.trim());
}

export function hasJsonContentType(req: Request): boolean {
  const contentType = getSingleHeader(req.headers['content-type']);
  if (!contentType) return false;
  return /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(contentType.trim());
}

export function hasRequestedWithHeader(req: Request): boolean {
  const requestedWith = getSingleHeader(req.headers['x-requested-with']);
  return typeof requestedWith === 'string' && requestedWith.trim().length > 0;
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function validateDoubleSubmitToken(req: Request): 'valid' | 'mismatch' | 'absent' {
  const headerToken = getSingleHeader(req.headers['x-csrf-token'])?.trim();
  const rawCookie = req.cookies?.csrf_token || req.cookies?.['XSRF-TOKEN'];
  const cookieToken = typeof rawCookie === 'string' ? rawCookie.trim() : undefined;

  if (!headerToken || !cookieToken) {
    return 'absent';
  }
  return safeStringEqual(headerToken, cookieToken) ? 'valid' : 'mismatch';
}

/**
 * Creates CSRF protection middleware for mutating HTTP requests (`POST`, `PUT`, `PATCH`, `DELETE`)
 * that rely on ambient authentication cookies (`req.cookies.token` or `req.cookies.trustpay_session`)
 * rather than an explicit `Authorization: Bearer <jwt>` header (#480).
 *
 * Requirements for cookie-authenticated mutating requests:
 *  1. `Origin` (or `Referer` if `Origin` is omitted) strictly matches `CORS_ORIGINS`.
 *  2. Either `Content-Type: application/json`, a non-empty `X-Requested-With` header,
 *     or a matching double-submit `X-CSRF-Token` header + `csrf_token`/`XSRF-TOKEN` cookie.
 */
export function createCsrfProtection(options: CsrfProtectionOptions = {}): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (SAFE_HTTP_METHODS.has(method)) {
      return next();
    }

    // Only guard requests carrying ambient session cookies without explicit Bearer auth.
    if (!hasCookieAuthentication(req) || hasExplicitBearerAuth(req)) {
      return next();
    }

    const rawAllowed =
      typeof options.allowedOrigins === 'function'
        ? options.allowedOrigins()
        : options.allowedOrigins ?? env.corsOrigins;

    const allowedOrigins = new Set(
      rawAllowed
        .map((origin) => normalizeOrigin(origin))
        .filter((origin): origin is string => origin !== null)
    );

    const requestOrigin = extractRequestOrigin(req);
    if (!requestOrigin || !allowedOrigins.has(requestOrigin)) {
      logger.warn(`[CSRF] Blocked ${method} ${req.originalUrl || req.url}: untrusted or missing origin`, {
        origin: requestOrigin ?? 'missing',
      });
      return res.status(403).json({
        error: 'CSRF validation failed',
        reason: 'Untrusted or missing Origin/Referer header',
      });
    }

    const doubleSubmit = validateDoubleSubmitToken(req);
    if (doubleSubmit === 'mismatch') {
      logger.warn(`[CSRF] Blocked ${method} ${req.originalUrl || req.url}: double-submit token mismatch`);
      return res.status(403).json({
        error: 'CSRF validation failed',
        reason: 'Invalid X-CSRF-Token header',
      });
    }

    const hasNonSimpleHeader =
      hasJsonContentType(req) || hasRequestedWithHeader(req) || doubleSubmit === 'valid';

    if (!hasNonSimpleHeader) {
      logger.warn(
        `[CSRF] Blocked ${method} ${req.originalUrl || req.url}: missing JSON Content-Type or CSRF header`
      );
      return res.status(403).json({
        error: 'CSRF validation failed',
        reason: 'Missing required JSON Content-Type, X-Requested-With, or double-submit X-CSRF-Token header',
      });
    }

    return next();
  };
}

export const csrfProtection: RequestHandler = createCsrfProtection();
