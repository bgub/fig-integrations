import type { FigDataStoreHandle } from "@bgub/fig";
import type { ConvexHttpClient } from "convex/browser";
import type { OptionalRestArgs } from "convex/server";

import { createQueryRegistry } from "./registry.ts";

/** Create a new authenticated HTTP client and registry for every SSR request. */
export function createConvexServerQueries(options: {
  data: FigDataStoreHandle;
  client: Pick<ConvexHttpClient, "consistentQuery">;
  scope: string;
}) {
  return createQueryRegistry(options.data, options.scope, (query, args) => ({
    async load(signal) {
      signal.throwIfAborted();
      const value = await options.client.consistentQuery(
        query,
        // The descriptor always supplies arguments, including {} for no-arg queries.
        ...([args] as OptionalRestArgs<typeof query>),
      );
      signal.throwIfAborted();
      return value;
    },
    subscribe: () => () => {},
  }));
}
