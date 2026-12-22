import { createHash } from 'node:crypto';
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import {
  type IncludedOperation,
  OPERATION_POLICY,
  type OperationPolicy,
  TOOLS,
  operationKey,
} from './operationManifest.ts';

type JsonSchema = Record<string, unknown>;
type Content = Record<string, { schema?: JsonSchema }>;
type OpenApiOperation = {
  summary?: string;
  description?: string;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: { required?: boolean; content?: Content };
  responses?: Record<string, { content?: Content }>;
};
type OpenApiDocument = {
  paths?: Record<string, Record<string, OpenApiOperation>>;
  components?: { schemas?: Record<string, JsonSchema> };
};
type ResponseValidator = {
  safeParseAsync(value: unknown): Promise<{
    success: boolean;
    error?: { message: string };
  }>;
};
type RegistryDefinition = {
  type: string;
  route?: {
    method: string;
    path: string;
    responses?: Record<string, { content?: Record<string, { schema?: ResponseValidator }> }>;
  };
};

export interface RuntimeOperation {
  policy: IncludedOperation;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  validateInput: ValidateFunction;
  validateResponse(status: number, contentType: string, body: unknown): Promise<string | null>;
}

export interface RuntimeTool extends RuntimeOperation {
  operations: readonly RuntimeOperation[];
}

/** OpenAPI 3.0's nullable/exclusive-bound vocabulary is not JSON Schema. */
export function toJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toJsonSchema);
  if (!value || typeof value !== 'object') return value;
  const source = value as JsonSchema;
  const converted: JsonSchema = {};
  for (const [key, child] of Object.entries(source)) {
    if (key === 'nullable' && typeof child === 'boolean') continue;
    if ((key === 'exclusiveMinimum' || key === 'exclusiveMaximum') && typeof child === 'boolean') {
      continue;
    }
    if ((key === 'oneOf' || key === 'anyOf') && Array.isArray(child)) {
      // zod-openapi appends { nullable: true } for a null-only union
      // alternative. At this position it is not an unconstrained nullable
      // field: treating it as {} makes every valid oneOf value match twice.
      converted[key] = child.map((branch) =>
        branch &&
        typeof branch === 'object' &&
        !Array.isArray(branch) &&
        Object.keys(branch).length === 1 &&
        branch.nullable === true
          ? { type: 'null' }
          : toJsonSchema(branch),
      );
      continue;
    }
    converted[key] =
      key === '$ref' && typeof child === 'string'
        ? child.replace(/^#\/components\/schemas\//, '#/$defs/')
        : toJsonSchema(child);
  }
  for (const bound of ['Minimum', 'Maximum'] as const) {
    const inclusive = bound.toLowerCase();
    if (source[`exclusive${bound}`] === true && typeof source[inclusive] === 'number') {
      converted[`exclusive${bound}`] = source[inclusive];
      delete converted[inclusive];
    }
  }
  return source.nullable === true ? { anyOf: [converted, { type: 'null' }] } : converted;
}

function bundled(schema: JsonSchema, definitions: Record<string, JsonSchema>): JsonSchema {
  const selected: Record<string, JsonSchema> = {};
  const visited = new Set<string>();
  const scan = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(scan);
    } else if (value && typeof value === 'object') {
      const object = value as JsonSchema;
      if (typeof object.$ref === 'string') {
        const match = /^#\/components\/schemas\/(.+)$/.exec(object.$ref);
        if (!match?.[1]) throw new Error(`Unsupported MCP schema reference: ${object.$ref}`);
        const pointer = match[1];
        const name = pointer.replace(/~1/g, '/').replace(/~0/g, '~');
        if (!visited.has(name)) {
          const definition = definitions[name];
          if (!definition) throw new Error(`Missing MCP schema definition: ${name}`);
          visited.add(name);
          selected[name] = definition;
          scan(definition);
        }
      }
      Object.values(object).forEach(scan);
    }
  };
  scan(schema);
  return toJsonSchema({ ...schema, ...(visited.size ? { $defs: selected } : {}) }) as JsonSchema;
}

function requestSchema(
  operation: OpenApiOperation,
  definitions: Record<string, JsonSchema>,
  policy: IncludedOperation,
): JsonSchema {
  const properties: JsonSchema = {};
  const required: string[] = [];
  if (policy.action) {
    properties.action = { type: 'string', const: policy.action };
    required.push('action');
  }
  for (const location of ['path', 'query'] as const) {
    const fields: JsonSchema = {};
    const requiredFields: string[] = [];
    for (const parameter of operation.parameters ?? []) {
      if (parameter.in !== location || typeof parameter.name !== 'string') continue;
      fields[parameter.name] = parameter.schema ?? {};
      if (parameter.required === true) requiredFields.push(parameter.name);
    }
    if (Object.keys(fields).length) {
      properties[location] = {
        type: 'object',
        properties: fields,
        required: requiredFields,
        additionalProperties: false,
      };
      if (requiredFields.length) required.push(location);
    }
  }
  const bodyContents = Object.values(operation.requestBody?.content ?? {});
  if (bodyContents.length) {
    // Sunbolt's player API accepts JSON request bodies, including the YAML import
    // envelope. New media types need an explicit executor mapping, not guessing.
    const content = operation.requestBody?.content?.['application/json'];
    if (!content?.schema) throw new Error('MCP request body needs an explicit JSON media mapping');
    properties.body = content.schema;
    if (operation.requestBody?.required) required.push('body');
  }
  if (policy.method !== 'GET' && !policy.path.startsWith('/api/v1/media/')) {
    properties.idempotencyKey = {
      type: 'string',
      minLength: 1,
      maxLength: 200,
      description: 'Stable mutation retry key. Reuse only with identical input.',
    };
  }
  return bundled(
    { type: 'object', properties, required, additionalProperties: false },
    definitions,
  );
}

// Hono middleware and authorization helpers can return these errors even when
// an individual resource's OpenAPI response list omits that status. Preserve
// their full payload (including field issues), never turn a 403 into a schema error.
const sharedErrorBody: JsonSchema = {
  type: 'object',
  properties: { error: { type: 'string' } },
  required: ['error'],
};

/**
 * MCP mutations deliberately acknowledge the committed write without echoing
 * the REST resource representation. Many REST writes return an entire
 * character or campaign so browser callers can refresh immediately; embedding
 * those schemas in every delegated write made tools/list repeat tens of
 * kilobytes per operation and pushed unrelated state into the model context.
 *
 * The shared handler response is still validated against its complete OpenAPI
 * and Zod contract before the transport projects it to this acknowledgement.
 */
const mutationAcknowledgementBody: JsonSchema = {
  type: 'object',
  properties: {
    acknowledged: {
      const: true,
      description: 'The delegated mutation committed successfully.',
    },
    resourceId: {
      type: 'string',
      format: 'uuid',
      description: 'The most specific affected resource id, when one is available.',
    },
    revision: {
      type: 'integer',
      minimum: 0,
      description: 'The affected resource revision, when the REST result exposes one.',
    },
  },
  required: ['acknowledged'],
  additionalProperties: false,
};

function outputSchema(
  operation: OpenApiOperation,
  definitions: Record<string, JsonSchema>,
  policy: IncludedOperation,
): JsonSchema {
  if (policy.resultMode === 'compact-mutation-ack') {
    return {
      type: 'object',
      properties: {
        status: { type: 'integer', minimum: 100, maximum: 599 },
        contentType: { type: ['string', 'null'] },
        body: {},
      },
      required: ['status', 'contentType', 'body'],
      additionalProperties: false,
      anyOf: [
        {
          properties: {
            status: { type: 'integer', minimum: 200, maximum: 299 },
            contentType: { const: 'application/json' },
            body: mutationAcknowledgementBody,
          },
        },
        {
          properties: {
            status: { type: 'integer', minimum: 400, maximum: 599 },
            body: sharedErrorBody,
          },
        },
      ],
    };
  }
  const variants: JsonSchema[] = [];
  for (const [status, response] of Object.entries(operation.responses ?? {})) {
    const statusSchema = /^\d{3}$/.test(status) ? { const: Number(status) } : { type: 'integer' };
    const contents = Object.entries(response.content ?? {});
    if (!contents.length) {
      variants.push({ properties: { status: statusSchema, body: { type: 'null' } } });
    }
    for (const [, content] of contents) {
      if (!content.schema) throw new Error(`Missing output schema for response ${status}`);
      variants.push({ properties: { status: statusSchema, body: content.schema } });
    }
  }
  variants.push({
    properties: {
      status: { type: 'integer', minimum: 400, maximum: 599 },
      body: sharedErrorBody,
    },
  });
  return bundled(
    {
      type: 'object',
      properties: {
        status: { type: 'integer', minimum: 100, maximum: 599 },
        contentType: { type: ['string', 'null'] },
        body: {},
      },
      required: ['status', 'contentType', 'body'],
      additionalProperties: false,
      anyOf: variants,
    },
    definitions,
  );
}

function mediaType(value: string): string {
  return value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

// Many sub-resource writes return the same character-detail schema. Reuse
// validators rather than compiling that large graph once for every tool/app.
const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
for (const format of ['int32', 'int64', 'float', 'double']) ajv.addFormat(format, true);
const compiled = new Map<string, ValidateFunction>();
function compile(schema: JsonSchema): ValidateFunction {
  const key = JSON.stringify(schema);
  const cached = compiled.get(key);
  if (cached) return cached;
  const validator = ajv.compile(schema);
  ajv.removeSchema(schema);
  if (compiled.size >= 512) {
    const oldest = compiled.keys().next().value;
    if (oldest !== undefined) compiled.delete(oldest);
  }
  compiled.set(key, validator);
  return validator;
}

// Response schemas for different operations share one large component graph
// (character detail above all). Compiling a bundled copy per operation made each
// tool pay a ~100 ms first-call compile; instead register the converted
// components once and let every response validator `$ref` into them, so ajv
// compiles each component a single time per document.
const sharedDefinitionIds = new WeakMap<object, string>();
function sharedDefinitions(definitions: Record<string, JsonSchema>): string {
  let id = sharedDefinitionIds.get(definitions);
  if (id) return id;
  // Content-derived, so every app built from the same components in this
  // process (tests build many) reuses the already compiled validators.
  const $defs = toJsonSchema(definitions) as JsonSchema;
  id = `urn:sunbolt:mcp-components:${createHash('sha256').update(JSON.stringify($defs)).digest('hex')}`;
  if (!ajv.getSchema(id)) ajv.addSchema({ $id: id, $defs });
  sharedDefinitionIds.set(definitions, id);
  return id;
}

function sharedRefs(value: unknown, id: string): unknown {
  if (Array.isArray(value)) return value.map((entry) => sharedRefs(entry, id));
  if (!value || typeof value !== 'object') return value;
  const converted: JsonSchema = {};
  for (const [key, child] of Object.entries(value as JsonSchema)) {
    converted[key] =
      key === '$ref' && typeof child === 'string' && child.startsWith('#/$defs/')
        ? `${id}${child}`
        : sharedRefs(child, id);
  }
  return converted;
}

function responseSchema(schema: JsonSchema, definitions: Record<string, JsonSchema>): JsonSchema {
  // bundled() still validates that every referenced component exists.
  const { $defs: _bundledDefs, ...root } = bundled(schema, definitions);
  return sharedRefs(root, sharedDefinitions(definitions)) as JsonSchema;
}

export function buildToolCatalog(
  rawDocument: unknown,
  registryDefinitions: readonly unknown[] = [],
  policies: readonly IncludedOperation[] = TOOLS,
): RuntimeTool[] {
  const document = rawDocument as OpenApiDocument;
  const definitions = document.components?.schemas ?? {};
  const genericError = compile(sharedErrorBody);
  const registry = registryDefinitions as readonly RegistryDefinition[];
  const operations = policies.map((policy) => {
    const operation = document.paths?.[policy.path]?.[policy.method.toLowerCase()];
    if (!operation)
      throw new Error(
        `MCP manifest references missing operation ${operationKey(policy.method, policy.path)}`,
      );
    const original = registry.find(
      (entry) =>
        entry.type === 'route' &&
        entry.route?.method.toUpperCase() === policy.method &&
        entry.route.path === policy.path,
    )?.route;
    const inputSchema = requestSchema(operation, definitions, policy);
    const output = outputSchema(operation, definitions, policy);
    // Compile the advertised output too: a valid response validator is not
    // enough if clients cannot compile the actual tools/list definition.
    compile(output);
    const responseValidators = new Map<string, ValidateFunction>();
    for (const [status, response] of Object.entries(operation.responses ?? {})) {
      for (const [type, content] of Object.entries(response.content ?? {})) {
        if (content.schema)
          responseValidators.set(
            `${status}:${type}`,
            compile(responseSchema(content.schema, definitions)),
          );
      }
    }
    return {
      policy,
      description: operation.description ?? operation.summary ?? `${policy.method} ${policy.path}`,
      inputSchema,
      outputSchema: output,
      validateInput: compile(inputSchema),
      async validateResponse(status, contentType, body) {
        const statusKey = operation.responses?.[status] ? String(status) : 'default';
        const response = operation.responses?.[statusKey];
        const type = mediaType(contentType);
        if (response && !Object.keys(response.content ?? {}).length) {
          return body === null ? null : `Response ${status} must have no body`;
        }
        const validator = responseValidators.get(`${statusKey}:${type}`);
        if (!validator) {
          if (status >= 400 && status <= 599 && type === 'application/json' && genericError(body))
            return null;
          return `OpenAPI has no ${status} ${type || '(no content type)'} response contract`;
        }
        if (!validator(body)) return ajv.errorsText(validator.errors, { separator: '; ' });
        const schema = original?.responses?.[statusKey]?.content?.[type]?.schema;
        if (schema?.safeParseAsync) {
          const result = await schema.safeParseAsync(body);
          if (!result.success)
            return result.error?.message ?? 'Response failed shared Zod validation';
        }
        return null;
      },
    } satisfies RuntimeOperation;
  });
  return groupOperations(operations);
}

/** Hoist canonical refs: refs inside anyOf still resolve against the root. */
function schemaUnion(schemas: readonly JsonSchema[]): JsonSchema {
  const definitions: JsonSchema = {};
  const unique = [...new Map(schemas.map((schema) => [JSON.stringify(schema), schema])).values()];
  if (unique.length === 1 && unique[0]) return unique[0];
  const anyOf = unique.map(({ $defs, ...schema }) => {
    Object.assign(definitions, $defs);
    return schema;
  });
  return {
    type: 'object',
    anyOf,
    ...(Object.keys(definitions).length ? { $defs: definitions } : {}),
  };
}

function groupOperations(operations: readonly RuntimeOperation[]): RuntimeTool[] {
  const groups = new Map<string, RuntimeOperation[]>();
  for (const operation of operations) {
    const members = groups.get(operation.policy.tool) ?? [];
    members.push(operation);
    groups.set(operation.policy.tool, members);
  }
  return [...groups.values()].map((members) => {
    const first = members[0];
    if (!first) throw new Error('Empty MCP tool group');
    if (members.length === 1) return { ...first, operations: members };
    const actions = members.map((entry) => entry.policy.action);
    if (actions.some((action) => !action) || new Set(actions).size !== actions.length)
      throw new Error(`MCP tool ${first.policy.tool} requires distinct explicit actions`);
    const inputSchema = schemaUnion(members.map((entry) => entry.inputSchema));
    const outputSchema = schemaUnion(members.map((entry) => entry.outputSchema));
    compile(outputSchema);
    return {
      ...first,
      operations: members,
      description: members
        .map((entry) => `${entry.policy.action}: ${entry.description}`)
        .join('\n'),
      inputSchema,
      outputSchema,
      validateInput: compile(inputSchema),
      // The discovery union is not a dispatch validator. Fail closed if a
      // caller forgets to select the action's canonical response contract.
      async validateResponse() {
        return 'Select a tool action before validating its response';
      },
    };
  });
}

export function operationForInput(
  tool: RuntimeTool,
  input: { action?: unknown },
): RuntimeOperation | undefined {
  return tool.operations.find((entry) => entry.policy.action === input.action);
}

/** Read-only delegates see only read branches, including their schemas/hints. */
export function toolsForScopes(
  tools: readonly RuntimeTool[],
  scopes: readonly string[],
): RuntimeTool[] {
  return groupOperations(
    tools.flatMap((tool) => tool.operations.filter((entry) => scopes.includes(entry.policy.scope))),
  );
}

export function assertExactCoverage(
  rawDocument: unknown,
  policies: readonly OperationPolicy[] = OPERATION_POLICY,
): void {
  const document = rawDocument as OpenApiDocument;
  const emitted = new Set<string>();
  for (const [path, pathItem] of Object.entries(document.paths ?? {})) {
    for (const method of Object.keys(pathItem)) {
      if (!['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'].includes(method))
        continue;
      emitted.add(operationKey(method, path));
    }
  }
  const keys = policies.map((entry) => operationKey(entry.method, entry.path));
  const mapped = new Set(keys);
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  const missing = [...emitted].filter((key) => !mapped.has(key));
  const removed = [...mapped].filter((key) => !emitted.has(key));
  const names = policies.flatMap((entry) => (entry.kind === 'tool' ? [entry.tool] : []));
  const collisions = [...new Set(names)].filter((name) => {
    const members = policies.filter(
      (entry): entry is IncludedOperation => entry.kind === 'tool' && entry.tool === name,
    );
    if (members.length === 1) return false;
    const actions = members.map((entry) => entry.action);
    return actions.some((action) => !action) || new Set(actions).size !== actions.length;
  });
  if (missing.length || removed.length || collisions.length || duplicates.length) {
    throw new Error(
      `MCP coverage drift\nmissing: ${missing.join(', ') || '(none)'}\nremoved: ${removed.join(', ') || '(none)'}\nduplicates: ${duplicates.join(', ') || '(none)'}\ncollisions: ${[...new Set(collisions)].join(', ') || '(none)'}`,
    );
  }
}
