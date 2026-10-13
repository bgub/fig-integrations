import { useSyncExternalStore } from "@bgub/fig";

/** The vanilla Better Auth client's useSession property is a store, not a hook. */
export function createSessionReader<T>(
  store: { get(): T; subscribe(listener: () => void): () => void },
  serverSnapshot: T,
) {
  const subscribe = (listener: () => void) => store.subscribe(listener);
  const snapshot = () => store.get();
  const initialSnapshot = () => serverSnapshot;
  return function useSession() {
    return useSyncExternalStore(subscribe, snapshot, initialSnapshot);
  };
}
