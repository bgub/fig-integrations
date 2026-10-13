# Extraction and consumer migration

The Convex and Better Auth adapters were reconciled from Foundry and Garage. Garage contains all Foundry regression cases plus mutation seeding, routing auth isolation, same-user session replacement, and token expiration renewal. The initial release retains that superset. Virtual and Charts were extracted from Foundry.

Source repositories: https://github.com/turbolobster/foundry and https://github.com/bgub/garage. No application code, credentials, environment files, or private records are included.

Replace local `workspace:*` adapter dependencies with `0.1.0`, remove the four copied package directories, and regenerate the consumer lockfile. Package subpath imports stay unchanged. Local adapter build commands are no longer needed; keep builds for workspace packages still owned by the application. Run application checks, tests, and builds against the packed release candidates before switching to the registry releases.

Shared configuration and credentials remain in each consuming application. The development OAuth relay is opt-in and validates its originating application's hostname; it does not configure a provider or a Convex deployment.
