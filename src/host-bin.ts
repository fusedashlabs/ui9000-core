#!/usr/bin/env node
/** `ui9000-workspace-host`: the public data-link host. Needs MCP_DATA_LINK_SECRET. */
import { startHostServer } from './host/server.js';

void (async () => {
  const server = await startHostServer();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void server.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.stderr.write(`UI9000-Workspace host ${server.url} (/v1/data-links, /v1/payload, /health)\n`);
})().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
