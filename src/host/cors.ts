/**
 * CORS for the hosted data-link routes. MCP App views run in sandboxed srcDoc
 * frames (`Origin: null`) and fetch the signed payload, so GETs on a signed
 * handle answer `*`: the auth is the HMAC and the TTL, not cookies.
 * POST /v1/data-links stays on CORS_ALLOWED_ORIGINS.
 */

const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS';
const CORS_ALLOW_HEADERS = 'Content-Type, Authorization, Range';
const CORS_EXPOSE_HEADERS = 'Accept-Ranges, Content-Range, Content-Length, ETag';

export function allowsAnyCorsOrigin(method: string, pathname: string): boolean {
  if (method.toUpperCase() !== 'GET') return false;
  return pathname.startsWith('/v1/data-links/') || pathname.startsWith('/v1/payload/');
}

/** Echo an allowlisted origin, `*` when configured or forced, otherwise omit. */
export function resolveCorsAllowOrigin(
  allowedOrigins: string | undefined,
  requestOrigin: string,
  allowAnyOrigin: boolean,
): string | null {
  if (allowAnyOrigin) return '*';
  const allowed = (allowedOrigins || '*').trim() || '*';
  if (allowed === '*') return '*';
  const origin = requestOrigin.trim();
  if (!origin) return null;
  const origins = allowed.split(',').map((value) => value.trim()).filter(Boolean);
  return origins.includes(origin) ? origin : null;
}

export function withCors(
  response: Response,
  env: NodeJS.ProcessEnv,
  requestOrigin: string,
  allowAnyOrigin: boolean,
): Response {
  const allowOrigin = resolveCorsAllowOrigin(env.CORS_ALLOWED_ORIGINS, requestOrigin, allowAnyOrigin);
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
  headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
  if (allowOrigin) headers.set('Access-Control-Allow-Origin', allowOrigin);
  return new Response(response.body, { status: response.status, headers });
}

export function preflightResponse(): Response {
  return new Response(null, { status: 200, headers: { 'Access-Control-Max-Age': '86400' } });
}
