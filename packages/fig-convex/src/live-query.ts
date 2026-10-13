import {
  type DataResourceKey,
  dataResource,
  type FigDataStoreHandle,
  readData,
  useSyncExternalStore,
} from "@bgub/fig";

export type QueryRetry = boolean | number | ((failureCount: number, error: Error) => boolean);

/** The two lifetimes a live data source must support. */
export interface LiveSource<T> {
  load(signal: AbortSignal): Promise<T>;
  subscribe(value: (value: T) => void, error: (error: Error) => void): () => void;
}

/**
 * Values belong to Fig; committed readers own the live connection.
 * Keep this handle stable and share it between readers of the same query.
 */
export function createLiveQuery<T>(
  data: FigDataStoreHandle,
  key: DataResourceKey,
  source: LiveSource<T>,
  retry?: QueryRetry,
) {
  const lifetime = new AbortController();
  const resource = dataResource({
    key: () => key,
    load: async ({ signal }) => {
      const active = AbortSignal.any([signal, lifetime.signal]);
      for (let failures = 0; ; failures++) {
        active.throwIfAborted();
        try {
          return await source.load(active);
        } catch (error) {
          active.throwIfAborted();
          const failure = error instanceof Error ? error : new Error(String(error));
          const again =
            typeof retry === "function"
              ? retry(failures, failure)
              : failures < (retry === true ? 3 : typeof retry === "number" ? retry : 0);
          if (!again) throw failure;
        }
      }
    },
  });
  const listeners = new Set<() => void>();
  let error: Error | undefined;
  let stop: (() => void) | undefined;
  let disposed = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    if (disposed) return () => {};
    listeners.add(listener);
    if (listeners.size === 1) {
      let active = true;
      const unsubscribe = source.subscribe(
        (value) => {
          if (!active) return;
          data.hydrate([{ key, value }]);
          error = undefined;
          notify();
        },
        (nextError) => {
          if (!active) return;
          error = nextError;
          notify();
        },
      );
      stop = () => {
        active = false;
        unsubscribe();
      };
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stop?.();
        stop = undefined;
      }
    };
  }

  return {
    resource,
    seed(value: T) {
      lifetime.signal.throwIfAborted();
      data.hydrate([{ key, value }]);
      error = undefined;
      notify();
    },
    setRetry(next: QueryRetry) {
      retry = next;
    },
    subscribe,
    getError: () => error,
    getServerError: () => undefined,
    retry() {
      lifetime.signal.throwIfAborted();
      error = undefined;
      data.invalidateData(resource);
      notify();
    },
    async refresh() {
      lifetime.signal.throwIfAborted();
      error = undefined;
      await data.refreshData(resource);
      notify();
    },
    async prefetchQuery() {
      try {
        await data.ensureData(resource);
      } catch {
        // Fig retains the rejection for the Suspense reader's error boundary.
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort(new Error("This query belongs to a disposed session"));
      stop?.();
      stop = undefined;
      error = new Error("This query belongs to a disposed session");
      notify();
      listeners.clear();
    },
  };
}

export function useSuspenseQuery<T>(query: ReturnType<typeof createLiveQuery<T>>) {
  const error = useSyncExternalStore(query.subscribe, query.getError, query.getServerError);
  if (error) throw error;
  return { data: readData(query.resource) };
}
