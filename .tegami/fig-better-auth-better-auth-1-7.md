---
packages:
  "@bgub/fig-better-auth":
    type: minor
  "@bgub/fig-convex":
    type: minor
---

## Support Better Auth 1.7 and Convex Better Auth 0.13

`@bgub/fig-better-auth` now requires `better-auth` 1.7.18 or later within 1.7
and `@convex-dev/better-auth` 0.13, which itself needs Convex 1.49 or later.
`@bgub/fig-convex` depends on this release, so it carries the same
requirements. Upgrade both packages and all three peers together.

Better Auth 1.7 moves the OAuth proxy callback to
`/api/auth/callback/:provider/oauth-proxy`; the development proxy API is
unchanged. Convex Better Auth 0.13 honors a forwarded origin only when it is
listed in `trustedOrigins`, so apps with several development origins must trust
them; see the `@bgub/fig-better-auth` README.
