import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { WebSocketServer } from 'ws';
import type { WsHandler } from '../server/routes/syncWs.ts';

// Vite dispatches HTTP to Hono, but HTTP upgrades bypass its middleware.
// Load the same SSR entry so subscriptions live on the HTTP writers' bus.
export function devSyncSocket(entry: string): Plugin {
  // Vite reuses the HTTP server when it restarts after a config edit, so the
  // previous instance must detach or two listeners would answer one upgrade.
  let detach: (() => void) | undefined;
  return {
    name: 'sunbolt-sync-socket',
    apply: 'serve',
    configureServer(server) {
      const http = server.httpServer;
      if (!http) return;
      const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
      const onUpgrade = async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (req.url?.split('?', 1)[0] !== '/api/v1/sync/ws') return;
        const abort = () => socket.destroy();
        socket.on('error', abort);
        try {
          const { default: app } = await server.ssrLoadModule(entry);
          const headers = new Headers();
          for (const [name, value] of Object.entries(req.headers)) {
            if (typeof value === 'string') headers.set(name, value);
            else if (Array.isArray(value)) headers.set(name, value.join(', '));
          }
          const request = new Request(`http://localhost${req.url}`, {
            headers,
            method: req.method ?? 'GET',
          });
          let handlers: WsHandler | undefined;
          const response: Response = await app.fetch(request, {
            acceptSyncSocket(events: WsHandler) {
              handlers = events;
            },
          });
          if (socket.destroyed) return;
          if (!handlers || !response.ok) {
            const status = response.ok ? 400 : response.status;
            socket.end(
              `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
            );
            return;
          }
          const events = handlers;
          sockets.handleUpgrade(req, socket, head, (ws) => {
            socket.off('error', abort);
            ws.on('error', (error) => events.onError?.(error, ws));
            ws.on('close', (code) => events.onClose?.(code, ws));
            ws.on('message', (data, binary) => {
              if (!binary) events.onMessage?.({ data: data.toString() }, ws);
            });
            events.onOpen?.(undefined, ws);
          });
        } catch {
          // Never log a handshake URL: it contains the access token.
          server.config.logger.error('Sync WebSocket upgrade failed');
          socket.destroy();
        }
      };
      http.on('upgrade', onUpgrade);
      detach = () => {
        http.off('upgrade', onUpgrade);
        for (const client of sockets.clients) client.terminate();
        sockets.close();
        detach = undefined;
      };
    },
    buildEnd() {
      detach?.();
    },
  };
}
