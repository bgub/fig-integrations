import assert from "node:assert/strict";
import { test } from "node:test";

import { memoryAdapter } from "better-auth/adapters/memory";
import { betterAuth } from "better-auth/minimal";

import {
  developmentOAuthProxy,
  developmentRequestOrigin,
  isDevelopmentOrigin,
} from "../dist/development-oauth.js";

const siteUrl = "https://fixture.test";
const convexSiteUrl = "https://fixture.convex.site";
const localOrigins = ["http://127.0.0.1:4505"];

test("development proxy is opt-in and excludes production origins", () => {
  assert.equal(developmentOAuthProxy({ enabled: false, siteUrl }), undefined);
  assert.equal(developmentOAuthProxy({ enabled: true, siteUrl: "https://example.com" }), undefined);
  assert.equal(developmentOAuthProxy({ enabled: true, siteUrl: "http://fixture.test" }), undefined);
  assert.throws(() => developmentOAuthProxy({ enabled: true, siteUrl }), /CONVEX_SITE_URL/);
  assert.throws(
    () =>
      developmentOAuthProxy({
        enabled: true,
        siteUrl,
        convexSiteUrl: "https://evil.example",
      }),
    /Convex site/,
  );
});

for (const siteUrl of [
  "https://fixture.test",
  "https://search.fixture.test",
  "https://player.fixture.test",
  "http://127.0.0.1:4505",
]) {
  test(`OAuth returns to ${siteUrl} and rejects replay`, async (t) => {
    const db = { user: [], account: [], session: [], verification: [] };
    let tokenRedirect;
    t.mock.method(globalThis, "fetch", async (input, init) => {
      const request = new Request(input, init);
      if (request.url === "https://github.com/login/oauth/access_token") {
        tokenRedirect = new URLSearchParams(await request.text()).get("redirect_uri");
        return Response.json({
          access_token: "fixture-token",
          token_type: "bearer",
          scope: "user:email",
        });
      }
      throw new Error(`Unexpected network request: ${request.url}`);
    });
    const createAuth = (origin) =>
      betterAuth({
        baseURL: origin,
        secret: "fixture-secret-for-development-oauth-test-only-12345",
        database: memoryAdapter(db),
        trustedOrigins: [origin, convexSiteUrl],
        socialProviders: {
          github: {
            clientId: "fixture-client",
            clientSecret: "fixture-client-secret",
            getUserInfo: async () => ({
              user: {
                id: "123",
                email: "fixture@example.com",
                name: "Fixture",
                emailVerified: true,
              },
              // Better Auth 1.7 keys accounts by the provider's own profile ID.
              data: { id: 123 },
            }),
          },
        },
        plugins: [
          developmentOAuthProxy({
            enabled: true,
            siteUrl: origin,
            convexSiteUrl,
            localOrigins,
          }),
        ],
      });
    const auth = {
      handler: (request) =>
        createAuth(
          developmentRequestOrigin(request, "https://fixture.test", localOrigins) ??
            "https://fixture.test",
        ).handler(request),
    };
    const start = await auth.handler(
      new Request(`${siteUrl}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: siteUrl },
        body: JSON.stringify({
          provider: "github",
          callbackURL: `${siteUrl}/dashboard`,
        }),
      }),
    );
    assert.equal(start.status, 200, await start.clone().text());
    const authorize = new URL((await start.json()).url);
    assert.equal(
      authorize.searchParams.get("redirect_uri"),
      `${convexSiteUrl}/api/auth/callback/github`,
    );
    const callback = new URL(`${convexSiteUrl}/api/auth/callback/github`);
    callback.searchParams.set("state", authorize.searchParams.get("state"));
    callback.searchParams.set("code", "fixture-code");
    const relay = await auth.handler(new Request(callback));
    assert.equal(relay.status, 302);
    assert.equal(tokenRedirect, `${convexSiteUrl}/api/auth/callback/github`);
    const finishUrl = relay.headers.get("location");
    assert.equal(new URL(finishUrl).origin, siteUrl);
    assert.equal(new URL(finishUrl).pathname, "/api/auth/callback/github/oauth-proxy");
    assert.equal(relay.headers.get("set-cookie"), null);
    const tampered = new URL(finishUrl);
    tampered.searchParams.set("profile", "tampered");
    const invalid = await auth.handler(new Request(tampered));
    assert.match(invalid.headers.get("location"), /invalid_profile/);
    assert.equal(invalid.headers.get("set-cookie"), null);
    const finish = await auth.handler(new Request(finishUrl));
    assert.equal(finish.status, 302);
    assert.equal(finish.headers.get("location"), `${siteUrl}/dashboard`);
    const cookies = finish.headers.getSetCookie();
    assert.ok(cookies.some((cookie) => cookie.includes("session_token=")));
    assert.ok(
      cookies.every((cookie) => !/domain=/i.test(cookie)),
      "Cookies must remain host-only",
    );
    const replay = await auth.handler(new Request(finishUrl));
    assert.match(replay.headers.get("location"), /state_mismatch/);
  });
}

test("forwarded origins are scoped to the product, protocol, and DNS label", () => {
  assert.equal(isDevelopmentOrigin(localOrigins[0], siteUrl), false);
  assert.equal(isDevelopmentOrigin(localOrigins[0], siteUrl, localOrigins), true);
  for (const origin of [
    "http://127.0.0.1:4506",
    "http://localhost:4505",
    "http://evil.example:4505",
  ]) {
    assert.equal(isDevelopmentOrigin(origin, siteUrl, localOrigins), false);
  }
  assert.equal(isDevelopmentOrigin("http://evil.example", siteUrl, ["http://evil.example"]), false);
  assert.equal(isDevelopmentOrigin(localOrigins[0], "https://production.com", localOrigins), false);
  for (const bad of [
    "https://evil.test",
    "https://other.test",
    "https://x.fixture.test.evil.test",
    "https://a.b.fixture.test",
    "http://x.fixture.test",
    "https://x.fixture.test:444",
    "https://-x.fixture.test",
  ]) {
    assert.equal(isDevelopmentOrigin(bad, "https://fixture.test"), false, bad);
  }
  const req = new Request("https://fixture.convex.site/api/auth/sign-in/social", {
    headers: {
      "x-better-auth-forwarded-host": "search.fixture.test",
      "x-better-auth-forwarded-proto": "https",
    },
  });
  assert.equal(
    developmentRequestOrigin(req, "https://fixture.test"),
    "https://search.fixture.test",
  );
  assert.equal(developmentRequestOrigin(req, "https://production.com"), undefined);
});
