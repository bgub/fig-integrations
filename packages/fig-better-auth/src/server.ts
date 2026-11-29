import { type GetTokenOptions, getToken } from "@convex-dev/better-auth/utils";

import { isDevelopmentOrigin } from "./development-oauth.ts";

/** Request-scoped token memoization replaces React.cache. */
export function createAuthRequest(
  request: Request,
  options: GetTokenOptions & { convexSiteUrl: string },
) {
  let pending: ReturnType<typeof getToken> | undefined;
  const tokenInfo = async (forceRefresh = false) => {
    if (!pending || forceRefresh) {
      // The token endpoint is a GET, even when the incoming request has a body.
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      headers.delete("transfer-encoding");
      headers.set("accept-encoding", "identity");
      pending = getToken(options.convexSiteUrl, headers, {
        ...options,
        forceRefresh,
      });
    }
    return await pending;
  };
  return {
    async getToken(forceRefresh = false) {
      return (await tokenInfo(forceRefresh)).token;
    },
    async callWithToken<T>(call: (token: string | undefined) => Promise<T>): Promise<T> {
      const token = await tokenInfo();
      try {
        return await call(token.token);
      } catch (error) {
        // Upstream 0.12.5 through 0.13.0 still treat isAuthError=true as a retry veto.
        // Preserve that contract despite the predicate's counterintuitive name.
        if (!options.jwtCache?.enabled || token.isFresh || options.jwtCache.isAuthError(error))
          throw error;
        return call((await tokenInfo(true)).token);
      }
    },
  };
}

/** Preserve redirects and Set-Cookie headers from the Convex auth endpoint. */
export async function proxyAuthRequest(
  request: Request,
  options: {
    convexSiteUrl: string;
    fetch?: typeof fetch;
    developmentSiteUrl?: string;
  },
) {
  const incoming = new URL(request.url);
  if (!incoming.pathname.startsWith("/api/auth/")) {
    throw new Error("Only /api/auth/ requests can use the authentication proxy");
  }
  // Vite receives HTTP behind Portless even when the browser uses HTTPS.
  // Only normalize explicitly configured development app/worktree hostnames.
  const publicOrigin =
    options.developmentSiteUrl &&
    isDevelopmentOrigin(`https://${incoming.host}`, options.developmentSiteUrl)
      ? new URL(`https://${incoming.host}`)
      : incoming;
  const target = new URL(options.convexSiteUrl);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  const forwarded = new Request(target, request);
  forwarded.headers.delete("transfer-encoding");
  forwarded.headers.delete("content-length");
  forwarded.headers.delete("connection");
  forwarded.headers.set("accept-encoding", "identity");
  forwarded.headers.set("host", target.host);
  for (const prefix of ["x-forwarded", "x-better-auth-forwarded"]) {
    forwarded.headers.set(`${prefix}-host`, publicOrigin.host);
    forwarded.headers.set(`${prefix}-proto`, publicOrigin.protocol.slice(0, -1));
  }
  const response = await (options.fetch ?? fetch)(forwarded, {
    redirect: "manual",
  });

  // Fetch has decoded the upstream transport. The downstream server must choose
  // its own framing and connection lifetime, including for uncompressed bodies.
  const headers = new Headers(response.headers);
  for (const name of (headers.get("connection") ?? "").split(",")) {
    if (name.trim()) headers.delete(name.trim());
  }
  for (const name of [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-encoding",
    "content-length",
  ])
    headers.delete(name);

  // Node fetch rewrites Sec-Fetch-Mode to cors upstream. Better Auth then
  // returns a navigation instruction as JSON, even for a browser document GET.
  // Use the original request to restore navigation; JS clients still need JSON.
  const mode = request.headers.get("sec-fetch-mode");
  const accept = request.headers.get("accept") ?? "";
  const navigation =
    mode === "navigate" || (!mode && /text\/html|application\/xhtml\+xml/i.test(accept));
  if (
    request.method === "GET" &&
    navigation &&
    response.ok &&
    headers.get("content-type")?.includes("application/json")
  ) {
    const data: unknown = await response
      .clone()
      .json()
      .catch(() => null);
    if (
      data &&
      typeof data === "object" &&
      "redirect" in data &&
      data.redirect === true &&
      "url" in data &&
      typeof data.url === "string"
    ) {
      const destination = URL.parse(data.url, publicOrigin);
      if (destination && ["http:", "https:"].includes(destination.protocol)) {
        // The auth provider validates callback destinations. Preserve its cookies
        // and signed query exactly, including external/loopback client callbacks.
        headers.set("location", destination.href);
        headers.set("cache-control", "no-store");
        headers.delete("content-type");
        await response.body?.cancel();
        return new Response(null, { status: 302, headers });
      }
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
