import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { proxyAuthRequest } from "../dist/server.js";

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

test("decoded upstream gzip is forwarded without compression metadata, preserving cookies and redirects", async (t) => {
  const value = {
    session: { id: "one" },
    user: { name: "A repeated name ".repeat(20) },
  };
  const compressed = gzipSync(JSON.stringify(value));
  const cookies = ["session=one; HttpOnly; Path=/", "jwt=two; HttpOnly; Path=/"];
  let upstreamCalls = 0;
  const upstream = await listen(t, (request, response) => {
    upstreamCalls++;
    response.writeHead(request.url.includes("redirect") ? 302 : 200, {
      "content-type": "application/json",
      "content-encoding": "gzip",
      "content-length": compressed.length,
      "set-cookie": cookies,
      location: "/api/auth/get-session",
    });
    response.end(compressed);
  });
  const proxy = await listen(t, async (request, response) => {
    try {
      const result = await proxyAuthRequest(new Request(`http://localhost${request.url}`), {
        convexSiteUrl: upstream,
      });
      const headers = Object.fromEntries(result.headers);
      headers["set-cookie"] = result.headers.getSetCookie();
      response.writeHead(result.status, headers);
      response.end(Buffer.from(await result.arrayBuffer()));
    } catch (error) {
      response.destroy(error);
    }
  });
  for (const [path, status] of [
    ["get-session", 200],
    ["redirect", 302],
  ]) {
    const result = await fetch(`${proxy}/api/auth/${path}`, {
      redirect: "manual",
    });
    assert.deepEqual(await result.json(), value);
    assert.equal(result.status, status);
    assert.equal(result.headers.get("content-encoding"), null);
    assert.equal(result.headers.get("content-length"), null);
    assert.deepEqual(result.headers.getSetCookie(), cookies);
    assert.equal(result.headers.get("location"), "/api/auth/get-session");
  }
  assert.equal(upstreamCalls, 2);
});

test("browser OAuth navigation survives Node fetch rewriting its mode to cors", async (t) => {
  const destination = "/connect/login?state=test&sig=abc%2Bdef%3D";
  const upstream = await listen(t, (request, response) => {
    assert.equal(request.headers["sec-fetch-mode"], "cors");
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": ["session=one; HttpOnly; Path=/", "state=two; HttpOnly; Path=/"],
    });
    response.end(JSON.stringify({ redirect: true, url: destination }));
  });
  for (const path of ["oauth2/authorize", "callback/google"]) {
    const result = await proxyAuthRequest(
      new Request(`https://cada.example/api/auth/${path}`, {
        headers: { "sec-fetch-mode": "navigate", accept: "text/html" },
      }),
      { convexSiteUrl: upstream },
    );
    assert.equal(result.status, 302);
    assert.equal(result.headers.get("location"), `https://cada.example${destination}`);
    assert.equal(result.headers.getSetCookie().length, 2);
    assert.equal(result.headers.get("cache-control"), "no-store");
  }
});

test("fetch callers keep JSON; only safe upstream navigation instructions redirect", async () => {
  for (const [mode, accept, method, body, expected] of [
    ["cors", "text/html", "GET", { redirect: true, url: "/connect" }, 200],
    ["", "application/json", "GET", { redirect: true, url: "/connect" }, 200],
    ["navigate", "text/html", "POST", { redirect: true, url: "/connect" }, 200],
    ["navigate", "text/html", "GET", { error: "invalid_client" }, 200],
    ["navigate", "text/html", "GET", { redirect: true, url: "javascript:alert(1)" }, 200],
    [
      "",
      "text/html",
      "GET",
      { redirect: true, url: "http://127.0.0.1:51555/callback?code=test" },
      302,
    ],
  ]) {
    const result = await proxyAuthRequest(
      new Request("https://cada.example/api/auth/oauth2/authorize", {
        method,
        headers: { ...(mode ? { "sec-fetch-mode": mode } : {}), accept },
      }),
      {
        convexSiteUrl: "https://backend.example",
        fetch: async () => Response.json(body),
      },
    );
    assert.equal(result.status, expected);
    if (expected === 200) assert.deepEqual(await result.json(), body);
    else assert.equal(result.headers.get("location"), body.url);
  }
});
