import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createSignedDataUrl, generateExpiration, TtlStore } from '../migrate/datalink/index.js';
import { handleDataLinkRoute } from './data-link-routes.js';
import { RateLimiter } from './rate-limit.js';
import { startHostServer, type HostServer } from './server.js';

const SECRET = 'host-test-secret-0123456789abcdef';
const BASE = 'https://mcp.test';
const chart = {
  config: { source: 'show_workspace' },
  data: { chartType: 'barChart', name: 'Sales', xAxe: ['team'], yAxe: ['score'], data: [{ team: 'A', score: 1 }] },
};

let dir: string;
let store: TtlStore;
const env = { MCP_DATA_LINK_SECRET: SECRET, MCP_BASE_URL: BASE } as NodeJS.ProcessEnv;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'host-links-'));
  store = new TtlStore(undefined, dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/v1/data-links`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

async function create(): Promise<{ id: string; dataUrl: string }> {
  const response = await handleDataLinkRoute(post(chart), { env, store });
  return (await response!.json()) as { id: string; dataUrl: string };
}

describe('POST /v1/data-links', () => {
  it('stores the chart and answers a signed handle on the host origin', async () => {
    const response = await handleDataLinkRoute(post(chart), { env, store });
    expect(response!.status).toBe(201);
    const { id, dataUrl } = (await response!.json()) as { id: string; dataUrl: string };
    expect(dataUrl.startsWith(`${BASE}/v1/data-links/${id}?sig=`)).toBe(true);
    expect(store.get(id)).not.toBeNull();
  });

  it('signs with the forwarded origin when MCP_BASE_URL is unset', async () => {
    const request = post(chart, { 'x-forwarded-host': 'mcp.ui9000.com', 'x-forwarded-proto': 'https' });
    const response = await handleDataLinkRoute(request, { env: { MCP_DATA_LINK_SECRET: SECRET }, store });
    const { dataUrl } = (await response!.json()) as { dataUrl: string };
    expect(dataUrl.startsWith('https://mcp.ui9000.com/v1/data-links/')).toBe(true);
  });

  it('refuses a body that is not a config and data pair', async () => {
    for (const bad of ['not json', { config: {} }, { data: {} }, { config: [], data: {} }]) {
      const response = await handleDataLinkRoute(post(bad), { env, store });
      expect(response!.status).toBe(400);
    }
  });

  it('refuses a payload over the size cap', async () => {
    const big = { config: {}, data: { rows: 'x'.repeat(2 * 1024) } };
    const response = await handleDataLinkRoute(post(big), {
      env: { ...env, MAX_PAYLOAD_SIZE_MB: '0.001' },
      store,
    });
    expect(response!.status).toBe(413);
  });

  it('caps the requested lifetime at seven days', async () => {
    const response = await handleDataLinkRoute(
      post({ ...chart, meta: { expiresInHours: 100000 } }),
      { env, store },
    );
    const { id } = (await response!.json()) as { id: string };
    expect(store.get(id)!.ttlSeconds).toBe(7 * 24 * 3600);
  });
});

describe('GET /v1/data-links/:id and /v1/payload/:id', () => {
  it('reads the stored chart behind a valid handle, open to any origin', async () => {
    const { dataUrl } = await create();
    const response = await handleDataLinkRoute(new Request(dataUrl, { headers: { origin: 'null' } }), { env, store });
    expect(response!.status).toBe(200);
    expect(response!.headers.get('access-control-allow-origin')).toBe('*');
    const link = (await response!.json()) as { config: unknown; data: { chartType: string } };
    expect(link.config).toEqual(chart.config);
    expect(link.data.chartType).toBe('barChart');
  });

  it('serves the same chart as a widget payload with the dashboard defaults', async () => {
    const { dataUrl } = await create();
    const response = await handleDataLinkRoute(new Request(dataUrl.replace('/data-links/', '/payload/')), { env, store });
    const payload = (await response!.json()) as Record<string, unknown>;
    expect(payload.chartType).toBe('barChart');
    expect(payload.datasetId).toBe('');
    expect(payload.palette).toEqual({ paletteId: 'Qualitative2Colors1', autoRange: false });
    expect(payload.arranging).toEqual({ hasKpi: false, widgets: ['chartWidget'], direction: 'vertical' });
  });

  it('answers 404 for a wrong signature, an expired handle and an unknown id', async () => {
    const { id, dataUrl } = await create();
    const tampered = dataUrl.replace(/sig=[^&]+/, 'sig=AAAA');
    const expired = createSignedDataUrl(BASE, id, generateExpiration(-1), SECRET);
    const unknown = createSignedDataUrl(BASE, '11111111-1111-4111-8111-111111111111', generateExpiration(1), SECRET);
    for (const url of [tampered, expired, unknown]) {
      const response = await handleDataLinkRoute(new Request(url), { env, store });
      expect(response!.status).toBe(404);
    }
  });

  it('never reads a file for an id that is not a uuid, even with a valid signature', async () => {
    const url = createSignedDataUrl(BASE, '..%2F..%2Fsecret', generateExpiration(1), SECRET);
    const response = await handleDataLinkRoute(new Request(url), { env, store });
    expect(response!.status).toBe(404);
  });

  it('asks for sig and exp', async () => {
    const response = await handleDataLinkRoute(new Request(`${BASE}/v1/data-links/x`), { env, store });
    expect(response!.status).toBe(400);
  });
});

describe('rate limit, preflight and routing', () => {
  it('answers 429 once a client passes its window', async () => {
    const limiter = new RateLimiter(2, 60_000);
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await handleDataLinkRoute(
        new Request(`${BASE}/v1/data-links/x`, { headers: { 'x-forwarded-for': '9.9.9.9' } }),
        { env, store, limiter },
      );
      codes.push(response!.status);
    }
    expect(codes).toEqual([400, 400, 429]);
  });

  it('answers a preflight and leaves other paths to the caller', async () => {
    const preflight = await handleDataLinkRoute(new Request(`${BASE}/v1/data-links/x`, { method: 'OPTIONS' }), { env, store });
    expect(preflight!.status).toBe(200);
    expect(preflight!.headers.get('access-control-allow-methods')).toContain('GET');
    expect(await handleDataLinkRoute(new Request(`${BASE}/mcp`), { env, store })).toBeNull();
    expect(await handleDataLinkRoute(new Request(`${BASE}/v1/data-links`, { method: 'DELETE' }), { env, store })).toBeNull();
  });

  it('limits POST origins to CORS_ALLOWED_ORIGINS', async () => {
    const response = await handleDataLinkRoute(
      post(chart, { origin: 'https://evil.example' }),
      { env: { ...env, CORS_ALLOWED_ORIGINS: 'https://app.example' }, store },
    );
    expect(response!.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('host server', () => {
  let server: HostServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('stores over HTTP and serves the chart back, with /health and 404', async () => {
    const running = await startHostServer({ env, store, port: 0, host: '127.0.0.1' });
    server = running;
    const created = await fetch(`${running.url}/v1/data-links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(chart),
    });
    expect(created.status).toBe(201);
    const { dataUrl } = (await created.json()) as { dataUrl: string };
    const readUrl = dataUrl.replace(BASE, running.url);
    const read = await fetch(readUrl);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { data: { name: string } }).data.name).toBe('Sales');
    expect((await fetch(`${running.url}/health`)).status).toBe(200);
    expect((await fetch(`${running.url}/nope`)).status).toBe(404);
  });

  it('refuses to start without a safe secret in a production-like env', async () => {
    await expect(
      startHostServer({ env: { NODE_ENV: 'production' } as NodeJS.ProcessEnv, store, port: 0, host: '127.0.0.1' }),
    ).rejects.toThrow(/secret/i);
  });
});
