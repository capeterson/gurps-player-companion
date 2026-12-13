/**
 * Dev-only entry: exports the Hono app for `@hono/vite-dev-server` to
 * mount under the Vite dev server. Vite is the runtime in development;
 * Bun.serve (`./index.ts`) is only used in production.
 */

import type { Context } from 'hono';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { startBackgroundMaintenance } from './index.ts';

const config = loadConfig();
// Only Vite's upgrade listener supplies this request-local binding. Ordinary
// HTTP requests cannot opt into a socket by setting a header.
const app = createApp(config, (handler) => (c: Context) => {
  if (typeof c.env.acceptSyncSocket !== 'function')
    return c.json({ error: 'upgrade_required' }, 426);
  c.env.acceptSyncSocket(handler(c));
  return c.body(null, 204);
});
startBackgroundMaintenance(config);

export default app;
