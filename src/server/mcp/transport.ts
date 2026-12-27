import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  WebStandardStreamableHTTPServerTransport,
  createMcpHandler as createProtocolHandler,
  isLegacyRequest,
} from '@modelcontextprotocol/server';
import type { ListToolsResult } from '@modelcontextprotocol/server';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { z } from 'zod';
import type { AppConfig } from '../config.ts';
import {
  OAuthError,
  type OAuthPrincipal,
  mcpResource,
  resolveOAuthAccessToken,
} from '../oauth/service.ts';
import type { AppEnv } from '../openapi/app.ts';
import { logTelemetryEvent, logUserActivity } from '../telemetry.ts';
import {
  type RuntimeTool,
  buildToolCatalog,
  operationForInput,
  toolsForScopes,
} from './catalog.ts';
import { type OperationInput, executeOperation } from './executor.ts';
import type { IncludedOperation } from './operationManifest.ts';
import { SKILL_URI_PREFIX, loadWorkflowSkills } from './skills.ts';
import {
  CHARACTER_UI_URI,
  characterUiMetadata,
  characterUiResource,
  readCharacterUi,
} from './ui.ts';

export const MAX_MCP_BODY_BYTES = 14 * 1024 * 1024;
// Larger image envelopes need a process-wide bound, not only per-user rates.
let activeMcpRequests = 0;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 120;
const rate = new Map<string, { startedAt: number; count: number }>();

export class McpBodyError extends Error {
  constructor(
    readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

/** Stop reading as soon as the limit is crossed, including chunked bodies with
 * no Content-Length. Call before a framework JSON parser buffers the request. */
export async function readBoundedMcpJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_MCP_BODY_BYTES) throw new McpBodyError(413, 'Request body too large');
  if (!request.body) throw new McpBodyError(400, 'Parse error');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_MCP_BODY_BYTES) {
        await reader.cancel();
        throw new McpBodyError(413, 'Request body too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new McpBodyError(400, 'Parse error');
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', ...headers },
  });
}

function challenge(resource: string, error?: string, scope?: string): string {
  const metadata = new URL('/.well-known/oauth-protected-resource/mcp', resource).href;
  const fields = [`Bearer resource_metadata="${metadata}"`];
  if (error) fields.push(`error="${error}"`);
  if (scope) fields.push(`scope="${scope}"`);
  return fields.join(', ');
}

function consumeRate(key: string): boolean {
  const now = Date.now();
  for (const [name, entry] of rate) {
    if (now - entry.startedAt >= RATE_WINDOW_MS) rate.delete(name);
  }
  const current = rate.get(key);
  if (!current) {
    if (rate.size >= 10_000) return false;
    rate.set(key, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= RATE_MAX;
}

/** Shared by discovery and the checked-in snapshot so hints cannot drift. */
export function describeMcpTool(entry: RuntimeTool, uiEnabled = true) {
  const policies = entry.operations.map((operation) => operation.policy);
  const grouped = policies.some((policy) => policy.action);
  return {
    name: entry.policy.tool,
    description: entry.description,
    inputSchema: entry.inputSchema,
    outputSchema: entry.outputSchema,
    annotations: {
      readOnlyHint: policies.every((policy) => policy.method === 'GET'),
      destructiveHint: policies.some((policy) => policy.destructive),
      idempotentHint: policies.every((policy) => policy.method === 'GET'),
      openWorldHint: policies.some((policy) => policy.openWorld),
    },
    _meta: {
      ...(uiEnabled ? characterUiMetadata(entry.policy.tool) : {}),
      ...(grouped
        ? {
            actions: policies.map((policy) => ({
              action: policy.action,
              requiredScope: policy.scope,
              operation: `${policy.method} ${policy.path}`,
              resultMode: policy.resultMode,
            })),
          }
        : {
            requiredScope: entry.policy.scope,
            operation: `${entry.policy.method} ${entry.policy.path}`,
            resultMode: entry.policy.resultMode,
          }),
    },
  };
}

const toolCallEnvelope = z.object({
  method: z.literal('tools/call'),
  params: z.looseObject({
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
});
const resourceReadEnvelope = z.object({
  method: z.literal('resources/read'),
  params: z.looseObject({ uri: z.string() }),
});

const INSTRUCTIONS = [
  'Tools cover the Sunbolt player API; task tools have explicit typed actions. Mutations return a compact acknowledgement; use a read action or tool for refreshed state.',
  'To add or import campaign library content (skills, traits, spells, equipment, races, maneuvers, books), use write_library_entries, which takes the lines a GURPS book prints and can check a batch before writing it. Follow the skill at skill://gpc-library-authoring/SKILL.md, and call get_library_line_reference for the lines each kind of entry has. Other Sunbolt workflows have skills too; skills/list names them.',
  'Image uploads combine metadata and bytes in one call: reuse clientUploadId and identical content after a lost response, then attach resourceId through a character/campaign update. Non-media mutations accept idempotencyKey; reuse it after a lost response.',
].join('\n\n');

type Dependencies = {
  resolvePrincipal: typeof resolveOAuthAccessToken;
  execute: typeof executeOperation;
  readUi?: typeof readCharacterUi;
  loadSkills?: typeof loadWorkflowSkills;
};
interface SessionExtra {
  readonly principal: OAuthPrincipal;
  readonly skills: SkillCatalog;
}

export interface MutationAcknowledgement {
  acknowledged: true;
  resourceId?: string;
  revision?: number;
}

const nestedResourceKeys = [
  'trait',
  'skill',
  'spell',
  'language',
  'technique',
  'item',
  'combat',
  'combatant',
  'effect',
  'entry',
  'invitation',
  'notification',
  'encounter',
  'character',
  'campaign',
] as const;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Keep successful delegated writes small and stable. The complete REST body is
 * validated before this projection, so this function is only an agent-facing
 * acknowledgement builder, never a substitute for the canonical contract.
 */
export function mutationAcknowledgement(
  body: unknown,
  input: OperationInput,
  operation: Pick<IncludedOperation, 'method' | 'path'>,
): MutationAcknowledgement {
  const root = record(body);
  let resource = root;
  if (root && typeof root.id !== 'string') {
    resource = null;
    for (const key of nestedResourceKeys) {
      const candidate = record(root[key]);
      if (candidate && typeof candidate.id === 'string') {
        resource = candidate;
        break;
      }
    }
  }

  // Caller property order has no meaning. The canonical route determines the
  // most specific target, including deletes that return a refreshed parent.
  // Media lookup can address an upload by its retry alias. That alias is never
  // an asset ID; only the validated manifest identifies the affected asset.
  const uploadAlias =
    operation.path === '/api/v1/media/uploads/{id}' && input.query?.lookup === 'clientUploadId';
  let targetId: string | undefined;
  for (const match of operation.path.matchAll(/\{([^}]+)\}/g)) {
    const name = match[1];
    const value = name ? input.path?.[name] : undefined;
    if (!uploadAlias && name && /id$/i.test(name) && typeof value === 'string') {
      targetId = value;
    }
  }
  const returnedId = resource && typeof resource.id === 'string' ? resource.id : undefined;
  const resourceId =
    operation.method === 'DELETE' ? (targetId ?? returnedId) : (returnedId ?? targetId);
  // A parent's revision must never be attributed to a deleted child.
  const revision = returnedId === resourceId ? resource?.revision : undefined;
  return {
    acknowledged: true,
    ...(resourceId ? { resourceId } : {}),
    ...(typeof revision === 'number' && Number.isInteger(revision) && revision >= 0
      ? { revision }
      : {}),
  };
}

export function createMcpHandler(
  config: AppConfig,
  app: OpenAPIHono<AppEnv>,
  openApiDocument: unknown,
  dependencies: Dependencies = {
    resolvePrincipal: resolveOAuthAccessToken,
    execute: executeOperation,
  },
): (request: Request, parsedBody?: unknown) => Promise<Response> {
  const resource = mcpResource(config);
  const tools = buildToolCatalog(openApiDocument, app.openAPIRegistry.definitions);
  const byName = new Map(tools.map((entry) => [entry.policy.tool, entry]));

  const buildServer = (principal: OAuthPrincipal, skills: SkillCatalog): McpServer => {
    const mcp = new McpServer(
      {
        name: 'sunbolt',
        title: 'Sunbolt',
        version: '0.1.0',
        // Same-origin icons let MCP clients show the Sunbolt mark beside the connector.
        icons: [192, 256, 512].map((size) => ({
          src: new URL(`/icon-${size}.png`, resource).href,
          mimeType: 'image/png',
          sizes: [`${size}x${size}`],
        })),
      },
      {
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        extensions: [skills],
        instructions: INSTRUCTIONS,
      },
    );
    const { server } = mcp;
    // Tools are described and dispatched from the operation catalog, not registered one by one.
    server.setRequestHandler(
      'tools/list',
      async () =>
        ({
          tools: toolsForScopes(tools, principal.scopes).map((tool) =>
            describeMcpTool(tool, principal.experimentalMcpUi),
          ),
        }) as unknown as ListToolsResult,
    );
    // Skills are announced by skills/list; this list keeps to the character card.
    server.use('resources/list', async () => ({
      resources:
        principal.experimentalMcpUi && principal.scopes.includes('gpc:read')
          ? [characterUiResource]
          : [],
    }));
    server.use('resources/read', async (request, context, next) => {
      const uri = String(request.params?.uri);
      if (uri.startsWith(SKILL_URI_PREFIX)) return next(request, context);
      if (!principal.experimentalMcpUi || uri !== CHARACTER_UI_URI)
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown UI resource');
      try {
        return await (dependencies.readUi ?? readCharacterUi)();
      } catch {
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          'Character UI bundle unavailable; build the MCP UI assets',
        );
      }
    });
    server.setRequestHandler('tools/call', async (toolCall) => {
      const tool = byName.get(toolCall.params.name);
      if (!tool) {
        logTelemetryEvent('mcp.tool.failed', { reason: 'unknown_tool' }, 'WARN');
        return toolError('unknown_tool', 'Unknown tool');
      }
      const input = (toolCall.params.arguments ?? {}) as OperationInput;
      if (!tool.validateInput(input)) {
        logTelemetryEvent(
          'mcp.tool.failed',
          { reason: 'invalid_input', tool: tool.policy.tool },
          'WARN',
        );
        return toolError(
          'validation_error',
          `Invalid tool input: ${JSON.stringify(tool.validateInput.errors)}`,
          422,
        );
      }
      const runtime = operationForInput(tool, input);
      if (!runtime) return toolError('validation_error', 'Unknown tool action', 422);
      if (!principal.scopes.includes(runtime.policy.scope))
        return toolError('insufficient_scope', 'Additional consent required', 403);
      try {
        // The executor owns the database deadline and transaction settlement.
        // Do not race it against a timer that leaves an unseen mutation running.
        const response = await dependencies.execute(
          app,
          {
            user: principal.user,
            oauthClientDbId: principal.clientDbId,
            oauthClientId: principal.clientId,
            oauthGrantId: principal.grantId,
            scopes: principal.scopes,
          },
          runtime.policy,
          input,
        );
        const contentType = response.headers.get('content-type') ?? '';
        const text = await response.text();
        const body: unknown =
          text.length === 0 ? null : contentType.includes('json') ? JSON.parse(text) : text;
        const violation = await runtime.validateResponse(response.status, contentType, body);
        if (violation) {
          logTelemetryEvent(
            'mcp.tool.failed',
            { reason: 'response_contract', tool: tool.policy.tool },
            'ERROR',
          );
          return toolError(
            'response_contract_error',
            'The operation returned an invalid response',
            500,
          );
        }
        if (!response.ok)
          logTelemetryEvent(
            'mcp.tool.failed',
            { reason: 'operation_response', tool: tool.policy.tool, status: response.status },
            response.status >= 500 ? 'ERROR' : 'WARN',
          );
        if (response.ok) logUserActivity(principal.user.id, 'mcp');
        const acknowledged = response.ok && runtime.policy.resultMode === 'compact-mutation-ack';
        const resultBody = acknowledged
          ? mutationAcknowledgement(body, input, runtime.policy)
          : body;
        const resultContentType = acknowledged ? 'application/json' : contentType || null;
        const resultText = response.ok
          ? `HTTP ${response.status}; result is available in structuredContent.`
          : text || `HTTP ${response.status}`;
        return {
          content: [{ type: 'text', text: resultText }],
          structuredContent: {
            status: response.status,
            contentType: resultContentType,
            body: resultBody,
          },
          ...(response.ok ? {} : { isError: true }),
        };
      } catch {
        logTelemetryEvent(
          'mcp.tool.failed',
          { reason: 'operation_exception', tool: tool.policy.tool },
          'ERROR',
        );
        return toolError(
          'operation_failed',
          'The operation could not be completed. Reuse the same idempotency key to check a mutation outcome; otherwise refresh the affected data before trying again.',
          500,
        );
      }
    });
    return mcp;
  };
  // Clients on 2026-07-28 send no handshake; the SDK answers their discovery and envelope rules.
  const modern = createProtocolHandler(
    ({ authInfo }) => {
      const { principal, skills } = authInfo?.extra as unknown as SessionExtra;
      return buildServer(principal, skills);
    },
    { legacy: 'reject', maxSubscriptions: 0 },
  );

  const handle = async (request: Request, routeParsedBody?: unknown): Promise<Response> => {
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(resource).origin && !config.corsOrigins.includes(origin)) {
      return json({ error: 'invalid_origin' }, 403);
    }
    if (request.method !== 'POST') {
      return json(
        {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Stateless MCP supports POST only' },
          id: null,
        },
        405,
        { allow: 'POST' },
      );
    }
    const token = /^Bearer\s+(.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]?.trim();
    if (!token)
      return json({ error: 'unauthorized' }, 401, { 'www-authenticate': challenge(resource) });
    let principal: OAuthPrincipal;
    try {
      principal = await dependencies.resolvePrincipal(config, token, resource);
    } catch (error) {
      if (error instanceof OAuthError) {
        return json({ error: 'invalid_token' }, 401, {
          'www-authenticate': challenge(resource, 'invalid_token'),
        });
      }
      // A storage outage is not a rejected credential: clients must not discard
      // a valid connection because the server could not verify it temporarily.
      return json({ error: 'temporarily_unavailable' }, 503);
    }
    if (!consumeRate(`${principal.user.id}:${principal.clientId}`)) {
      return json({ error: 'rate_limited' }, 429, { 'retry-after': '60' });
    }
    if (
      request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
      'application/json'
    ) {
      return json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32000, message: 'Content-Type must be application/json' },
        },
        415,
      );
    }
    let parsedBody = routeParsedBody;
    try {
      if (parsedBody === undefined) parsedBody = await readBoundedMcpJson(request);
      else if (
        new TextEncoder().encode(JSON.stringify(parsedBody)).byteLength > MAX_MCP_BODY_BYTES
      ) {
        throw new McpBodyError(413, 'Request body too large');
      }
    } catch (error) {
      if (error instanceof McpBodyError) {
        return json(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: error.status === 400 ? -32700 : -32000, message: error.message },
          },
          error.status,
        );
      }
      return json({ error: 'request_interrupted' }, 400);
    }

    // OAuth challenges belong on HTTP responses, before SDK tool dispatch. Only
    // inspect a valid tools/call envelope; the SDK diagnoses malformed envelopes.
    const call = toolCallEnvelope.safeParse(parsedBody);
    if (call.success) {
      const entry = byName.get(call.data.params.name);
      const operation = entry && operationForInput(entry, call.data.params.arguments ?? {});
      if (operation && !principal.scopes.includes(operation.policy.scope)) {
        return json({ error: 'insufficient_scope' }, 403, {
          'www-authenticate': challenge(resource, 'insufficient_scope', operation.policy.scope),
        });
      }
    }

    // Skills are published instructions, not player data: any approved client may read them.
    const reading = resourceReadEnvelope.safeParse(parsedBody);
    if (
      reading.success &&
      !reading.data.params.uri.startsWith(SKILL_URI_PREFIX) &&
      !principal.scopes.includes('gpc:read')
    ) {
      return json({ error: 'insufficient_scope' }, 403, {
        'www-authenticate': challenge(resource, 'insufficient_scope', 'gpc:read'),
      });
    }

    let server: McpServer | undefined;
    try {
      const skills = await (dependencies.loadSkills ?? loadWorkflowSkills)();
      const extra: SessionExtra = { principal, skills };
      const options = {
        parsedBody,
        authInfo: {
          token,
          clientId: principal.clientId,
          scopes: principal.scopes,
          expiresAt: Math.floor(principal.expiresAt.getTime() / 1000),
          resource: new URL(principal.resource),
          extra: { ...extra },
        },
      };
      let response: Response;
      if (await isLegacyRequest(request, parsedBody)) {
        server = buildServer(principal, skills);
        const transport = new WebStandardStreamableHTTPServerTransport({
          enableJsonResponse: true,
        });
        await server.connect(transport);
        response = await transport.handleRequest(request, options);
      } else response = await modern.fetch(request, options);
      const headers = new Headers(response.headers);
      headers.set('cache-control', 'no-store');
      headers.set('access-control-expose-headers', 'WWW-Authenticate, MCP-Protocol-Version');
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return json(
        { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } },
        500,
      );
    } finally {
      await server?.close();
    }
  };
  return async (request, parsedBody) => {
    if (activeMcpRequests >= 4)
      return json({ error: 'temporarily_unavailable' }, 503, { 'retry-after': '1' });
    activeMcpRequests++;
    try {
      return await handle(request, parsedBody);
    } finally {
      activeMcpRequests--;
    }
  };
}

function toolError(code: string, message: string, status = 400) {
  return {
    content: [{ type: 'text' as const, text: `${code}: ${message}` }],
    structuredContent: { status, contentType: 'application/json', body: { error: code, message } },
    isError: true,
  };
}
