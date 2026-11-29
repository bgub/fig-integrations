import { ConvexError } from "convex/values";

import { defineMcpBackend, fail, toolCallArgs, type McpBackend } from "../../src/backend.ts";
import { components, internal } from "./_generated/api";
import { httpAction, internalMutation, internalQuery } from "./_generated/server";
import { scopes, tools } from "./tools";

export const backend: McpBackend = defineMcpBackend({
  component: components.mcp,
  resourceUrl: () => "https://notes.example/mcp",
  issuer: () => "https://notes.example/api/auth",
  jwks: async () => JSON.parse(process.env.MCP_TEST_JWKS ?? '{"keys":[]}'),
  tools,
  scopes,
  read: internal.mcp.read,
  execute: internal.mcp.execute,
  validClient: async (_ctx, identity) => identity.clientId !== "disabled-client",
  limits: { toolsPerMinute: 3 },
  label: "Notes",
});

export const rpc = httpAction((ctx, request) => backend.rpc(ctx, request));

export const read = internalQuery({
  args: toolCallArgs,
  handler: async (ctx, { identity, tool, input }) => {
    const access = await backend.authorize(ctx, identity);
    if (tool !== "notes_list") return fail("not_found", "Unknown tool", 404);
    access.require("notes:read");
    const { limit } = tools.notes_list.input.parse(input);
    return {
      notes: (
        await ctx.db
          .query("notes")
          .withIndex("by_user", (q) => q.eq("userId", identity.userId))
          .take(limit)
      ).map(({ text }) => text),
    };
  },
});

export const execute = internalMutation({
  args: toolCallArgs,
  handler: async (ctx, { identity, tool, input }) => {
    const access = await backend.authorize(ctx, identity);
    if (tool !== "notes_add") return fail("not_found", "Unknown tool", 404);
    access.require("notes:write");
    const { text } = tools.notes_add.input.parse(input);
    if (text === "reject") throw new ConvexError("Notes cannot say reject");
    return { id: await ctx.db.insert("notes", { userId: identity.userId, text }) };
  },
});
