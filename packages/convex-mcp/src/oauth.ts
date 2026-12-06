import { getOAuthProviderState, oauthProvider } from "@better-auth/oauth-provider";
import type { DBAdapter, DBTransactionAdapter } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { McpComponent, RunMutationCtx } from "./backend.ts";
import { authorizationFlow } from "./flow.ts";

type ProviderOptions = Parameters<typeof oauthProvider>[0];
type User = { id: string; email: string; emailVerified: boolean } & Record<string, unknown>;
type RunCtx = RunMutationCtx;

export type McpOAuthResource = {
  url: () => string;
  name: string;
  scopes: readonly string[];
};

export type McpOAuthOptions = {
  // The Convex ctx given to createAuth. Static schema generation passes none.
  ctx: object;
  component: McpComponent;
  resourceUrl: () => string;
  resourceName: string;
  // Permissions MCP clients may request; `offline_access` is added.
  scopes: readonly string[];
  // Additional OAuth resources served by the same issuer (e.g. a browser extension API).
  extraResources?: readonly McpOAuthResource[];
  // "choose": users pick permissions on `selectPage` before consent.
  // "all": consent grants every requested permission.
  permissions: "choose" | "all";
  loginPage: string;
  consentPage: string;
  // Required for "choose": the page that calls `grants.select`.
  selectPage?: string;
  // Required for "all": the registered client's display name.
  clientName?: (ctx: RunCtx, clientId: string) => Promise<string>;
  canAccess?: (user: User) => boolean | Promise<boolean>;
  maxActiveGrants?: number;
  accessTokenExpiresIn?: number;
  refreshTokenExpiresIn?: number;
  // Remaining oauthProvider options, e.g. additional scopes or grant types.
  provider?: Partial<ProviderOptions>;
};

function runCtx(ctx: object): RunCtx | undefined {
  return "runQuery" in ctx && typeof ctx.runQuery === "function" ? (ctx as RunCtx) : undefined;
}
function mutationCtx(ctx: RunCtx | undefined) {
  if (!ctx || typeof ctx.runMutation !== "function")
    throw new APIError("INTERNAL_SERVER_ERROR", { message: "MCP grants need an action context" });
  return ctx;
}

// Better Auth's OAuth 2.1 provider configured for one MCP resource, with grants
// stored in the MCP component.
//
// Convex enforces single-field uniqueness atomically, so the provider's compound
// client/resource constraint becomes an injective `linkKey`; wrap the adapter in
// `resourceLinkAdapter`.
export function mcpOAuthProvider(options: McpOAuthOptions) {
  const ctx = runCtx(options.ctx);
  const resourceUrl = ctx ? options.resourceUrl() : undefined;
  const extraResources = ctx
    ? (options.extraResources ?? []).map((resource) => ({
        url: resource.url(),
        name: resource.name,
        scopes: [...resource.scopes],
      }))
    : [];
  const allResources = resourceUrl ? new Set([resourceUrl, ...extraResources.map((r) => r.url)]) : new Set<string>();
  const { component } = options;
  if (options.permissions === "choose" && !options.selectPage)
    throw new Error('mcpOAuthProvider: "choose" permissions require selectPage');
  if (options.permissions === "all" && !options.clientName)
    throw new Error('mcpOAuthProvider: "all" permissions require clientName');

  async function flow() {
    const state = await getOAuthProviderState();
    const query = state?.query ?? "";
    const requested = new URLSearchParams(query).get("resource");
    const expected =
      requested && allResources.has(requested) ? requested : (resourceUrl ?? "");
    try {
      return authorizationFlow(query, expected);
    } catch {
      throw new APIError("BAD_REQUEST", { message: "Invalid authorization request" });
    }
  }
  async function allowed(user: User) {
    if (options.canAccess && !(await options.canAccess(user))) throw new APIError("FORBIDDEN");
  }

  const postLogin: NonNullable<ProviderOptions["postLogin"]> =
    options.permissions === "choose"
      ? {
          page: options.selectPage!,
          shouldRedirect: async ({ user }) => {
            const { flowKey } = await flow();
            const grant = await mutationCtx(ctx).runQuery(component.grants.forFlow, {
              userId: user.id,
              flowKey,
            });
            return !grant || grant.revokedAt !== undefined;
          },
          consentReferenceId: async ({ user }) => {
            await allowed(user);
            const { flowKey } = await flow();
            const grant = await mutationCtx(ctx).runQuery(component.grants.forFlow, {
              userId: user.id,
              flowKey,
            });
            if (!grant || grant.revokedAt !== undefined || Date.now() - grant.createdAt > 600_000)
              throw new APIError("FORBIDDEN", { message: "Choose MCP access first" });
            return grant._id;
          },
        }
      : {
          page: options.consentPage,
          shouldRedirect: () => false,
          consentReferenceId: async ({ user, scopes }) => {
            await allowed(user);
            const run = mutationCtx(ctx);
            const current = await flow();
            try {
              return await run.runMutation(component.grants.begin, {
                userId: user.id,
                clientId: current.clientId,
                clientName: await options.clientName!(run, current.clientId),
                flowKey: current.flowKey,
                resource: current.resource,
                scopes: scopes.filter((scope) => options.scopes.includes(scope)),
                maxActive: options.maxActiveGrants ?? 20,
              });
            } catch {
              throw new APIError("FORBIDDEN", { message: "Connection revoked" });
            }
          },
        };

  const plugin = oauthProvider({
    loginPage: options.loginPage,
    consentPage: options.consentPage,
    scopes: [
      ...new Set([
        ...options.scopes,
        ...extraResources.flatMap((resource) => resource.scopes),
        "offline_access",
      ]),
    ],
    resources: resourceUrl
      ? [
          {
            identifier: resourceUrl,
            name: options.resourceName,
            signingAlgorithm: "RS256",
            ...(extraResources.length
              ? { allowedScopes: [...options.scopes, "offline_access"] }
              : {}),
          },
          ...extraResources.map((resource) => ({
            identifier: resource.url,
            name: resource.name,
            signingAlgorithm: "RS256" as const,
            allowedScopes: resource.scopes,
          })),
        ]
      : [],
    grantTypes: ["authorization_code", "refresh_token"],
    allowPublicClientPrelogin: true,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    // CLI clients register http loopback callbacks; 1.7 treats unlabeled clients
    // as web apps, which may not use them.
    clientRegistrationDefaultApplicationType: "infer",
    clientRegistrationDefaultScopes: [...options.scopes, "offline_access"],
    clientRegistrationDefaultResources: resourceUrl ? [resourceUrl] : [],
    accessTokenExpiresIn: options.accessTokenExpiresIn ?? 300,
    // Rotating refresh tokens renew this window; browser sessions are independent.
    refreshTokenExpiresIn: options.refreshTokenExpiresIn ?? 60 * 60 * 24 * 90,
    postLogin,
    customAccessTokenClaims: async ({ user, referenceId, resources }) => {
      const resource = resources === undefined ? resourceUrl : resources.length === 1 ? resources[0] : undefined;
      if (!user || !referenceId || !resource || !allResources.has(resource))
        throw new APIError("FORBIDDEN");
      await allowed(user);
      const grant = await mutationCtx(ctx).runMutation(component.grants.activate, {
        grantId: referenceId,
        userId: user.id,
        resource,
      });
      if (!grant) throw new APIError("FORBIDDEN", { message: "Connection revoked or expired" });
      return { mcp_grant: grant._id };
    },
    ...options.provider,
  });
  const table = plugin.schema.oauthClientResource;
  return {
    ...plugin,
    hooks: {
      ...plugin.hooks,
      before: [
        // Better Auth 1.7 issues opaque, audience-less tokens when a client omits
        // the RFC 8707 resource. Bind such clients to this resource; token and
        // refresh grants inherit it from the authorization.
        ...(resourceUrl
          ? [
              {
                matcher: (context: { path?: string }) => context.path === "/oauth2/authorize",
                handler: createAuthMiddleware(async (context) => {
                  if (context.query?.resource !== undefined) return;
                  return { context: { query: { ...context.query, resource: resourceUrl } } };
                }),
              },
            ]
          : []),
        ...(plugin.hooks?.before ?? []),
      ],
    },
    schema: {
      ...plugin.schema,
      oauthClientResource: {
        ...table,
        indexes: [],
        fields: {
          ...table.fields,
          linkKey: { type: "string" as const, required: true, unique: true },
        },
      },
    },
  };
}

export function resourceLinkKey(data: Record<string, unknown>) {
  if (typeof data.clientId !== "string" || typeof data.resourceId !== "string")
    throw new Error("Invalid client/resource association");
  return JSON.stringify([data.clientId, data.resourceId]);
}
function assertResourceLinkImmutable(update: Record<string, unknown>) {
  if ("clientId" in update || "resourceId" in update || "linkKey" in update)
    throw new Error("Unlink and recreate resource associations to change their identity");
}
function linkOperations(adapter: DBTransactionAdapter): DBTransactionAdapter {
  return {
    ...adapter,
    create: (args) =>
      adapter.create(
        args.model === "oauthClientResource"
          ? { ...args, data: { ...args.data, linkKey: resourceLinkKey(args.data) } }
          : args,
      ),
    update: (args) => {
      if (args.model === "oauthClientResource") assertResourceLinkImmutable(args.update);
      return adapter.update(args);
    },
    updateMany: (args) => {
      if (args.model === "oauthClientResource") assertResourceLinkImmutable(args.update);
      return adapter.updateMany(args);
    },
  };
}
export function resourceLinkAdapter(adapter: DBAdapter): DBAdapter {
  return {
    ...adapter,
    ...linkOperations(adapter),
    transaction: (callback) => adapter.transaction((tx) => callback(linkOperations(tx))),
  };
}
