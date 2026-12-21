/**
 * Public host for signed chart data: the data-link routes and /health, nothing
 * else. Not the loopback-only MCP server in `server/http-workspace.ts`: these
 * routes are fetched by sandboxed chart views from any origin, and the HMAC
 * on each handle is the only gate.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable, Transform } from 'node:stream';

import { requireDataLinkSecret } from '../migrate/datalink/index.js';
import { handleDataLinkRoute, type HostRouteOptions } from './data-link-routes.js';
import { RateLimiter } from './rate-limit.js';

export const DEFAULT_HOST_PORT = 8091;
const MAX_BODY_MULTIPLIER = 2;

export type HostListenOptions = HostRouteOptions & {
  port?: number;
  host?: string;
};

export type HostServer = {
  url: string;
  port: number;
  close: () => Promise<void>;
};

function toFetchRequest(req: IncomingMessage, maxBodyBytes: number): Request {
  const host = req.headers.host ?? 'localhost';
  const url = new URL(req.url ?? '/', `http://${host}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
  let received = 0;
  const body = hasBody
    ? (Readable.toWeb(
        req.pipe(
          new Transform({
            transform(chunk: Buffer, _encoding: string, done: (error?: Error, data?: Buffer) => void) {
              received += chunk.length;
              if (received > maxBodyBytes) done(new Error('Request body too large'));
              else done(undefined, chunk);
            },
          }),
        ),
      ) as unknown as ReadableStream)
    : undefined;
  return new Request(url, {
    method: req.method,
    headers,
    body,
    ...(body ? { duplex: 'half' } : {}),
  } as RequestInit);
}

async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export async function startHostServer(options: HostListenOptions = {}): Promise<HostServer> {
  const env = options.env ?? process.env;
  requireDataLinkSecret(env);
  const maxBodyBytes =
    Number(env.MAX_PAYLOAD_SIZE_MB || '1.5') * 1024 * 1024 * MAX_BODY_MULTIPLIER;
  const routeOptions: HostRouteOptions = {
    env,
    store: options.store,
    limiter: options.limiter ?? new RateLimiter(),
  };

  const server = createServer((req, res) => {
    void (async () => {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (pathname === '/health' || pathname === '/health/') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
        return;
      }
      const response = await handleDataLinkRoute(toFetchRequest(req, maxBodyBytes), routeOptions);
      if (!response) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      await sendResponse(res, response);
    })().catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('request failed');
      }
    });
  });

  const port = options.port ?? Number(env.PORT || DEFAULT_HOST_PORT);
  const host = options.host ?? env.HOST ?? '0.0.0.0';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://${address.address === '0.0.0.0' ? '127.0.0.1' : address.address}:${address.port}`,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
