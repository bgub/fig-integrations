# Fig Integrations

Native Fig adapters for external libraries. These packages use Fig public APIs and release independently of the Fig runtime and of one another.

| Package                 | Purpose                                                               | Initial version |
| ----------------------- | --------------------------------------------------------------------- | --------------- |
| `@bgub/fig-convex`      | Convex queries, live subscriptions, SSR, Suspense, and app data       | 0.1.0           |
| `@bgub/fig-better-auth` | Better Auth sessions, request tokens, proxying, and development OAuth | 0.1.0           |
| `@bgub/fig-virtual`     | TanStack Virtual Core with Fig lifecycle ownership                    | 0.1.0           |
| `@bgub/fig-charts`      | TanStack Charts DOM hosts with Fig lifecycle ownership                | 0.1.0           |

Import individual subpaths such as `@bgub/fig-convex/app` or `@bgub/fig-charts/chart`; no package has a root barrel. Packages contain compiled ESM, TypeScript declarations, documentation, and an MIT license. Fig remains a peer dependency so consumers own one runtime.

## Installation

```sh
pnpm add @bgub/fig@^2.0.0 @bgub/fig-dom@^2.0.0 convex@1.49.0 better-auth@1.7.18 @convex-dev/better-auth@0.13.0 @bgub/fig-convex@0.2.0 @bgub/fig-better-auth@0.2.0
pnpm add @bgub/fig-virtual@0.1.0 @bgub/fig-charts@0.1.0
```

Install only the adapters you need. `fig-convex/app` composes the token helper from `fig-better-auth`; their package dependency is intentional. Caller-owned sessions, backend authorization, product configuration, credentials, and logout policy remain in the application.

## Development

Use Node 24 and the pnpm version pinned in `package.json`. Dependencies use an isolated linker without hoisting; shared version choices live in the pnpm catalog.

```sh
pnpm install --frozen-lockfile
pnpm format
pnpm lint:fix
pnpm verify
```

Verification builds and typechecks every package, runs interaction tests against production and development Fig exports, and installs packed tarballs in temporary consumer projects. The package check verifies exports, declaration portability, and both supported Convex/Better Auth combinations without contacting a backend.

## Compatibility

Fig and Fig DOM 2.x are required. Convex adapters are tested with Better Auth 1.7.18 on Convex 1.49.0, which Convex Better Auth 0.13 requires through `convex-helpers`. The Convex Better Auth component is pinned to 0.13; Better Auth must remain below 1.8. TanStack Charts is pinned to 0.18.0 and Virtual Core to 3.17.8.

These are pre-1.0 integrations. Patch releases preserve their supported APIs; minor releases may introduce breaking changes. Consumer applications should pin an exact release when upgrading deliberately.

## Releases

[The release guide](docs/releases.md) describes independent package versioning and npm publishing through Tegami. Source provenance and consumer migration are recorded in [migration](docs/migration.md).
