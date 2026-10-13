import type { FigDataStoreHandle } from "@bgub/fig";
import {
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
} from "convex/server";
import { convexToJson } from "convex/values";

import { createLiveQuery, type LiveSource, type QueryRetry } from "./live-query.ts";

type Query = FunctionReference<"query">;
type SourceFactory = <Q extends Query>(
  query: Q,
  args: FunctionArgs<Q>,
) => LiveSource<FunctionReturnType<Q>>;

export function createQueryRegistry(
  data: FigDataStoreHandle,
  scope: string,
  source: SourceFactory,
) {
  const entries = new Map<string, ReturnType<typeof createLiveQuery<unknown>>>();
  let disposed = false;
  return {
    query<Q extends Query>(query: Q, args: FunctionArgs<Q>, retry?: QueryRetry) {
      if (disposed) throw new Error("This Convex query session has been disposed");
      const key = ["convex", scope, getFunctionName(query), convexToJson(args)] as const;
      const identity = JSON.stringify(key);
      const existing = entries.get(identity);
      // The canonical function name and arguments are the cache identity;
      // generated Convex references provide its argument and result types.
      if (existing) {
        if (retry !== undefined) existing.setRetry(retry);
        return existing as ReturnType<typeof createLiveQuery<FunctionReturnType<Q>>>;
      }
      const entry = createLiveQuery(data, key, source(query, args), retry);
      entries.set(identity, entry);
      return entry;
    },
    async invalidate(functionName?: string) {
      const refreshes: Promise<void>[] = [];
      for (const [identity, entry] of entries) {
        if (functionName === undefined || JSON.parse(identity)[2] === functionName)
          refreshes.push(entry.refresh());
      }
      await Promise.all(refreshes);
    },
    dispose() {
      disposed = true;
      for (const query of entries.values()) query.dispose();
      entries.clear();
    },
  };
}
