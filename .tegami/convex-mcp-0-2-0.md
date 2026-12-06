---
packages:
  "@bgub/convex-mcp":
    type: minor
---

## Support async access checks, multi-resource OAuth, and bulk grant revocation

- Allow `mcpOAuthProvider`'s `canAccess` predicate to return a `Promise<boolean>` for database-backed membership checks.
- Add `extraResources` to `mcpOAuthProvider` so one OAuth issuer can serve multiple resource audiences (such as an MCP endpoint and a companion API).
- Enforce `maxActiveGrants` in `grants.begin`, add `grants.revokeAll(userId)` for atomic user revocation, and remove the unused `grants.get` component query.
