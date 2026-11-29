# @bgub/convex-mcp

OAuth-authenticated MCP servers backed by Convex. Framework-independent: the web
transport uses `Request`/`Response`, and the backend uses a Convex component for
connection grants and rate limits.

## Install

```sh
pnpm add @bgub/convex-mcp convex zod
# For the web transport:
pnpm add @modelcontextprotocol/server
# For Better Auth OAuth:
pnpm add better-auth @better-auth/oauth-provider
# For tests:
pnpm add -D convex-test
```

Use Convex 1.49+, Zod 4, MCP SDK 2.3+, and Better Auth/OAuth provider 1.7.18–1.7.x.
The web and OAuth peers are optional when using only the other entry points.

## Register the component

```ts
// convex/convex.config.ts
import { defineApp } from "convex/server";
import mcp from "@bgub/convex-mcp/convex.config";

const app = defineApp();
app.use(mcp);
export { app as default };
```

Run Convex code generation to populate `components.mcp`. Keep the component name
consistent with the test helper (its default is `mcp`).

## Define tools once

```ts
import { defineTools } from "@bgub/convex-mcp/tools";
import { z } from "zod";

export const tools = defineTools({
  notes_list: {
    description: "List your notes.",
    input: z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict(),
    scopes: ["notes:read"],
    readOnly: true,
  },
});
```

Share this catalog between the backend and web handler. Tool annotations also
support `idempotent`, `destructive`, and `openWorld`. Omit tool scopes for apps
whose consent grants access to all tools.

## Connect the backend

Use `defineMcpBackend` from `@bgub/convex-mcp/backend` with:

- `component: components.mcp`, `tools`, and the permitted `scopes`;
- `resourceUrl`, returning the public MCP URL, and `issuer`, returning the OAuth issuer;
- `jwks`, obtaining the signing keys from your auth provider;
- `execute`, an internal mutation, and optionally `read`, an internal query;
- `validClient`, checking the live client and your application's account policy.

Annotate the resulting object with `McpBackend` (or `McpBackend<ActionCtx>`) when
its internal functions reference it back. Expose `backend.rpc(ctx, request)`
through a Convex HTTP action, then route POST requests to it in `http.ts`.

Every tool query/mutation uses `args: toolCallArgs`. Its arguments are `identity`,
`tool`, `input`, and `nonce`. The RPC action generates the nonce outside the
mutation runtime, for use in one-time transfers. Inside each tool function, call
`backend.authorize(ctx, identity)`, require the appropriate scope through
`access.require(scope)`, validate input, and enforce record ownership. This live
check also protects internal callers and catches revocation before data access.
Never expose those functions as public functions accepting caller-made identities.

The [example backend](https://github.com/bgub/fig-integrations/tree/main/packages/convex-mcp/example/convex)
shows query/mutation wiring and ownership checks with synthetic notes.

## Better Auth OAuth

Add `mcpOAuthProvider` from `@bgub/convex-mcp/oauth` to your Better Auth plugins.
Supply the Convex action `ctx`, `component`, `resourceUrl`, `resourceName`,
`scopes`, `loginPage`, `consentPage`, and your `canAccess` account predicate.

Choose a consent policy:

- `permissions: "choose"`: provide `selectPage`. That page calls your authenticated
  wrappers around `backend.grants.prepare` and `backend.grants.select` before
  OAuth consent. Resolve the user ID and registered client name on the server.
- `permissions: "all"`: provide `clientName(ctx, clientId)`. Consent creates a
  grant for every requested application scope; omit tool scopes if every
  connection should have all tools.

Wrap the Better Auth database adapter with `resourceLinkAdapter`. The OAuth
plugin adds a unique `linkKey` to `oauthClientResource` to encode the provider's
client/resource compound uniqueness constraint. Regenerate the Better Auth schema
with this plugin enabled before deployment.

`offline_access` is added automatically. Access tokens default to five minutes;
rotating refresh tokens default to a 90-day window. Grants remain usable after
the browser session ends, while account/client checks and revocation remain live.
Clients omitting `resource` receive tokens for the configured resource.

Expose authenticated list/revoke wrappers around `backend.grants.list` and
`backend.grants.revoke`. Always derive their user ID from your auth session.
Component functions are server APIs, not a replacement for application policy.

## Web transport

```ts
import { createMcpWebHandler } from "@bgub/convex-mcp/handler";
import { tools } from "./tools";

export const handleMcp = createMcpWebHandler({
  resourceUrl: "https://notes.example/mcp",
  resourceName: "Notes",
  authorizationServerUrl: "https://notes.example/api/auth",
  rpcUrl: "https://your-deployment.convex.site/mcp/rpc",
  tools,
  scopes: ["notes:read"],
  server: { name: "notes", version: "1.0.0" },
});
```

Route the MCP path and `/.well-known/oauth-protected-resource/mcp` to this handler.
It also handles the root protected-resource discovery path. Host/origin checks
use the configured resource URL; add explicit browser origins with `allowedOrigins`.
Legacy stateless protocol support is enabled by default; set `legacy: "reject"`
to reject it. `localTools(context)` supports server-owned provider integrations;
those tools must enforce their own backend authorization/admission before making
provider calls. Use `context.signal` to propagate cancellation.

The default shared ingress limit is 600 requests/minute, the per-grant tool limit
is 120/minute, and permission selection allows 20 active grants per user.
Override these through backend `limits`. The active-grant limit applies to the
selection flow, not the automatic all-permissions flow.

## Tests and migration

```ts
import { register } from "@bgub/convex-mcp/test";

// After constructing your convex-test instance:
register(t);
```

Create grants through `components.mcp.grants.begin`, activate them through
`components.mcp.grants.activate`, and revoke through `components.mcp.grants.revoke`.
Direct internal tool calls in tests must supply the complete `toolCallArgs`,
including `nonce`. Test account policy, ownership, scopes, refresh and revocation
in the consuming application as well as the package.

Existing application-owned grants are not imported automatically. Migrating to
this component requires reconnecting existing MCP clients and any OAuth extension
clients. Deploy the backend and matching web transport together. Preview schema
changes against production before release, especially when removing legacy grant
tables containing records. Keep sensitive records and credentials out of artifacts.

## Entry points

`/backend`, `/oauth`, `/flow`, `/tools`, `/handler`, `/body`, `/test`,
`/convex.config` (also `/convex.config.js`), and the declaration-only
`/_generated/component.js`. There is no root barrel export.
