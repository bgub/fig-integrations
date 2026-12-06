import { defineMcpBackend, toolCallArgs, type McpIdentity } from "@bgub/convex-mcp/backend";
import mcpComponent from "@bgub/convex-mcp/convex.config";
import type { ComponentApi } from "@bgub/convex-mcp/_generated/component.js";
import { createMcpWebHandler } from "@bgub/convex-mcp/handler";
import { mcpOAuthProvider, resourceLinkAdapter } from "@bgub/convex-mcp/oauth";
import { register } from "@bgub/convex-mcp/test";
import { defineTools } from "@bgub/convex-mcp/tools";
import { z } from "zod";
import { createDataStore } from "@bgub/fig";
import { createSessionReader } from "@bgub/fig-better-auth/client";
import { createConvexTokenFetcher } from "@bgub/fig-better-auth/convex";
import { developmentOAuthProxy } from "@bgub/fig-better-auth/development-oauth";
import { proxyAuthRequest } from "@bgub/fig-better-auth/server";
import { Chart } from "@bgub/fig-charts/chart";
import { createAppData, convexQuery } from "@bgub/fig-convex/app";
import { createConvexServerQueries } from "@bgub/fig-convex/server";
import { useSuspenseQuery } from "@bgub/fig-convex/query";
import { useVirtualizer } from "@bgub/fig-virtual/element";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

const data = createDataStore();
const client = new ConvexHttpClient("https://fixture.convex.cloud");
const queries = createConvexServerQueries({ data, client, scope: "public" });
const reference = makeFunctionReference<"query", { id: string }, { title: string }>("items:get");
const query = queries.query(reference, { id: "fixture" });
const readTitle: () => string = () => useSuspenseQuery(query).data.title;
const description = convexQuery(reference, { id: "fixture" });
const proxy = developmentOAuthProxy({ enabled: false, siteUrl: "https://example.com" });
const token = createConvexTokenFetcher({ fetchToken: async () => null });

void [
  readTitle,
  description,
  proxy,
  token,
  createSessionReader,
  proxyAuthRequest,
  Chart,
  createAppData,
  useVirtualizer,
];

const catalog = defineTools({
  notes_list: {
    description: "List notes",
    input: z.object({}),
    scopes: ["notes:read"],
    readOnly: true,
  },
});
const identity: McpIdentity = {
  userId: "user",
  clientId: "client",
  grantId: "grant",
  resource: "https://example.com/mcp",
  scopes: ["notes:read"],
};
const componentType = (component: ComponentApi) => component.grants.revokeAll;
void [
  defineMcpBackend,
  toolCallArgs,
  mcpComponent,
  createMcpWebHandler,
  mcpOAuthProvider,
  resourceLinkAdapter,
  register,
  catalog,
  identity,
  componentType,
];
