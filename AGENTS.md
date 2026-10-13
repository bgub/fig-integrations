# Fig Integrations

- Use Node 24 and the pinned pnpm version.
- Keep integrations independent of Foundry, Garage, and Fig internals. Use public APIs and direct subpath exports; no barrels or default exports.
- Do not use `useEffect`; preserve Fig binding and abort-signal lifetimes.
- Declare direct dependencies in the package that uses them. Hoisting is disabled.
- Run `pnpm format`, `pnpm lint:fix`, and `pnpm verify` before committing. Use conventional commits.
- Include packed consumer checks when changing public exports, declarations, or peers.
- Packages version independently. Add a Tegami changelog for observable public changes; patches preserve compatibility and pre-1.0 minors may break APIs.
- Push and publish only when explicitly requested. Follow `docs/releases.md`.
