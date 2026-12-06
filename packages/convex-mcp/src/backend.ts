import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { z } from "zod";

import { readRequestText, RequestTooLarge } from "./body.ts";
import type { ComponentApi } from "./component/_generated/component.ts";
import { authorizationFlow } from "./flow.ts";
import { missingScopes, type ToolCatalog } from "./tools.ts";

export type McpComponent = ComponentApi;
export const identityValidator = v.object({
  userId: v.string(),
  clientId: v.string(),
  grantId: v.string(),
  resource: v.string(),
  scopes: v.array(v.string()),
});
export type McpIdentity = Infer<typeof identityValidator>;
// Arguments of the app's internal `read` query and `execute` mutation. `nonce`
// is unpredictable and unique per call, generated outside the deterministic
// Convex function runtime, e.g. for one-time transfer tokens.
export const toolCallArgs = {
  identity: identityValidator,
  tool: v.string(),
  input: v.any(),
  nonce: v.string(),
};
type ToolCall = { identity: McpIdentity; tool: string; input: unknown; nonce: string };

// Structural ctx types so any query, mutation, or action ctx fits where it may.
export type RunQueryCtx = {
  runQuery<Query extends FunctionReference<"query", "public" | "internal">>(
    query: Query,
    args: FunctionArgs<Query>,
  ): Promise<FunctionReturnType<Query>>;
};
export type RunMutationCtx = RunQueryCtx & {
  runMutation<Mutation extends FunctionReference<"mutation", "public" | "internal">>(
    mutation: Mutation,
    args: FunctionArgs<Mutation>,
  ): Promise<FunctionReturnType<Mutation>>;
};

const failure = z.object({
  code: z.string(),
  message: z.string(),
  status: z.number().int().min(400).max(599),
  scope: z.string().optional(),
});
export type McpFailure = z.infer<typeof failure>;

// Domain errors with an HTTP status. Other errors are reported generically.
export function fail(code: string, message: string, status = 400, scope?: string): never {
  throw new ConvexError({ code, message, status, ...(scope ? { scope } : {}) });
}

export type McpBackendOptions<Ctx extends RunMutationCtx = RunMutationCtx> = {
  component: McpComponent;
  resourceUrl: () => string;
  issuer: () => string;
  // Receives the app's own action ctx, e.g. to call createAuth(ctx).api.getJwks().
  jwks: (ctx: Ctx) => Promise<JSONWebKeySet>;
  tools: ToolCatalog;
  // Runs read-only tools. Omit to run every tool with `execute`.
  read?: FunctionReference<"query", "internal", ToolCall>;
  execute: FunctionReference<"mutation", "internal", ToolCall>;
  // App policy checked on every request, e.g. the account is still allowed.
  validClient?: (ctx: RunQueryCtx, identity: McpIdentity) => Promise<boolean>;
  // Permissions a user may grant. Omit when the app grants every tool.
  scopes?: readonly string[];
  limits?: { requestsPerMinute?: number; toolsPerMinute?: number; activeGrants?: number };
  label?: string;
};

const claims = z.object({
  sub: z.string(),
  azp: z.string(),
  mcp_grant: z.string().min(1),
  scope: z.string(),
});
const rpcBody = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("authorize") }).strict(),
  z.object({ operation: z.literal("tool"), tool: z.string(), input: z.unknown() }).strict(),
]);
const noStore = { "Cache-Control": "no-store" };

function reply(body: McpFailure | unknown, status = 200) {
  return Response.json(body ?? null, {
    status,
    headers: status === 429 ? { ...noStore, "Retry-After": "60" } : noStore,
  });
}
function nonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function failed(code: string, message: string, status: number, scope?: string) {
  return reply({ code, message, status, ...(scope ? { scope } : {}) }, status);
}

export function errorResponse(error: unknown, label: string) {
  if (error instanceof RequestTooLarge) return failed("invalid_arguments", error.message, 413);
  // Validation messages name fields and constraints so the model can retry.
  if (error instanceof z.ZodError)
    return failed(
      "invalid_arguments",
      error.issues
        .map((issue) => `${issue.path.join(".") || "Input"}: ${issue.message}`)
        .join("; "),
      400,
    );
  if (error instanceof SyntaxError) return failed("invalid_arguments", "Invalid request", 400);
  if (error instanceof ConvexError) {
    let data: unknown = error.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        // Plain domain message.
      }
    }
    const parsed = failure.safeParse(data);
    if (parsed.success) return reply(parsed.data, parsed.data.status);
    return failed(
      "operation_failed",
      typeof error.data === "string" ? error.data : "Operation rejected",
      422,
    );
  }
  console.error(`${label} MCP request failed`, error instanceof Error ? error.name : "Unknown");
  return failed("internal_error", "Request could not be completed", 500);
}

export function defineMcpBackend<Ctx extends RunMutationCtx = RunMutationCtx>(
  options: McpBackendOptions<Ctx>,
) {
  const limits = {
    requestsPerMinute: 600,
    toolsPerMinute: 120,
    activeGrants: 20,
    ...options.limits,
  };
  const label = options.label ?? "Convex";
  const { component } = options;
  const grantKey = (identity: McpIdentity) => ({
    grantId: identity.grantId,
    userId: identity.userId,
    clientId: identity.clientId,
    resource: identity.resource,
  });

  // Signature-verified identity, or the response to send instead.
  async function verify(ctx: Ctx, request: Request): Promise<McpIdentity | Response> {
    if (
      !(await ctx.runMutation(component.access.admitRequest, { limit: limits.requestsPerMinute }))
    )
      return failed("rate_limited", "Try again in a minute", 429);
    const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token || token.length > 16_000)
      return failed("unauthorized", "A valid access token is required", 401);
    const resource = options.resourceUrl();
    try {
      const { payload } = await jwtVerify(token, createLocalJWKSet(await options.jwks(ctx)), {
        issuer: options.issuer(),
        audience: resource,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "iat", "sub", "azp", "mcp_grant", "scope"],
      });
      const parsed = claims.parse(payload);
      return {
        userId: parsed.sub,
        clientId: parsed.azp,
        grantId: parsed.mcp_grant,
        resource,
        scopes: parsed.scope.split(" "),
      };
    } catch {
      return failed("unauthorized", "Invalid or expired access token", 401);
    }
  }

  // Scopes this request may use; throws 401 when the grant is no longer live.
  async function authorize(ctx: RunQueryCtx, identity: McpIdentity) {
    const grant = await ctx.runQuery(component.access.check, grantKey(identity));
    if (!grant) fail("unauthorized", "Connection revoked or invalid", 401);
    if (options.validClient && !(await options.validClient(ctx, identity)))
      fail("unauthorized", "Client or account is no longer active", 401);
    const scopes = identity.scopes.filter(
      (scope) =>
        grant.scopes.includes(scope) && (!options.scopes || options.scopes.includes(scope)),
    );
    return {
      grantId: identity.grantId,
      userId: identity.userId,
      scopes,
      has: (scope: string) => scopes.includes(scope),
      require(scope: string) {
        if (!scopes.includes(scope))
          fail("insufficient_scope", "Connection lacks the required permission", 403, scope);
      },
    };
  }

  // Count one tool call against the grant's per-minute budget.
  async function admitTool(ctx: RunMutationCtx, identity: McpIdentity) {
    const admitted = await ctx.runMutation(component.access.admitTool, {
      ...grantKey(identity),
      limit: limits.toolsPerMinute,
    });
    if (admitted === "unauthorized") fail("unauthorized", "Connection revoked or invalid", 401);
    if (admitted === "rate_limited") fail("rate_limited", "Try again in a minute", 429);
  }

  async function rpc(ctx: Ctx, request: Request) {
    const identity = await verify(ctx, request);
    if (identity instanceof Response) return identity;
    try {
      const body = rpcBody.parse(JSON.parse(await readRequestText(request)));
      const access = await authorize(ctx, identity);
      if (body.operation === "authorize") return reply({ scopes: access.scopes });
      const tool = Object.hasOwn(options.tools, body.tool) ? options.tools[body.tool] : undefined;
      if (!tool) return failed("invalid_arguments", "Unknown tool", 400);
      const missing = missingScopes(tool, access.scopes);
      if (missing.length)
        return failed(
          "insufficient_scope",
          "Connection lacks the required permission",
          403,
          missing.join(" "),
        );
      const input = tool.input.parse(body.input);
      await admitTool(ctx, identity);
      const call = { identity, tool: body.tool, input, nonce: nonce() };
      return reply(
        tool.readOnly && options.read
          ? await ctx.runQuery(options.read, call)
          : await ctx.runMutation(options.execute, call),
      );
    } catch (error) {
      return errorResponse(error, label);
    }
  }

  const permitted = (requested: readonly string[]) =>
    options.scopes ? requested.filter((scope) => options.scopes!.includes(scope)) : [...requested];

  // Helpers for an app's consent screen, which owns authentication.
  const grants = {
    async prepare(ctx: RunQueryCtx, userId: string, oauthQuery: string) {
      const flow = authorizationFlow(oauthQuery, options.resourceUrl());
      const grant = await ctx.runQuery(component.grants.forFlow, { userId, flowKey: flow.flowKey });
      return {
        clientId: flow.clientId,
        requestedScopes: permitted(flow.scopes),
        selected: grant && grant.revokedAt === undefined ? grant.scopes : null,
      };
    },
    async select(
      ctx: RunMutationCtx,
      input: { userId: string; oauthQuery: string; clientName: string; scopes: string[] },
    ) {
      const flow = authorizationFlow(input.oauthQuery, options.resourceUrl());
      const allowed = permitted(flow.scopes);
      if (!input.scopes.length || input.scopes.some((scope) => !allowed.includes(scope)))
        throw new ConvexError("Choose a requested permission");
      return ctx.runMutation(component.grants.create, {
        userId: input.userId,
        clientId: flow.clientId,
        clientName: input.clientName,
        flowKey: flow.flowKey,
        resource: flow.resource,
        scopes: input.scopes,
        maxActive: limits.activeGrants,
      });
    },
    async list(ctx: RunQueryCtx, userId: string) {
      return {
        resourceUrl: options.resourceUrl(),
        connections: await ctx.runQuery(component.grants.list, { userId }),
      };
    },
    async revoke(ctx: RunMutationCtx, userId: string, grantId: string) {
      if (!(await ctx.runMutation(component.grants.revoke, { userId, grantId })))
        throw new ConvexError("Connection not found");
    },
    async revokeAll(ctx: RunMutationCtx, userId: string) {
      return ctx.runMutation(component.grants.revokeAll, { userId });
    },
  };

  return { rpc, verify, authorize, admitTool, grants };
}

// Annotate the backend with this type: its tool functions reference it back.
export type McpBackend<Ctx extends RunMutationCtx = RunMutationCtx> = ReturnType<
  typeof defineMcpBackend<Ctx>
>;
