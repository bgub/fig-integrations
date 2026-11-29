import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { scopes as allScopes, tools } from "../example/convex/tools";
import { createMcpWebHandler, jsonResult } from "../src/handler";

const resourceUrl = "https://notes.example/mcp";
function setup({
  scopes = [...allScopes] as string[],
  reply = (_body: { tool: string }) => Response.json({ notes: ["hello"] }),
} = {}) {
  const calls: unknown[] = [];
  const handler = createMcpWebHandler({
    resourceUrl,
    resourceName: "Notes",
    authorizationServerUrl: "https://notes.example/api/auth",
    rpcUrl: "https://notes.convex.site/mcp/rpc",
    tools,
    scopes: allScopes,
    server: { name: "notes", version: "1.0.0" },
    allowedOrigins: ["https://claude.ai"],
    localTools: ({ scopes: granted }) => ({
      weather_today: {
        description: "Local weather.",
        input: z.object({}).strict(),
        readOnly: true,
        execute: async () => jsonResult({ granted }),
      },
    }),
    fetch: async (_url, init) => {
      const authorization = new Headers(init?.headers).get("authorization");
      const body = JSON.parse(String(init?.body));
      if (body.operation === "authorize")
        return authorization === "Bearer good"
          ? Response.json({ scopes })
          : Response.json({ code: "unauthorized" }, { status: 401 });
      calls.push(body);
      return reply(body);
    },
  });
  const fetcher: typeof fetch = (input, init) => handler(new Request(input, init));
  return { handler, fetcher, calls };
}
async function connect(fetcher: typeof fetch) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resourceUrl), {
      fetch: fetcher,
      requestInit: { headers: { Authorization: "Bearer good" } },
    }),
  );
  return client;
}
const textOf = (result: { content?: unknown }) =>
  z.array(z.object({ text: z.string() })).parse(result.content)[0]!.text;

describe("MCP web handler", () => {
  it("lists permitted tools and forwards parsed calls", async () => {
    const { fetcher, calls } = setup();
    const client = await connect(fetcher);
    const { tools: listed } = await client.listTools();
    expect(listed.map((tool) => tool.name).sort()).toEqual([
      "notes_add",
      "notes_list",
      "weather_today",
    ]);
    expect(listed.find((tool) => tool.name === "notes_list")?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    const result = await client.callTool({ name: "notes_list", arguments: {} });
    expect(result.structuredContent).toEqual({ notes: ["hello"] });
    expect(calls).toEqual([{ operation: "tool", tool: "notes_list", input: { limit: 20 } }]);
    expect(
      await client
        .callTool({ name: "weather_today", arguments: {} })
        .then((r) => r.structuredContent),
    ).toEqual({ granted: [...allScopes] });
    await client.close();
  });

  it("hides tools without a granted scope and challenges calls to them", async () => {
    const { fetcher, handler } = setup({ scopes: ["notes:read"] });
    const client = await connect(fetcher);
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain("notes_add");
    await client.close();
    const response = await handler(
      new Request(resourceUrl, {
        method: "POST",
        headers: {
          Authorization: "Bearer good",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "notes_add", arguments: { text: "x" } },
        }),
      }),
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toContain('scope="notes:write"');
  });

  it("explains failed calls without exposing internals", async () => {
    const { fetcher } = setup({
      reply: ({ tool }) =>
        tool === "notes_add"
          ? Response.json({ code: "operation_failed", message: "Too long" }, { status: 422 })
          : Response.json({ code: "internal_error", message: "stack" }, { status: 500 }),
    });
    const client = await connect(fetcher);
    const rejected = await client.callTool({ name: "notes_add", arguments: { text: "x" } });
    expect(rejected.isError).toBe(true);
    expect(textOf(rejected)).toBe("Too long");
    const broken = await client.callTool({ name: "notes_list", arguments: {} });
    expect(textOf(broken)).toBe("Could not complete the operation. Please try again.");
    await client.close();
  });

  it("serves metadata, challenges bad tokens, and enforces host and origin", async () => {
    const { handler } = setup();
    const metadata = await handler(
      new Request("https://notes.example/.well-known/oauth-protected-resource/mcp"),
    );
    expect(await metadata.json()).toEqual({
      resource: resourceUrl,
      authorization_servers: ["https://notes.example/api/auth"],
      scopes_supported: ["notes:read", "notes:write", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: "Notes",
    });
    const missing = await handler(new Request(resourceUrl, { method: "POST" }));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://notes.example/.well-known/oauth-protected-resource/mcp"',
    );
    expect(
      (await handler(new Request(resourceUrl, { headers: { Authorization: "Bearer bad" } })))
        .status,
    ).toBe(401);
    expect((await handler(new Request("https://evil.example/mcp"))).status).toBe(403);
    expect(
      (await handler(new Request(resourceUrl, { headers: { Origin: "https://evil.example" } })))
        .status,
    ).toBe(403);
    const preflight = await handler(
      new Request(resourceUrl, { method: "OPTIONS", headers: { Origin: "https://claude.ai" } }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://claude.ai");
  });
});
