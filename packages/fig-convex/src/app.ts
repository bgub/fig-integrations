import {
  createContext,
  type FigDataStoreHandle,
  readContext,
  useMemo,
  useStableEvent,
  useState,
  useSyncExternalStore,
} from "@bgub/fig";
import { createConvexTokenFetcher } from "@bgub/fig-better-auth/convex";
import { ConvexClient, ConvexHttpClient, type OptimisticUpdate } from "convex/browser";
import {
  type FunctionArgs,
  type ArgsAndOptions,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
  type OptionalRestArgs,
} from "convex/server";

import { createConvexBrowserQueries } from "./client.ts";
import { useSuspenseQuery as readQuery } from "./live-query.ts";
import { createConvexServerQueries } from "./server.ts";

export interface AppDataOptions {
  convexUrl: string;
  auth: {
    fetchToken: () => Promise<string | null>;
    subscribe: (
      listener: (session: {
        data?: { session: { id: string }; user: { id: string } } | null;
        isPending: boolean;
        isRefetching?: boolean;
        error?: unknown;
      }) => void,
    ) => () => void;
    onIdentityChange: () => void;
  };
}

type Query = FunctionReference<"query">;
export interface QueryOptions<Q extends Query> {
  query: Q;
  args: FunctionArgs<Q>;
  retry?: boolean | number | ((failureCount: number, error: Error) => boolean);
}
export function convexQuery<Q extends Query>(
  query: Q,
  ...args: OptionalRestArgs<Q>
): QueryOptions<Q> {
  const queryArgs = (args[0] ?? {}) as FunctionArgs<Q>;
  return {
    query,
    args: queryArgs,
  };
}
export interface QueryClient {
  setQueryData<Q extends Query>(options: QueryOptions<Q>, value: FunctionReturnType<Q>): void;
  fetchQuery<Q extends Query>(options: QueryOptions<Q>): Promise<FunctionReturnType<Q>>;
  prefetchQuery<Q extends Query>(options: QueryOptions<Q>): Promise<void>;
  invalidate(query?: Query): Promise<void>;
}

// The JWT is only decoded for cache partitioning, never for authorization.
// Convex verifies it. Never put the JWT itself into serialized Fig data keys.
function tokenScope(token: string | null) {
  if (!token) return "public";
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof payload.sub === "string")
      return JSON.stringify([payload.sub, payload.sessionId ?? payload.sid ?? null]);
  } catch {
    /* Invalid tokens must not share the public namespace. */
  }
  throw new Error("Cannot establish a cache identity from the authentication token");
}

export function createAppData(data: FigDataStoreHandle, options: AppDataOptions) {
  const browser = typeof window !== "undefined";
  const convexClient = browser
    ? new ConvexClient(options.convexUrl, { unsavedChangesWarning: false })
    : new ConvexHttpClient(options.convexUrl);
  let scope: string | undefined;
  let configuredToken: string | null | undefined;
  let registry: ReturnType<typeof createConvexServerQueries> | undefined;
  let tokens: ReturnType<typeof createConvexTokenFetcher> | undefined;
  let stopSession: (() => void) | undefined;
  let disposed = false;
  let revision = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    revision++;
    for (const listener of listeners) listener();
  };
  const queryRegistry = () => {
    if (disposed) throw new Error("App data has been disposed");
    if (!registry) throw new Error("Call appData.configureAuth(token) before loading queries");
    return registry;
  };
  const queryClient: QueryClient = {
    setQueryData: (options, value) =>
      queryRegistry().query(options.query, options.args).seed(value),
    fetchQuery: (options) =>
      data.ensureData(queryRegistry().query(options.query, options.args, options.retry).resource),
    prefetchQuery: (options) =>
      queryRegistry().query(options.query, options.args, options.retry).prefetchQuery(),
    async invalidate(query) {
      await queryRegistry().invalidate(query ? getFunctionName(query) : undefined);
    },
  };
  const app = {
    // Bootstrap identity for routing; the Convex client renews access tokens itself.
    get authToken() {
      return configuredToken;
    },
    async fetchAccessToken(forceRefreshToken = false) {
      if (disposed || configuredToken === undefined) return null;
      return tokens ? tokens.fetchAccessToken({ forceRefreshToken }) : configuredToken;
    },
    queryClient,
    convexClient,
    queryRegistry,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => revision,
    // Also called during initial root hydration, which may skip beforeLoad.
    // Establish the registry synchronously before any descendant query reader.
    configureAuth(token: string | null) {
      if (disposed) throw new Error("App data has been disposed");
      const nextScope = tokenScope(token);
      configuredToken = token;
      if (scope === nextScope) return;
      registry?.dispose();
      tokens?.clear();
      scope = nextScope;
      if (convexClient instanceof ConvexClient) {
        tokens = createConvexTokenFetcher({
          initialToken: token,
          fetchToken: options.auth.fetchToken,
        });
        convexClient.setAuth(token ? tokens.fetchAccessToken : async () => null);
        registry = createConvexBrowserQueries({
          data,
          client: convexClient,
          scope,
        });
        if (!stopSession) {
          let sessionId: string | null | undefined;
          stopSession = options.auth.subscribe((session) => {
            // Only a settled, successful session response can change identity.
            // Network failures may expose null data without meaning signed out.
            if (session.isPending || session.isRefetching || session.error) return;
            const next = session.data?.session.id ?? null;
            if (sessionId === undefined) {
              const [expectedUser, expectedSession] =
                scope === "public" ? [null, null] : JSON.parse(scope ?? "[]");
              if (
                (session.data?.user.id ?? null) === expectedUser &&
                (expectedSession == null || next === expectedSession)
              ) {
                sessionId = next;
                return;
              }
            }
            if (next === sessionId) return;
            sessionId = next;
            // Retire all private readers before refreshing the page into the new identity.
            registry?.dispose();
            tokens?.clear();
            configuredToken = undefined;
            convexClient.setAuth(async () => null);
            options.auth.onIdentityChange();
          });
        }
      } else {
        if (token) convexClient.setAuth(token);
        else convexClient.clearAuth();
        registry = createConvexServerQueries({
          data,
          client: convexClient,
          scope,
        });
      }
      notify();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      configuredToken = undefined;
      stopSession?.();
      registry?.dispose();
      tokens?.clear();
      listeners.clear();
      if (convexClient instanceof ConvexClient) void convexClient.close();
    },
  };
  return app;
}
export type AppData = ReturnType<typeof createAppData>;
export const AppDataContext = createContext<AppData | null>(null);
export function useAppData() {
  const app = readContext(AppDataContext);
  if (!app) throw new Error("AppDataContext is required");
  useSyncExternalStore(app.subscribe, app.snapshot, app.snapshot);
  return app;
}
export function useQueryClient() {
  return useAppData().queryClient;
}
export function useConvex() {
  return useAppData().convexClient;
}
export function useSuspenseQuery<Q extends Query>(options: QueryOptions<Q>) {
  const app = useAppData();
  return readQuery(app.queryRegistry().query(options.query, options.args, options.retry));
}
type MutationOptions<Q extends FunctionReference<"mutation">> = {
  optimisticUpdate?: OptimisticUpdate<FunctionArgs<Q>>;
};
export function useConvexMutation<Q extends FunctionReference<"mutation">>(
  mutation: Q,
  options?: MutationOptions<Q>,
): (...args: ArgsAndOptions<Q, MutationOptions<Q>>) => Promise<FunctionReturnType<Q>> {
  const client = useConvex();
  return useMemo(
    () =>
      (...args: ArgsAndOptions<Q, MutationOptions<Q>>): Promise<FunctionReturnType<Q>> => {
        const variables = (args[0] ?? {}) as FunctionArgs<Q>;
        return client instanceof ConvexClient
          ? client.mutation(mutation, variables, args[1] ?? options)
          : client.mutation(mutation, variables);
      },
    [client, getFunctionName(mutation), options?.optimisticUpdate],
  );
}
export function useConvexAction<Q extends FunctionReference<"action">>(action: Q) {
  const client = useConvex();
  return useMemo(
    () =>
      (...args: OptionalRestArgs<Q>): Promise<FunctionReturnType<Q>> =>
        client.action(action, (args[0] ?? {}) as FunctionArgs<Q>),
    [client, getFunctionName(action)],
  );
}
export const useAction = useConvexAction;

type Callbacks<T, A> = {
  onSuccess?: (data: T, variables: A) => unknown;
  onError?: (error: Error, variables: A) => unknown;
  onSettled?: (data: T | undefined, error: Error | null, variables: A) => unknown;
};
export function useMutation<T, A = void>(
  options: { mutationFn: (variables: A) => Promise<T> } & Callbacks<T, A>,
) {
  const [state, setState] = useState<{ pending: number; error: Error | null }>({
    pending: 0,
    error: null,
  });
  const mutateAsync = useStableEvent(async (variables: A, callbacks?: Callbacks<T, A>) => {
    setState((s) => ({ pending: s.pending + 1, error: null }));
    let value: T | undefined;
    let failure: Error | null = null;
    try {
      value = await options.mutationFn(variables);
      await options.onSuccess?.(value, variables);
      await callbacks?.onSuccess?.(value, variables);
      return value;
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      setState((s) => ({ ...s, error: failure }));
      await options.onError?.(failure, variables);
      await callbacks?.onError?.(failure, variables);
      throw failure;
    } finally {
      try {
        await options.onSettled?.(value, failure, variables);
        await callbacks?.onSettled?.(value, failure, variables);
      } finally {
        setState((s) => ({ ...s, pending: s.pending - 1 }));
      }
    }
  });
  const mutate = useStableEvent((variables: A, callbacks?: Callbacks<T, A>) => {
    void mutateAsync(variables, callbacks).catch(() => {});
  });
  return {
    mutateAsync,
    mutate,
    isPending: state.pending > 0,
    error: state.error,
  };
}
