import { convexTest } from "convex-test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { components } from "../example/convex/_generated/api";
import schema from "../example/convex/schema";
import { mcpOAuthProvider } from "../src/oauth";
import { register } from "../src/test";

const captured: { options?: Record<string, unknown> } = {};

vi.mock("@better-auth/oauth-provider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@better-auth/oauth-provider")>();
  return {
    ...actual,
    getOAuthProviderState: vi.fn(),
    oauthProvider: (options: Parameters<typeof actual.oauthProvider>[0]) => {
      captured.options = options as unknown as Record<string, unknown>;
      return actual.oauthProvider(options);
    },
  };
});

import { getOAuthProviderState } from "@better-auth/oauth-provider";

function setup() {
  const t = convexTest(schema, import.meta.glob("../example/convex/**/*.ts"));
  register(t);
  return t;
}

beforeEach(() => {
  captured.options = undefined;
  vi.mocked(getOAuthProviderState).mockReset();
});

describe("mcpOAuthProvider & grants", () => {
  it("awaits async canAccess, enforces maxActive on begin, and supports revokeAll", async () => {
    const t = setup();
    const resource = "https://notes.example/mcp";
    const flow = (n: number) =>
      `client_id=client-${n}&code_challenge=ch-${n}&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&scope=notes%3Aread&resource=${encodeURIComponent(resource)}`;

    let allowed = false;
    mcpOAuthProvider({
      ctx: { runQuery: t.query.bind(t), runMutation: t.mutation.bind(t) },
      component: components.mcp,
      resourceUrl: () => resource,
      resourceName: "Notes",
      scopes: ["notes:read"],
      permissions: "all",
      loginPage: "/connect/login",
      consentPage: "/connect",
      clientName: async (_ctx, clientId) => `App ${clientId}`,
      canAccess: async (user) => allowed && user.emailVerified,
      maxActiveGrants: 1,
    });

    const postLogin = captured.options?.postLogin as {
      consentReferenceId: (args: {
        user: { id: string; email: string; emailVerified: boolean };
        scopes: string[];
      }) => Promise<string>;
    };
    const customAccessTokenClaims = captured.options?.customAccessTokenClaims as (args: {
      user: { id: string; email: string; emailVerified: boolean };
      referenceId: string;
      resources?: string[];
    }) => Promise<{ mcp_grant: string }>;

    const user = { id: "user-1", email: "user@example.com", emailVerified: true };
    vi.mocked(getOAuthProviderState).mockResolvedValue({ query: flow(1) } as never);

    // Async canAccess denies uninvited users at consent.
    await expect(postLogin.consentReferenceId({ user, scopes: ["notes:read"] })).rejects.toThrow();

    // Once allowed, consent creates a grant and token issuance activates it.
    allowed = true;
    const grantId = await postLogin.consentReferenceId({ user, scopes: ["notes:read"] });
    const claims = await customAccessTokenClaims({ user, referenceId: grantId, resources: [resource] });
    expect(claims).toEqual({ mcp_grant: grantId });

    // A second active grant exceeds maxActiveGrants = 1.
    vi.mocked(getOAuthProviderState).mockResolvedValue({ query: flow(2) } as never);
    await expect(postLogin.consentReferenceId({ user, scopes: ["notes:read"] })).rejects.toThrow();

    // revokeAll cuts off all active grants atomically.
    expect(await t.mutation(components.mcp.grants.revokeAll, { userId: user.id })).toBe(1);
    expect(await t.query(components.mcp.grants.list, { userId: user.id })).toEqual([]);
    expect(await t.mutation(components.mcp.grants.revokeAll, { userId: user.id })).toBe(0);
  });

  it("supports extraResources alongside the primary resource", async () => {
    const t = setup();
    const primary = "https://os.example/mcp";
    const scry = "https://os.example/api/scry";
    mcpOAuthProvider({
      ctx: { runQuery: t.query.bind(t), runMutation: t.mutation.bind(t) },
      component: components.mcp,
      resourceUrl: () => primary,
      resourceName: "OS",
      scopes: ["todos:read"],
      extraResources: [{ url: () => scry, name: "Scry", scopes: ["scry:read"] }],
      permissions: "choose",
      loginPage: "/connect/login",
      consentPage: "/connect/consent",
      selectPage: "/connect",
      canAccess: async () => true,
    });

    expect(captured.options?.scopes).toEqual(["todos:read", "scry:read", "offline_access"]);
    const user = { id: "user-1", email: "owner@example.com", emailVerified: true };
    const scryQuery = `client_id=scry-ext&code_challenge=ch-scry&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fext.example%2Fcb&scope=scry%3Aread&resource=${encodeURIComponent(scry)}`;
    vi.mocked(getOAuthProviderState).mockResolvedValue({ query: scryQuery } as never);

    const grantId = await t.mutation(components.mcp.grants.create, {
      userId: user.id,
      clientId: "scry-ext",
      clientName: "Scry",
      flowKey: JSON.stringify(["scry-ext", "ch-scry", "https://ext.example/cb", null, scry]),
      resource: scry,
      scopes: ["scry:read"],
      maxActive: 10,
    });

    const postLogin = captured.options?.postLogin as {
      consentReferenceId: (args: { user: typeof user }) => Promise<string>;
    };
    const customAccessTokenClaims = captured.options?.customAccessTokenClaims as (args: {
      user: typeof user;
      referenceId: string;
      resources?: string[];
    }) => Promise<{ mcp_grant: string }>;

    expect(await postLogin.consentReferenceId({ user })).toBe(grantId);
    expect(
      await customAccessTokenClaims({ user, referenceId: grantId, resources: [scry] }),
    ).toEqual({ mcp_grant: grantId });
    await expect(
      customAccessTokenClaims({ user, referenceId: grantId, resources: ["https://evil.example"] }),
    ).rejects.toThrow();
  });
});
