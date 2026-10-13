# Releases

All four packages release independently through Tegami. Add a `.tegami/<change>.md` entry naming only the packages affected by a change:

```md
---
packages:
  "@bgub/fig-convex":
    type: patch
---

## Describe the observable change
```

Use a patch bump for compatible fixes and a minor bump for breaking changes while versions are below 1.0. A coordinated change names each affected package. Run `pnpm verify` before committing.

CI verifies `main` and PRs. A successful `main` CI run invokes `publish.yml`, which runs `pnpm tegami ci`: pending changes create a Version Packages PR; merging that PR publishes the committed versions and GitHub release notes. Package artifacts include ESM and declarations. Only supported peer ranges are published.

npm trusted publishing must be configured for `bgub/fig-integrations`, workflow `publish.yml`, for each package. For a new package, `pnpm tegami npm pretrust --dry-run` previews setup and `pnpm tegami npm pretrust` registers it using an authenticated npm session. This bootstrap may publish a placeholder before the first implementation release. The source publish lock is authoritative; `pnpm tegami publish --dry-run` validates without publishing.

Publishing is authorized only for intentional release work. Repository creation and initial 0.1.0 publication were explicitly requested by the owner. Future development changes do not independently authorize pushing, merging, or publishing.
