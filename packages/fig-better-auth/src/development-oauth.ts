import { createAuthMiddleware } from "better-auth/api";
import { oAuthProxy } from "better-auth/plugins";

function isAllowedLoopback(site: URL, localOrigins: readonly string[]) {
  return (
    localOrigins.includes(site.origin) &&
    site.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(site.hostname)
  );
}

/** Use a development Convex callback while keeping cookies on the preview app. */
export function developmentOAuthProxy(options: {
  enabled: boolean;
  siteUrl: string;
  convexSiteUrl?: string;
  localOrigins?: readonly string[];
}): ReturnType<typeof oAuthProxy> | undefined {
  const site = new URL(options.siteUrl);
  if (
    !options.enabled ||
    (!(site.protocol === "https:" && site.hostname.endsWith(".test")) &&
      !isAllowedLoopback(site, options.localOrigins ?? []))
  ) {
    return undefined;
  }
  if (!options.convexSiteUrl) throw new Error("Development OAuth requires CONVEX_SITE_URL");
  const callback = new URL(options.convexSiteUrl);
  if (callback.protocol !== "https:" || !callback.hostname.endsWith(".convex.site")) {
    throw new Error("Development OAuth requires an HTTPS Convex site URL");
  }
  const proxy = oAuthProxy({
    currentURL: site.origin,
    productionURL: callback.origin,
    maxAge: 60,
  });
  return {
    ...proxy,
    hooks: {
      ...proxy.hooks,
      before: [
        {
          matcher: (ctx: { path?: string }) => ctx.path === "/callback/:id",
          handler: createAuthMiddleware(async (ctx) => {
            // The provider must receive the same redirect_uri on both legs.
            ctx.context.baseURL = `${callback.origin}/api/auth`;
          }),
        },
        ...proxy.hooks.before,
      ],
    },
  };
}

/** Match only a configured app and one DNS-safe worktree label beneath it. */
export function isDevelopmentOrigin(
  origin: string,
  siteUrl: string,
  localOrigins: readonly string[] = [],
) {
  try {
    const site = new URL(siteUrl);
    const candidate = new URL(origin);
    if (
      site.protocol !== "https:" ||
      !site.hostname.endsWith(".test") ||
      candidate.origin !== origin
    )
      return false;
    if (isAllowedLoopback(candidate, localOrigins)) return true;
    if (
      site.protocol !== "https:" ||
      !site.hostname.endsWith(".test") ||
      candidate.protocol !== "https:" ||
      candidate.origin !== origin ||
      candidate.port !== site.port
    )
      return false;
    if (candidate.hostname === site.hostname) return true;
    const suffix = `.${site.hostname}`;
    if (!candidate.hostname.endsWith(suffix)) return false;
    const label = candidate.hostname.slice(0, -suffix.length);
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  } catch {
    return false;
  }
}

/** Forwarding headers are untrusted input; validate against this app's domain. */
export function developmentRequestOrigin(
  request: Request,
  siteUrl: string,
  localOrigins: readonly string[] = [],
) {
  const host = request.headers.get("x-better-auth-forwarded-host");
  const protocol = request.headers.get("x-better-auth-forwarded-proto");
  const origin = host && protocol ? `${protocol}://${host}` : new URL(request.url).origin;
  return isDevelopmentOrigin(origin, siteUrl, localOrigins) ? origin : undefined;
}
