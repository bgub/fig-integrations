import { convexTest } from "convex-test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { components } from "../example/convex/_generated/api";
import schema from "../example/convex/schema";
import { register } from "../src/test";

const resource = "https://notes.example/mcp";
const issuer = "https://notes.example/api/auth";
let privateKey: CryptoKey;
let jwks: string;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  jwks = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "RS256" }] });
});
beforeEach(() => vi.stubEnv("MCP_TEST_JWKS", jwks));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function setup() {
  const t = convexTest(schema, import.meta.glob("../example/convex/**/*.ts"));
  register(t);
  return t;
}
type Test = ReturnType<typeof setup>;

async function grant(
  t: Test,
  { scopes = ["notes:read", "notes:write"], clientId = "client" } = {},
) {
  const grantId = await t.mutation(components.mcp.grants.begin, {
    userId: "user",
    clientId,
    clientName: "Client",
    flowKey: `flow-${Math.random()}`,
    resource,
    scopes,
  });
  await t.mutation(components.mcp.grants.activate, { grantId, userId: "user", resource });
  return grantId;
}
function token(
  grantId: string,
  { scope = "notes:read notes:write", audience = resource, clientId = "client" } = {},
) {
  return new SignJWT({ azp: clientId, mcp_grant: grantId, scope })
    .setProtectedHeader({ alg: "RS256" })
    .setSubject("user")
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);
}
async function rpc(t: Test, accessToken: string, body: unknown) {
  const response = await t.fetch("/mcp/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

describe("MCP RPC", () => {
  it("authorizes, runs read and write tools, and maps domain errors", async () => {
    const t = setup();
    const accessToken = await token(await grant(t));
    expect(await rpc(t, accessToken, { operation: "authorize" })).toEqual({
      status: 200,
      body: { scopes: ["notes:read", "notes:write"] },
    });
    const added = await rpc(t, accessToken, {
      operation: "tool",
      tool: "notes_add",
      input: { text: " hello " },
    });
    expect(added.status).toBe(200);
    expect(await rpc(t, accessToken, { operation: "tool", tool: "notes_list", input: {} })).toEqual(
      { status: 200, body: { notes: ["hello"] } },
    );
    expect(
      await rpc(t, accessToken, {
        operation: "tool",
        tool: "notes_add",
        input: { text: "reject" },
      }),
    ).toEqual({
      status: 422,
      body: { code: "operation_failed", message: "Notes cannot say reject", status: 422 },
    });
    expect(
      await rpc(t, accessToken, { operation: "tool", tool: "notes_add", input: { text: "" } }),
    ).toMatchObject({ status: 400, body: { code: "invalid_arguments", message: /^text: / } });
    expect(
      (await rpc(t, accessToken, { operation: "tool", tool: "missing", input: {} })).status,
    ).toBe(400);
  });

  it("intersects token scopes with the saved grant and names a missing scope", async () => {
    const t = setup();
    const accessToken = await token(await grant(t, { scopes: ["notes:read"] }));
    expect((await rpc(t, accessToken, { operation: "authorize" })).body).toEqual({
      scopes: ["notes:read"],
    });
    expect(
      await rpc(t, accessToken, { operation: "tool", tool: "notes_add", input: { text: "x" } }),
    ).toMatchObject({ status: 403, body: { code: "insufficient_scope", scope: "notes:write" } });
  });

  it("rejects revoked grants, other audiences, disabled clients, and missing tokens", async () => {
    const t = setup();
    const grantId = await grant(t);
    const disabled = await grant(t, { clientId: "disabled-client" });
    expect(
      (
        await rpc(t, await token(grantId, { audience: "https://other.example/mcp" }), {
          operation: "authorize",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await rpc(t, await token(disabled, { clientId: "disabled-client" }), {
          operation: "authorize",
        })
      ).status,
    ).toBe(401);
    expect((await rpc(t, "not-a-jwt", { operation: "authorize" })).status).toBe(401);
    const accessToken = await token(grantId);
    expect((await rpc(t, accessToken, { operation: "authorize" })).status).toBe(200);
    expect(
      await t.mutation(components.mcp.grants.revoke, { userId: "someone-else", grantId }),
    ).toBe(false);
    expect(await t.mutation(components.mcp.grants.revoke, { userId: "user", grantId })).toBe(true);
    expect((await rpc(t, accessToken, { operation: "authorize" })).status).toBe(401);
  });

  it("rate-limits tool calls per grant", async () => {
    const t = setup();
    const accessToken = await token(await grant(t));
    const call = () => rpc(t, accessToken, { operation: "tool", tool: "notes_list", input: {} });
    for (let i = 0; i < 3; i++) expect((await call()).status).toBe(200);
    expect(await call()).toMatchObject({ status: 429, body: { code: "rate_limited" } });
  });
});

describe("MCP grants", () => {
  const flow = {
    userId: "user",
    clientId: "client",
    clientName: "Client",
    flowKey: "flow",
    resource,
    scopes: ["notes:read"],
  };

  it("expires unused grants and lists only activated, unrevoked connections", async () => {
    vi.useFakeTimers();
    const t = setup();
    const stale = await t.mutation(components.mcp.grants.create, { ...flow, maxActive: 2 });
    await expect(
      t.mutation(components.mcp.grants.create, { ...flow, maxActive: 2 }),
    ).rejects.toThrow("already configured");
    expect(await t.query(components.mcp.grants.list, { userId: "user" })).toEqual([]);
    vi.advanceTimersByTime(600_001);
    expect(
      await t.mutation(components.mcp.grants.activate, {
        grantId: stale,
        userId: "user",
        resource,
      }),
    ).toBeNull();
    const fresh = await t.mutation(components.mcp.grants.create, {
      ...flow,
      flowKey: "flow-2",
      maxActive: 2,
    });
    expect(
      await t.mutation(components.mcp.grants.activate, {
        grantId: fresh,
        userId: "intruder",
        resource,
      }),
    ).toBeNull();
    expect(
      await t.mutation(components.mcp.grants.activate, {
        grantId: fresh,
        userId: "user",
        resource,
      }),
    ).toMatchObject({ _id: fresh });
    expect(await t.query(components.mcp.grants.list, { userId: "user" })).toMatchObject([
      { id: fresh, clientName: "Client", scopes: ["notes:read"] },
    ]);
  });

  it("caps active grants and keeps consent-time grants idempotent", async () => {
    const t = setup();
    const first = await t.mutation(components.mcp.grants.begin, flow);
    expect(await t.mutation(components.mcp.grants.begin, flow)).toBe(first);
    await t.mutation(components.mcp.grants.activate, { grantId: first, userId: "user", resource });
    await expect(
      t.mutation(components.mcp.grants.create, { ...flow, flowKey: "other", maxActive: 1 }),
    ).rejects.toThrow("Disconnect an existing app");
    await t.mutation(components.mcp.grants.revoke, { userId: "user", grantId: first });
    await expect(t.mutation(components.mcp.grants.begin, flow)).rejects.toThrow("revoked");
  });

  it("limits shared ingress per minute", async () => {
    const t = setup();
    expect(await t.mutation(components.mcp.access.admitRequest, { limit: 1 })).toBe(true);
    expect(await t.mutation(components.mcp.access.admitRequest, { limit: 1 })).toBe(false);
  });
});
