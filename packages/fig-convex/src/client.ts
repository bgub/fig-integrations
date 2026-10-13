import type { FigDataStoreHandle } from "@bgub/fig";
import type { ConvexClient } from "convex/browser";
import type { FunctionReturnType } from "convex/server";

import { createQueryRegistry } from "./registry.ts";

/** The caller owns the client, its authentication, and its final close(). */
export function createConvexBrowserQueries(options: {
  data: FigDataStoreHandle;
  client: Pick<ConvexClient, "onUpdate">;
  scope: string;
}) {
  return createQueryRegistry(options.data, options.scope, (query, args) => ({
    load(signal) {
      const pending = Promise.withResolvers<FunctionReturnType<typeof query>>();
      const stop = options.client.onUpdate(query, args, pending.resolve, pending.reject);
      const abort = () => pending.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      return pending.promise.finally(() => {
        stop();
        signal.removeEventListener("abort", abort);
      });
    },
    subscribe(value, error) {
      return options.client.onUpdate(query, args, value, error);
    },
  }));
}
