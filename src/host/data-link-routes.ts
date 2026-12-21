/**
 * Hosted data-link routes (mcp-ui `handleDataLink` / `handlePayload`):
 *   POST /v1/data-links       store a chart, answer { id, dataUrl }
 *   GET  /v1/data-links/:id   the stored { id, config, data, ... } behind a signed handle
 *   GET  /v1/payload/:id      the same chart as a widget payload
 * Anything else answers null so the caller can route it.
 */
import { randomUUID } from 'node:crypto';

import {
  createSignedDataUrl,
  generateExpiration,
  getDataLinkStore,
  getDataLinkTtlHours,
  getMaxPayloadSizeMb,
  isExpired,
  normalizeDataLinkBaseUrl,
  requireDataLinkSecret,
  verifyDataLinkSignature,
  type TtlStore,
} from '../migrate/datalink/index.js';
import { allowsAnyCorsOrigin, preflightResponse, withCors } from './cors.js';
import { buildWidgetPayload } from './payload.js';
import { clientIpOf, RateLimiter } from './rate-limit.js';

const MAX_TTL_HOURS = 24 * 7;
const LINK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND =
  'Data link not found or expired (TTL usually 24h). Ask the model to regenerate the chart so a new signed dataUrl is created.';

export type HostRouteOptions = {
  env?: NodeJS.ProcessEnv;
  store?: TtlStore;
  limiter?: RateLimiter;
};

type StoredChart = {
  config: Record<string, unknown>;
  data: Record<string, unknown>;
  meta?: Record<string, unknown>;
};

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** The deployment's own origin: MCP_BASE_URL, else what the proxy forwarded, else the request. */
export function signBaseUrl(request: Request, env: NodeJS.ProcessEnv): string {
  const configured = env.MCP_BASE_URL?.trim();
  if (configured) return normalizeDataLinkBaseUrl(configured);
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || url.host;
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || url.protocol.slice(0, -1);
  return normalizeDataLinkBaseUrl(`${proto}://${host}`);
}

function ttlHoursOf(meta: unknown, env: NodeJS.ProcessEnv): number {
  const requested = isRecord(meta) ? Number(meta.expiresInHours) : NaN;
  if (!Number.isFinite(requested) || requested < 1) return getDataLinkTtlHours(env);
  return Math.min(Math.floor(requested), MAX_TTL_HOURS);
}

async function createLink(
  request: Request,
  env: NodeJS.ProcessEnv,
  store: TtlStore,
): Promise<Response> {
  const maxBytes = getMaxPayloadSizeMb(env) * 1024 * 1024;
  const text = await request.text();
  if (text.length > maxBytes) {
    return json({ error: `Payload too large. Maximum size is ${getMaxPayloadSizeMb(env)}MB.` }, 413);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Body must be JSON' }, 400);
  }
  if (!isRecord(body) || !isRecord(body.config) || !isRecord(body.data)) {
    return json({ error: 'Body needs a config object and a data object' }, 400);
  }

  const secret = requireDataLinkSecret(env);
  const id = randomUUID();
  const hours = ttlHoursOf(body.meta, env);
  const chart: StoredChart = { config: body.config, data: body.data };
  if (isRecord(body.meta)) chart.meta = body.meta;
  store.set(id, chart, hours * 60 * 60 * 1000);

  const dataUrl = createSignedDataUrl(signBaseUrl(request, env), id, generateExpiration(hours), secret);
  return json({ id, dataUrl }, 201);
}

function readLink(
  request: Request,
  env: NodeJS.ProcessEnv,
  store: TtlStore,
  asPayload: boolean,
): Response {
  const url = new URL(request.url);
  const id = url.pathname.split('/').pop() ?? '';
  const sig = url.searchParams.get('sig');
  const exp = Number.parseInt(url.searchParams.get('exp') ?? '', 10);
  if (!id || !sig || Number.isNaN(exp)) {
    return json({ error: 'Missing required parameters' }, 400);
  }

  const secret = requireDataLinkSecret(env);
  const stored =
    LINK_ID.test(id) && verifyDataLinkSignature(id, exp, sig, secret) && !isExpired(exp)
      ? store.get(id)
      : null;
  if (!stored) return json({ error: NOT_FOUND }, 404);

  const chart = stored.payload as StoredChart;
  const link: Record<string, unknown> = {
    id: stored.id,
    config: chart.config,
    data: chart.data,
    createdAt: stored.createdAt,
    ttlSeconds: stored.ttlSeconds,
    meta: chart.meta,
  };
  return json(asPayload ? buildWidgetPayload(link, true) : link, 200, { 'Cache-Control': 'no-store' });
}

export async function handleDataLinkRoute(
  request: Request,
  options: HostRouteOptions = {},
): Promise<Response | null> {
  const env = options.env ?? process.env;
  const url = new URL(request.url);
  const path = url.pathname;
  const isCreate = request.method === 'POST' && path === '/v1/data-links';
  const isRead =
    request.method === 'GET' &&
    (path.startsWith('/v1/data-links/') || path.startsWith('/v1/payload/'));
  const isPreflight =
    request.method === 'OPTIONS' && (path === '/v1/data-links' || path.startsWith('/v1/'));
  if (!isCreate && !isRead && !isPreflight) return null;

  const origin = request.headers.get('origin') ?? '';
  const anyOrigin = allowsAnyCorsOrigin(isPreflight ? 'GET' : request.method, path);
  const cors = (response: Response) => withCors(response, env, origin, anyOrigin);
  if (isPreflight) return cors(preflightResponse());

  const limiter = options.limiter ?? defaultLimiter;
  if (!limiter.isAllowed(clientIpOf(request.headers))) {
    return cors(json({ error: 'Too many requests' }, 429, { 'Retry-After': '60' }));
  }

  try {
    const store = options.store ?? getDataLinkStore();
    if (isCreate) return cors(await createLink(request, env, store));
    return cors(readLink(request, env, store, path.startsWith('/v1/payload/')));
  } catch (error) {
    process.stderr.write(`data-link request failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return cors(json({ error: 'Internal server error' }, 500));
  }
}

const defaultLimiter = new RateLimiter();
