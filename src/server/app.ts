import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { type OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { SpanKind, SpanStatusCode, context, propagation } from '@opentelemetry/api';
import { bodyLimit } from 'hono/body-limit';
import { upgradeWebSocket } from 'hono/bun';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { matchedRoutes } from 'hono/route';
import { oauthAuthorizationQuery } from '../shared/schemas/oauth.ts';
import { requireActiveUser } from './auth/middleware.ts';
import { type AppConfig, appUrl } from './config.ts';
import { isPreviewReadOnlyViolation } from './db/errors.ts';
import { productionHttps } from './https.ts';
import { isDraining } from './lifecycle.ts';
import { assertExactCoverage } from './mcp/catalog.ts';
import { createMcpHandler } from './mcp/transport.ts';
import { createOAuthAccountRouter, createOAuthRouter } from './oauth/routes.ts';
import { type AppEnv, createOpenApiApp } from './openapi/app.ts';
import { adminRouter } from './routes/admin.ts';
import { adventureLogRouter } from './routes/adventureLog.ts';
import { apiKeysRouter } from './routes/apiKeys.ts';
import { authRouter } from './routes/auth.ts';
import { buildTemplateApplyRouter } from './routes/buildTemplateApply.ts';
import { campaignLibraryRouter } from './routes/campaignLibrary.ts';
import { campaignsRouter } from './routes/campaigns.ts';
import { characterLoadoutsRouter } from './routes/characterLoadouts.ts';
import {
  characterSharesRouter,
  publicCharacterSharesRouter,
  unavailableCharacterShare,
} from './routes/characterShares.ts';
import { characterSubResourcesRouter } from './routes/characterSubResources.ts';
import { charactersRouter } from './routes/characters.ts';
import { createEmailWebhookRouter } from './routes/emailWebhook.ts';
import { encounterRouter } from './routes/encounters.ts';
import { groupGearRouter } from './routes/groupGear.ts';
import { healthRouter } from './routes/health.ts';
import { historyRouter } from './routes/history.ts';
import { invitationsRouter } from './routes/invitations.ts';
import { mediaRouter } from './routes/media.ts';
import { notificationPreferencesRouter } from './routes/notificationPreferences.ts';
import { notificationsRouter } from './routes/notifications.ts';
import { previewRouter } from './routes/preview.ts';
import { recycleBinRouter } from './routes/recycleBin.ts';
import { syncRouter } from './routes/sync.ts';
import { createSyncWsHandler } from './routes/syncWs.ts';
import { durableIdempotency } from './services/idempotency.ts';
import { mediaAdmission } from './services/media/admission.ts';
import { mediaConfig } from './services/media/config.ts';
import { mutationInvalidation } from './services/mutationInvalidation.ts';
import { GuestWriteForbiddenError, guestGate } from './services/preview/guestAccess.ts';
import { publicShareCsp } from './services/publicCharacterPage.tsx';
import { attachStaticHandler } from './static.ts';
import {
  isUserActivityRequest,
  logTelemetryError,
  logTelemetryEvent,
  logUserActivity,
  observedOperation,
  requestDuration,
  tracer,
} from './telemetry.ts';

function acceptsGzip(value: string): boolean {
  const qualities = new Map<string, number>();
  for (const part of value.split(',')) {
    const [rawCoding, ...parameters] = part.split(';');
    const coding = rawCoding?.trim().toLowerCase();
    if (!coding) continue;
    const qualityParameter = parameters.find((parameter) => parameter.trim().startsWith('q='));
    const quality = qualityParameter ? Number(qualityParameter.trim().slice(2)) : 1;
    qualities.set(coding, Number.isFinite(quality) ? quality : 0);
  }
  return (qualities.get('gzip') ?? qualities.get('*') ?? 0) > 0;
}

/**
 * Builds the request graph only. Server entrypoints start background maintenance
 * (`startBackgroundMaintenance` in index.ts); scripts that reuse the API in-process,
 * such as seeds and contract generators, must be able to exit after closing the DB.
 */
export function createApp(
  config: AppConfig,
  upgrade: Parameters<typeof createSyncWsHandler>[0] = upgradeWebSocket as Parameters<
    typeof createSyncWsHandler
  >[0],
): OpenAPIHono<AppEnv> {
  if (mediaConfig().backend === 'local' && config.environment === 'production')
    throw new Error('Local media storage is forbidden in production');
  const app = createOpenApiApp();
  // Some browsers need an explicit WebSocket origin in addition to 'self'.
  const socket = new URL(appUrl(config));
  socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
  const appCsp = [
    "default-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    // Markdown supports HTTPS images; local upload previews use blob URLs.
    "img-src 'self' data: blob: https:",
    `connect-src 'self' ${socket.origin}`,
    "worker-src 'self'",
    "manifest-src 'self'",
  ].join('; ');

  app.use('*', async (c, next) => {
    const start = performance.now();
    const parent = propagation.extract(context.active(), {
      traceparent: c.req.header('traceparent'),
      tracestate: c.req.header('tracestate'),
    });
    await tracer.startActiveSpan(
      'http.server.request',
      { kind: SpanKind.SERVER },
      parent,
      async (span) => {
        try {
          await next();
        } finally {
          const route = matchedRoutes(c)
            .filter((item) => item.method !== 'ALL' && !item.path.includes('*'))
            .at(-1)?.path;
          const attributes = {
            'http.request.method': [
              'GET',
              'POST',
              'PUT',
              'PATCH',
              'DELETE',
              'OPTIONS',
              'HEAD',
            ].includes(c.req.method)
              ? c.req.method
              : '_OTHER',
            'http.response.status_code': c.res.status,
            ...(route && !route.includes('*') ? { 'http.route': route } : {}),
          };
          const user = c.get('user');
          const path = c.req.path;
          if (
            user &&
            user.authMethod !== 'guest' &&
            !user.suspendedAt &&
            isUserActivityRequest(path, c.res.status)
          ) {
            logUserActivity(user.id, user.authMethod === 'api_key' ? 'api' : 'web');
          }
          if (
            (path === '/api/v1/auth/login' || path === '/api/v1/auth/passkeys/login') &&
            c.res.status >= 400 &&
            c.res.status < 500
          ) {
            logTelemetryEvent(
              'auth.login.failed',
              {
                method: path.endsWith('/passkeys/login') ? 'passkey' : 'password',
                reason:
                  c.res.status === 429
                    ? 'rate_limited'
                    : c.res.status === 422
                      ? 'invalid_request'
                      : 'invalid_credentials',
                request_id: c.get('requestId'),
              },
              'WARN',
            );
          }
          const operation = observedOperation(c.req.method, path);
          if (operation) {
            logTelemetryEvent(
              'operation.completed',
              {
                operation,
                status: c.res.status,
                request_id: c.get('requestId'),
                ...(user && user.authMethod !== 'guest' ? { user_id: user.id } : {}),
              },
              c.res.status >= 500 ? 'ERROR' : c.res.status >= 400 ? 'WARN' : 'INFO',
            );
          }
          if (path.startsWith('/api/v1/sync/') && (c.res.status === 426 || c.res.status === 503)) {
            logTelemetryEvent(
              'sync.protocol_or_service_unavailable',
              { status: c.res.status, request_id: c.get('requestId') },
              'WARN',
            );
          }
          requestDuration.record((performance.now() - start) / 1000, attributes);
          span.setAttributes(attributes);
          if (c.res.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
          span.end();
        }
      },
    );
  });

  // Generate correlation IDs at the trusted server boundary. Never accept a
  // caller-supplied ID: the response header can be shown to a user safely and
  // the same value identifies an unhandled-error entry in server logs.
  app.use('*', async (c, next) => {
    const requestId = randomUUID();
    c.set('requestId', requestId);
    c.header('x-request-id', requestId);
    await next();
    // While shutting down, ask keep-alive clients to reconnect so their next
    // request reaches the replacement instead of this draining process.
    if (isDraining()) c.res.headers.set('connection', 'close');
  });

  app.use('*', async (c, next) => {
    await next();
    // Apply to final responses too, including static HTML and SPA fallbacks.
    const isPublicShare = c.req.path === '/share' || c.req.path.startsWith('/share/');
    c.res.headers.set('Content-Security-Policy', isPublicShare ? publicShareCsp : appCsp);
    if (isPublicShare) {
      c.res.headers.set('Cache-Control', 'no-store');
      c.res.headers.set('Referrer-Policy', 'no-referrer');
      c.res.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    }
    c.res.headers.set('X-Frame-Options', 'DENY');
  });
  app.use('*', productionHttps(config));
  // Guest preview tokens reach only the read allow-list; this runs before every
  // router, transport and middleware below, so new routes are blocked by default.
  app.use('*', guestGate);

  app.use('/api/v1/webhooks/resend', bodyLimit({ maxSize: 65536 }));
  app.route('/', createEmailWebhookRouter(config));
  app.use('/api/v1/media/*', requireActiveUser);
  app.use('/api/v1/media/*', mediaAdmission);
  app.use('/api/v1/media/*', bodyLimit({ maxSize: 14 * 1024 * 1024 }));
  app.use('/api/v1/*', durableIdempotency);
  app.use('/api/v1/*', mutationInvalidation);

  // Tool discovery can carry a substantial JSON Schema catalog. Hono's stock
  // middleware relies on CompressionStream, which is absent in the supported
  // Bun runtime, so compress JSON responses with node:zlib compatibility.
  if (config.environment !== 'development') {
    app.use('/mcp', async (c, next) => {
      await next();
      const response = c.res;
      if (
        !response.body ||
        response.headers.has('content-encoding') ||
        !response.headers.get('content-type')?.includes('json') ||
        !acceptsGzip(c.req.header('accept-encoding') ?? '')
      ) {
        return;
      }
      const bytes = new Uint8Array(await response.clone().arrayBuffer());
      if (bytes.byteLength < 1_024) return;
      const compressed = Uint8Array.from(gzipSync(bytes));
      const headers = new Headers(response.headers);
      headers.set('content-encoding', 'gzip');
      headers.delete('content-length');
      const vary = headers.get('vary');
      if (
        !vary
          ?.toLowerCase()
          .split(',')
          .map((item) => item.trim())
          .includes('accept-encoding')
      ) {
        headers.set('vary', vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding');
      }
      c.res = new Response(compressed.buffer, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    });
  }

  if (config.corsOrigins.length > 0) {
    app.use(
      '/api/*',
      cors({
        origin: config.corsOrigins,
        credentials: true,
        allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
        exposeHeaders: ['X-Request-ID'],
      }),
    );
    app.use(
      '/mcp',
      cors({
        origin: config.corsOrigins,
        allowMethods: ['POST', 'OPTIONS'],
        allowHeaders: [
          'Authorization',
          'Content-Type',
          'MCP-Protocol-Version',
          'Mcp-Method',
          'Mcp-Name',
        ],
        exposeHeaders: ['WWW-Authenticate', 'MCP-Protocol-Version', 'X-Request-ID'],
      }),
    );
    const oauthCors = cors({
      origin: config.corsOrigins,
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
      exposeHeaders: ['X-Request-ID'],
    });
    app.use('/.well-known/*', oauthCors);
    app.use('/oauth/token', oauthCors);
    app.use('/oauth/revoke', oauthCors);
    app.use('/oauth/register', oauthCors);
  }

  app.route('/', createOAuthRouter(config));
  app.route('/', mediaRouter);
  app.route('/', publicCharacterSharesRouter);
  app.get('/share/*', unavailableCharacterShare);

  // Mount sub-routers under /api/v1
  app.route('/api/v1', healthRouter);
  app.route('/api/v1', authRouter);
  app.route('/api/v1', previewRouter);
  app.route('/api/v1', apiKeysRouter);
  app.route('/api/v1', campaignsRouter);
  app.route('/api/v1', recycleBinRouter);
  app.route('/api/v1', invitationsRouter);
  app.route('/api/v1', notificationPreferencesRouter);
  app.route('/api/v1', notificationsRouter);
  app.route('/api/v1', adminRouter);
  app.route('/api/v1', campaignLibraryRouter);
  app.route('/api/v1', groupGearRouter);
  app.route('/api/v1', adventureLogRouter);
  app.route('/api/v1', encounterRouter);
  app.route('/api/v1', characterSharesRouter);
  app.route('/api/v1', charactersRouter);
  app.route('/api/v1', characterSubResourcesRouter);
  app.route('/api/v1', characterLoadoutsRouter);
  app.route('/api/v1', buildTemplateApplyRouter);
  app.route('/api/v1', historyRouter);
  app.route('/api/v1', createOAuthAccountRouter(config));

  // WebSocket push channel.  Auth via query-string token because the
  // browser WebSocket API can't set Authorization headers.  See
  // `routes/syncWs.ts` for the protocol.  MUST be registered BEFORE
  // `syncRouter` is mounted: that router installs
  // `use('/sync/*', requireActiveUser)`, which would otherwise reject
  // the handshake before our handler can read `?token=`.
  app.get('/api/v1/sync/ws', createSyncWsHandler(upgrade));

  app.route('/api/v1', syncRouter);

  // Register the bearer security scheme so /api/v1/openapi.json describes it.
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT or gpc_-prefixed API key',
  });

  app.openapi(
    createRoute({
      method: 'get',
      path: '/oauth/authorize',
      tags: ['oauth'],
      summary: 'Begin browser-based OAuth consent',
      request: { query: oauthAuthorizationQuery },
      responses: { 302: { description: 'Player consent page' } },
    }),
    (c) => {
      c.header('cache-control', 'no-store');
      c.header('pragma', 'no-cache');
      const target = new URL('/oauth/consent', c.req.url);
      target.search = new URL(c.req.url).search;
      return c.redirect(`${target.pathname}${target.search}`, 302);
    },
  );

  const openApiDocument = app.getOpenAPIDocument({
    openapi: '3.0.0',
    info: {
      title: 'Sunbolt API',
      version: '0.1.0',
      description: 'Local-first GURPS character + campaign companion.',
    },
  });
  const mcpHandler = createMcpHandler(config, app, openApiDocument as unknown);
  // The SDK owns JSON-RPC parsing. Register the live handler before the
  // OpenAPI-only route so the bounded streaming reader runs before Hono's JSON
  // validator can buffer an untrusted body.
  app.on('POST', '/mcp', (c) => mcpHandler(c.req.raw));
  app.openapi(
    createRoute({
      method: 'post',
      path: '/mcp',
      tags: ['mcp'],
      summary: 'MCP Streamable HTTP transport (revisions 2026-07-28 and 2025-11-25)',
      request: {
        body: { required: true, content: { 'application/json': { schema: z.unknown() } } },
      },
      responses: {
        200: {
          description: 'MCP JSON-RPC response',
          content: { 'application/json': { schema: z.unknown() } },
        },
        401: {
          description: 'OAuth access token required',
          content: { 'application/json': { schema: z.unknown() } },
        },
        405: { description: 'Only POST is supported in stateless mode' },
      },
    }),
    // Unreachable at runtime because the raw handler above is first. Keeping a
    // handler here lets the route remain the truthful OpenAPI contract.
    (c) => mcpHandler(c.req.raw, c.req.valid('json')),
  );
  app.on(['GET', 'DELETE'], '/mcp', (c) => mcpHandler(c.req.raw));

  assertExactCoverage(
    app.getOpenAPIDocument({
      openapi: '3.0.0',
      info: { title: 'Sunbolt API', version: '0.1.0' },
    }),
  );

  // Expose the OpenAPI document.  Hidden in production via 404.
  if (config.environment !== 'production') {
    app.doc('/api/v1/openapi.json', {
      openapi: '3.0.0',
      info: {
        title: 'Sunbolt API',
        version: '0.1.0',
        description: 'Local-first GURPS character + campaign companion.',
      },
    });
  }

  app.onError((err, c) => {
    const requestId = c.get('requestId');
    if (err instanceof GuestWriteForbiddenError) return c.json({ error: 'guest_read_only' }, 403);
    if (isPreviewReadOnlyViolation(err)) return c.json({ error: 'preview_read_only' }, 403);
    if (err instanceof HTTPException) {
      if (err.status >= 500) {
        logTelemetryError('http.request.failed', { requestId, status: err.status });
      }
      return c.json({ error: err.message || 'http_error' }, err.status);
    }
    logTelemetryError('http.request.unhandled', { requestId, status: 500 });
    return c.json({ error: 'internal_error' }, 500);
  });

  // Static + SPA fallback. Skipped in dev — Vite owns the SPA there
  // (see `dev-entry.ts` + the `@hono/vite-dev-server` plugin in
  // `vite.config.ts`). In prod this serves the built `dist/client/`.
  // Must remain the last route so it doesn't shadow `/api/*` handlers.
  if (config.environment !== 'development') {
    attachStaticHandler(app);
  } else {
    // In dev, Hono only sees API, MCP, discovery, and OAuth protocol routes.
    // diverts everything else). Make the API 404 a JSON response to
    // match the prod static handler's contract.
    app.notFound((c) => c.json({ error: 'not_found' }, 404));
  }

  return app;
}
