import assert from "node:assert/strict";
import { test } from "node:test";

import { createConvexTokenFetcher } from "../dist/convex.js";
import { createAuthRequest, proxyAuthRequest } from "../dist/server.js";

test("token memoization is request-local and explicit refresh fetches again", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    calls++;
    return Response.json({ token: new Headers(options.headers).get("cookie") });
  });
  const request = (user) =>
    createAuthRequest(new Request("http://localhost:3000/", { headers: { cookie: user } }), {
      convexSiteUrl: "https://fixture.convex.site",
    });
  const alice = request("alice");
  const bob = request("bob");
  assert.deepEqual(await Promise.all([alice.getToken(), alice.getToken(), bob.getToken()]), [
    "alice",
    "alice",
    "bob",
  ]);
  assert.equal(calls, 2);
  assert.equal(await alice.getToken(true), "alice");
  assert.equal(calls, 3);
});

test("token lookup strips body framing and requests an uncompressed response", async (t) => {
  const request = new Request("https://app.example.com/submit", {
    method: "POST",
    headers: {
      cookie: "session=alice",
      "content-length": "42",
      "transfer-encoding": "chunked",
      "accept-encoding": "gzip",
    },
    body: "{}",
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), "https://fixture.convex.site/custom/auth/convex/token");
    const headers = new Headers(options.headers);
    assert.equal(headers.get("content-length"), null);
    assert.equal(headers.get("transfer-encoding"), null);
    assert.equal(headers.get("accept-encoding"), "identity");
    assert.equal(headers.get("cookie"), "session=alice");
    assert.equal(headers.get("host"), "fixture.convex.site");
    return Response.json({ token: "fresh" });
  });
  const auth = createAuthRequest(request, {
    convexSiteUrl: "https://fixture.convex.site",
    basePath: "custom/auth/",
  });
  assert.equal(await auth.getToken(), "fresh");
  assert.equal(await auth.getToken(true), "fresh");
  assert.equal(request.headers.get("content-length"), "42");
  assert.equal(request.headers.get("accept-encoding"), "gzip");
});

test("the auth proxy replaces transport and forwarding headers while streaming the body", async () => {
  const request = new Request("https://app.example.com:8443/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "content-length": "42",
      "transfer-encoding": "chunked",
      connection: "keep-alive",
      "accept-encoding": "gzip",
      "x-forwarded-host": "untrusted.example",
      "x-forwarded-proto": "http",
      "x-better-auth-forwarded-host": "untrusted.example",
      "x-better-auth-forwarded-proto": "http",
    },
    body: "{}",
  });
  await proxyAuthRequest(request, {
    convexSiteUrl: "https://fixture.convex.site",
    fetch: async (forwarded, init) => {
      for (const name of ["content-length", "transfer-encoding", "connection"]) {
        assert.equal(forwarded.headers.get(name), null);
      }
      assert.equal(forwarded.headers.get("host"), "fixture.convex.site");
      assert.equal(forwarded.headers.get("accept-encoding"), "identity");
      for (const prefix of ["x-forwarded", "x-better-auth-forwarded"]) {
        assert.equal(forwarded.headers.get(`${prefix}-host`), "app.example.com:8443");
        assert.equal(forwarded.headers.get(`${prefix}-proto`), "https");
      }
      assert.equal(forwarded.duplex, "half");
      assert.equal(await forwarded.text(), "{}");
      assert.equal(init.redirect, "manual");
      return new Response(null);
    },
  });
  assert.equal(request.headers.get("connection"), "keep-alive");
  assert.equal(request.headers.get("x-forwarded-host"), "untrusted.example");
});

test("initial tokens are reused and forced renewal is deduplicated", async () => {
  let calls = 0;
  const pending = Promise.withResolvers();
  const tokens = createConvexTokenFetcher({
    initialToken: "initial",
    fetchToken: () => {
      calls++;
      return pending.promise;
    },
  });
  assert.equal(await tokens.fetchAccessToken(), "initial");
  assert.equal(calls, 0);
  const first = tokens.fetchAccessToken({ forceRefreshToken: true });
  const second = tokens.fetchAccessToken({ forceRefreshToken: true });
  assert.equal(first, second);
  pending.resolve("renewed");
  assert.equal(await first, "renewed");
  assert.equal(await tokens.fetchAccessToken(), "renewed");
  assert.equal(calls, 1);
});

test("a late token from an old session cannot repopulate the cache", async () => {
  const old = Promise.withResolvers();
  let calls = 0;
  const tokens = createConvexTokenFetcher({
    fetchToken: () => (++calls === 1 ? old.promise : Promise.resolve("new-user")),
  });
  const first = tokens.fetchAccessToken();
  tokens.clear();
  assert.equal(await tokens.fetchAccessToken(), "new-user");
  old.resolve("old-user");
  assert.equal(await first, null);
  assert.equal(await tokens.fetchAccessToken(), "new-user");
});

test("failed refresh does not retain the previous token", async () => {
  const tokens = createConvexTokenFetcher({
    initialToken: "expired",
    fetchToken: async () => {
      throw new Error("Unauthorized");
    },
  });
  assert.equal(await tokens.fetchAccessToken({ forceRefreshToken: true }), null);
  assert.equal(await tokens.fetchAccessToken(), null);
});

test("the auth proxy forwards body, cookies, origin and manual redirects", async () => {
  const response = new Response(null, {
    status: 302,
    headers: {
      location: "/settings",
      "set-cookie": "test-session=value; HttpOnly",
    },
  });
  const request = new Request(
    "http://localhost:3000/api/auth/sign-in/email?callbackURL=%2Fsettings",
    {
      method: "POST",
      headers: {
        cookie: "test-session=old",
        origin: "http://localhost:3000",
        "content-type": "application/json",
      },
      body: '{"email":"fixture@example.com"}',
    },
  );
  const result = await proxyAuthRequest(request, {
    convexSiteUrl: "https://fixture.convex.site",
    fetch: async (forwarded, init) => {
      assert.equal(
        forwarded.url,
        "https://fixture.convex.site/api/auth/sign-in/email?callbackURL=%2Fsettings",
      );
      assert.equal(forwarded.method, "POST");
      assert.equal(forwarded.headers.get("cookie"), "test-session=old");
      assert.equal(forwarded.headers.get("origin"), "http://localhost:3000");
      assert.equal(await forwarded.text(), '{"email":"fixture@example.com"}');
      assert.equal(init.redirect, "manual");
      return response;
    },
  });
  assert.equal(result.status, response.status);
  assert.deepEqual([...result.headers], [...response.headers]);
  assert.equal(await result.text(), "");
  assert.equal(result.headers.get("set-cookie"), "test-session=value; HttpOnly");
});

test("the auth proxy rejects routes outside its endpoint", async () => {
  await assert.rejects(
    proxyAuthRequest(new Request("http://localhost:3000/admin"), {
      convexSiteUrl: "https://fixture.convex.site",
    }),
    /Only \/api\/auth/,
  );
});

test("upstream 0.12.5 retries cached JWT failures only when isAuthError is false", async (t) => {
  const jwt = `e30.${Buffer.from(JSON.stringify({ sub: "alice", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.signature`;
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async () => {
    refreshes++;
    return Response.json({ token: "renewed" });
  });
  const request = () =>
    createAuthRequest(
      new Request("http://localhost/", {
        headers: { cookie: `better-auth.convex_jwt=${jwt}` },
      }),
      {
        convexSiteUrl: "https://fixture.convex.site",
        jwtCache: {
          enabled: true,
          isAuthError: (error) => error.message === "auth",
        },
      },
    );
  const seen = [];
  const result = await request().callWithToken(async (token) => {
    seen.push(token);
    if (seen.length === 1) throw new Error("cached credential rejected");
    return "ok";
  });
  assert.equal(result, "ok");
  assert.deepEqual(seen, [jwt, "renewed"]);
  assert.equal(refreshes, 1);
  await assert.rejects(
    request().callWithToken(async () => {
      throw new Error("auth");
    }),
    /auth/,
  );
  assert.equal(refreshes, 1);
});

test("a failed retry is propagated without repeating the call again", async (t) => {
  const jwt = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.signature`;
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async () => {
    refreshes++;
    return Response.json({ token: "renewed" });
  });
  const request = createAuthRequest(
    new Request("https://app.example.com/", {
      headers: { cookie: `better-auth.convex_jwt=${jwt}` },
    }),
    {
      convexSiteUrl: "https://fixture.convex.site",
      jwtCache: { enabled: true, isAuthError: () => false },
    },
  );
  const failure = new Error("operation failed");
  const seen = [];
  await assert.rejects(
    request.callWithToken(async (token) => {
      seen.push(token);
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(seen, [jwt, "renewed"]);
  assert.equal(refreshes, 1);
  assert.equal(await request.getToken(), "renewed");
});

test("custom cookie prefixes and expiration tolerance reach the upstream token helper", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const jwt = `e30.${Buffer.from(JSON.stringify({ exp: 1_799_999_990 })).toString("base64url")}.signature`;
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async () => {
    refreshes++;
    return Response.json({ token: "renewed" });
  });
  const auth = (expirationToleranceSeconds) =>
    createAuthRequest(
      new Request("https://app.example.com/", {
        headers: { cookie: `__Secure-custom.convex_jwt=${jwt}` },
      }),
      {
        convexSiteUrl: "https://fixture.convex.site",
        cookiePrefix: "custom",
        jwtCache: {
          enabled: true,
          expirationToleranceSeconds,
          isAuthError: () => false,
        },
      },
    );
  assert.equal(await auth(60).getToken(), jwt);
  assert.equal(refreshes, 0);
  assert.equal(await auth(0).getToken(), "renewed");
  assert.equal(refreshes, 1);
  assert.equal(await auth(60).getToken(true), "renewed");
  assert.equal(refreshes, 2);
});

test("decoded proxy responses preserve multiple cookies and redirects without compression headers", async () => {
  const cookies = ["session=one; HttpOnly; Path=/", "jwt=two; HttpOnly; Path=/"];
  const headers = new Headers({
    "content-encoding": "gzip",
    "content-length": "999",
    location: "/settings",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  const response = await proxyAuthRequest(
    new Request("https://app.example.com/api/auth/callback"),
    {
      convexSiteUrl: "https://fixture.convex.site",
      fetch: async () => new Response("decoded body", { status: 302, headers }),
    },
  );
  assert.equal(await response.text(), "decoded body");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/settings");
  assert.deepEqual(response.headers.getSetCookie(), cookies);
  assert.equal(response.headers.get("content-encoding"), null);
  assert.equal(response.headers.get("content-length"), null);
});

test("fresh JWT failures never repeat a mutation", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ token: "fresh" }));
  const request = createAuthRequest(new Request("http://localhost/"), {
    convexSiteUrl: "https://fixture.convex.site",
    jwtCache: { enabled: true, isAuthError: () => false },
  });
  let calls = 0;
  await assert.rejects(
    request.callWithToken(async () => {
      calls++;
      throw new Error("failure");
    }),
    /failure/,
  );
  assert.equal(calls, 1);
});

test("plain chunked responses discard upstream framing and connection headers", async () => {
  const response = await proxyAuthRequest(
    new Request("https://app.example.com/api/auth/sign-in/social"),
    {
      convexSiteUrl: "https://fixture.convex.site",
      fetch: async () =>
        Response.json(
          { url: "https://provider.example", redirect: true },
          {
            headers: {
              "transfer-encoding": "chunked",
              connection: "keep-alive, x-upstream-only",
              "keep-alive": "timeout=5",
              "x-upstream-only": "private",
              "set-cookie": "oauth-state=test; HttpOnly; Path=/",
            },
          },
        ),
    },
  );
  assert.equal(response.headers.get("transfer-encoding"), null);
  assert.equal(response.headers.get("connection"), null);
  assert.equal(response.headers.get("keep-alive"), null);
  assert.equal(response.headers.get("x-upstream-only"), null);
  assert.deepEqual(await response.json(), {
    url: "https://provider.example",
    redirect: true,
  });
  assert.deepEqual(response.headers.getSetCookie(), ["oauth-state=test; HttpOnly; Path=/"]);
});

test("Portless development HTTPS survives Vite's internal HTTP request URL", async () => {
  for (const [host, configured, expected] of [
    ["search.tinylingo.test", "https://tinylingo.test", "https"],
    ["search.mailnuke.test", "https://tinylingo.test", "http"],
    ["search.tinylingo.test", undefined, "http"],
  ]) {
    await proxyAuthRequest(new Request(`http://${host}/api/auth/get-session`), {
      convexSiteUrl: "https://fixture.convex.site",
      developmentSiteUrl: configured,
      fetch: async (request) => {
        assert.equal(request.headers.get("x-better-auth-forwarded-proto"), expected);
        assert.equal(request.headers.get("x-better-auth-forwarded-host"), host);
        return Response.json({});
      },
    });
  }
});

test("expired tokens renew once for concurrent media and Convex requests", async () => {
  const jwt = (expiresAt) =>
    `e30.${btoa(JSON.stringify({ sub: "fixture", exp: expiresAt }))}.signature`;
  const fresh = jwt(Math.floor(Date.now() / 1000) + 3600);
  const pending = Promise.withResolvers();
  let calls = 0;
  const tokens = createConvexTokenFetcher({
    initialToken: jwt(Math.floor(Date.now() / 1000) + 10),
    fetchToken: () => {
      calls++;
      return pending.promise;
    },
  });
  const first = tokens.fetchAccessToken();
  assert.equal(first, tokens.fetchAccessToken());
  assert.equal(calls, 1);
  pending.resolve(fresh);
  assert.equal(await first, fresh);
  assert.equal(await tokens.fetchAccessToken(), fresh);
  assert.equal(calls, 1);
});
