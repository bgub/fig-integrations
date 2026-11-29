import { createMcpHandler, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";

import { readRequestText, RequestTooLarge } from "./body.ts";
import { missingScopes, toolAnnotations, type ToolCatalog, type ToolDefinition } from "./tools.ts";

type Rpc = (body: unknown, headers?: Record<string, string>) => Promise<Response>;
type ToolResult = CallToolResult;
// A tool executed by the web server instead of Convex, e.g. a third-party API.
export type LocalTool = ToolDefinition & {
  execute: (input: Record<string, unknown>) => Promise<ToolResult>;
};
export type LocalToolContext = {
  // Calls the Convex RPC endpoint with the request's credentials.
  rpc: Rpc;
  authorization: string;
  scopes: string[];
  signal: AbortSignal;
};

export type McpHandlerOptions = {
  // Public URL of the MCP endpoint, e.g. https://example.com/mcp.
  resourceUrl: string;
  resourceName: string;
  authorizationServerUrl: string;
  // The Convex HTTP action created with defineMcpBackend().rpc.
  rpcUrl: string;
  tools: ToolCatalog;
  localTools?: (context: LocalToolContext) => Record<string, LocalTool>;
  // Advertised scopes; offline_access is added.
  scopes?: readonly string[];
  server: { name: string; version: string };
  allowedOrigins?: string[];
  fetch?: typeof fetch;
  // "reject" refuses clients that only speak the superseded stateless protocol.
  legacy?: "stateless" | "reject";
};

const failure = z.object({ code: z.string(), message: z.string() }).partial();
const messages: Record<number, string> = {
  401: "Connection revoked or expired. Reconnect this app.",
  403: "This connection lacks the required permission.",
  404: "Not found. Check the ID and try again.",
  429: "Too many requests. Try again in a minute.",
};

function text(value: string, isError = false): ToolResult {
  return { content: [{ type: "text", text: value }], ...(isError && { isError }) };
}
export function jsonResult(value: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    ...(value && typeof value === "object" && !Array.isArray(value)
      ? { structuredContent: value as Record<string, unknown> }
      : {}),
  };
}
export function errorResult(message: string) {
  return text(message, true);
}

// Turn an RPC response into tool output with a message the model can act on.
export async function toolResponse(response: Response): Promise<ToolResult> {
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return jsonResult(body);
  const parsed = failure.safeParse(body);
  const known = parsed.success && parsed.data.message;
  if (response.status === 422 || response.status === 400 || response.status === 404)
    return errorResult(
      known || messages[response.status] || "Operation rejected. Check the arguments.",
    );
  return errorResult(
    messages[response.status] ?? "Could not complete the operation. Please try again.",
  );
}

export function createMcpWebHandler(options: McpHandlerOptions) {
  const resource = new URL(options.resourceUrl);
  const metadataUrl = new URL(
    `/.well-known/oauth-protected-resource${resource.pathname}`,
    resource.origin,
  ).href;
  const fetcher = options.fetch ?? fetch;
  const origins = new Set([resource.origin, ...(options.allowedOrigins ?? [])]);
  const challenge = (status: 401 | 403, scope?: string) =>
    Response.json(
      { error: status === 401 ? "invalid_token" : "insufficient_scope" },
      {
        status,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl}"${scope ? `, error="insufficient_scope", scope="${scope}"` : ""}`,
        },
      },
    );

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("origin");
    if (url.host !== resource.host || (origin && !origins.has(origin)))
      return new Response("Forbidden origin or host", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (
      request.method === "GET" &&
      [
        "/.well-known/oauth-protected-resource",
        `/.well-known/oauth-protected-resource${resource.pathname}`,
      ].includes(url.pathname)
    )
      return Response.json({
        resource: resource.href,
        authorization_servers: [options.authorizationServerUrl],
        scopes_supported: [...(options.scopes ?? []), "offline_access"],
        bearer_methods_supported: ["header"],
        resource_name: options.resourceName,
      });
    if (url.pathname !== resource.pathname) return new Response("Not found", { status: 404 });

    const header = request.headers.get("authorization") ?? "";
    const authorization = /^Bearer [^\s]+$/i.test(header) && header.length <= 16_000 ? header : "";
    const rpc: Rpc = (body, headers) =>
      fetcher(options.rpcUrl, {
        method: "POST",
        headers: { ...headers, Authorization: authorization, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
        redirect: "error",
      });
    // Requests without credentials still pass through shared ingress admission.
    const auth = await rpc({ operation: "authorize" });
    if (auth.status === 429)
      return new Response("Try again in a minute", {
        status: 429,
        headers: { "Retry-After": "60" },
      });
    if (!authorization || auth.status === 401) return challenge(401);
    if (auth.status === 403) return challenge(403);
    if (!auth.ok) return new Response("Authorization unavailable", { status: 503 });
    const { scopes } = z.object({ scopes: z.array(z.string()) }).parse(await auth.json());
    if (request.method !== "POST")
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });

    let body: unknown;
    try {
      body = JSON.parse(await readRequestText(request));
    } catch (error) {
      if (error instanceof RequestTooLarge) throw error;
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        { status: 400 },
      );
    }
    const local =
      options.localTools?.({ rpc, authorization, scopes, signal: request.signal }) ?? {};
    const tools: Record<string, ToolDefinition & { execute?: LocalTool["execute"] }> = {
      ...options.tools,
      ...local,
    };
    const call = z
      .object({ method: z.literal("tools/call"), params: z.object({ name: z.string() }) })
      .safeParse(body);
    const requested =
      call.success && Object.hasOwn(tools, call.data.params.name)
        ? tools[call.data.params.name]
        : undefined;
    const missing = requested ? missingScopes(requested, scopes) : [];
    if (missing.length) return challenge(403, missing.join(" "));

    const handler = createMcpHandler(
      () => {
        const server = new McpServer(options.server);
        for (const [name, tool] of Object.entries(tools)) {
          if (missingScopes(tool, scopes).length) continue;
          server.registerTool(
            name,
            {
              description: tool.description,
              inputSchema: tool.input,
              annotations: toolAnnotations(tool),
            },
            async (input: Record<string, unknown>) =>
              tool.execute
                ? tool.execute(input)
                : toolResponse(await rpc({ operation: "tool", tool: name, input })),
          );
        }
        return server;
      },
      {
        legacy: options.legacy ?? "stateless",
        responseMode: "json",
        maxRequestBodySize: 100_000,
        maxSubscriptions: 0,
      },
    );
    return handler.fetch(request, { parsedBody: body });
  }

  return async (request: Request): Promise<Response> => {
    let response: Response;
    try {
      response = await handle(request);
    } catch (error) {
      response =
        error instanceof RequestTooLarge
          ? new Response("Request too large", { status: 413 })
          : new Response("Service unavailable", { status: 503 });
    }
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    const origin = request.headers.get("origin");
    if (origin && origins.has(origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id",
      );
      headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, MCP-Protocol-Version");
    }
    return new Response(response.body, { status: response.status, headers });
  };
}
