# Fig Integrations

- Use Node 24 and the pinned pnpm version.
- Keep integrations independent of Foundry, Garage, and Fig internals. Use public APIs and direct subpath exports; no barrels or default exports.
- Do not use `useEffect`; preserve Fig binding and abort-signal lifetimes.
- Declare direct dependencies in the package that uses them. Hoisting is disabled.
- Run `pnpm format`, `pnpm lint:fix`, and `pnpm verify` before committing. Use conventional commits.
- Include packed consumer checks when changing public exports, declarations, or peers.
- Packages version independently. Add a Tegami changelog for observable public changes; patches preserve compatibility and pre-1.0 minors may break APIs.
- Push and publish only when explicitly requested. Follow `docs/releases.md`.

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
