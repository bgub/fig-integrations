import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import {
  createDataStore,
  createElement,
  ErrorBoundary,
  readPromise,
  Suspense,
  useBeforePaint,
} from "@bgub/fig";
import { createRoot, hydrateRoot } from "@bgub/fig-dom";
import { act } from "@bgub/fig-dom/test-utils";
import { renderToHtml } from "@bgub/fig-server";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { Window } from "happy-dom";

// Load the actual web integration and Fig adapters, replacing only external
// transport/configuration edges. Node's hooks avoid a second bundled Fig runtime.
const fixture = {
  clients: [],
  httpQueries: [],
  sessionReads: 0,
  sessionSubscriptions: 0,
  tokenRequests: 0,
  reloads: 0,
  session: {
    data: null,
    isPending: true,
    error: null,
    isRefetching: false,
    refetch() {},
  },
  sessionListeners: new Set(),
};
class BrowserClient {
  constructor() {
    this.updates = [];
    this.authCalls = 0;
    this.closed = 0;
    this.mutations = [];
    fixture.clients.push(this);
  }
  setAuth(fetchToken) {
    this.fetchToken = fetchToken;
    this.authCalls++;
  }
  onUpdate(query, args, value, error) {
    const subscription = { query, args, value, error, active: true };
    this.updates.push(subscription);
    return () => {
      subscription.active = false;
    };
  }
  mutation(query, args, options) {
    const pending = Promise.withResolvers();
    this.mutations.push({ query, args, options, ...pending });
    return pending.promise;
  }
  action(query, args) {
    return this.mutation(query, args);
  }
  close() {
    this.closed++;
    return Promise.resolve();
  }
}
class HttpClient {
  setAuth(token) {
    this.token = token;
  }
  clearAuth() {
    this.token = null;
  }
  async consistentQuery(query, args) {
    fixture.httpQueries.push({ name: getFunctionName(query), args });
    return this.token ? "private server value" : "public server value";
  }
}
const auth = {
  useSession: {
    get() {
      fixture.sessionReads++;
      return fixture.session;
    },
    subscribe(listener) {
      fixture.sessionSubscriptions++;
      fixture.sessionListeners.add(listener);
      listener(fixture.session);
      return () => {
        fixture.sessionListeners.delete(listener);
      };
    },
  },
  convex: {
    async token() {
      fixture.tokenRequests++;
      return { data: { token: null } };
    },
  },
};
globalThis.__figDataFixture = { BrowserClient, HttpClient, auth };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    const mocks = {
      "convex/browser": "transport",
      "better-auth/client": "auth",
      "@/env": "env",
    };
    if (mocks[specifier]) return { url: `fig-test:${mocks[specifier]}`, shortCircuit: true };
    const aliases = {
      "@bgub/fig-convex/client": "../src/client.ts",
      "@bgub/fig-convex/server": "../src/server.ts",
      "@bgub/fig-convex/query": "../src/live-query.ts",
      "@bgub/fig-better-auth/client": "../../fig-better-auth/src/client.ts",
      "@bgub/fig-better-auth/convex": "../../fig-better-auth/src/convex.ts",
    };
    if (aliases[specifier]) return next(new URL(aliases[specifier], import.meta.url).href, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    const sources = {
      "fig-test:transport":
        "export const {BrowserClient: ConvexClient,HttpClient: ConvexHttpClient} = globalThis.__figDataFixture;",
      "fig-test:auth":
        "export function createAuthClient() { return globalThis.__figDataFixture.auth; }",
      "fig-test:env": 'export const env = {VITE_CONVEX_URL:"https://fixture.convex.cloud"};',
    };
    return sources[url]
      ? { format: "module", source: sources[url], shortCircuit: true }
      : next(url, context);
  },
});
const {
  createAppData: createData,
  AppDataContext,
  convexQuery,
  useSuspenseQuery,
  useMutation,
  useConvexMutation,
} = await import("../dist/app.js");
const { createSessionReader } = await import("@bgub/fig-better-auth/client");
const useSession = createSessionReader(auth.useSession, fixture.session);
const createAppData = (data) =>
  createData(data, {
    convexUrl: "https://fixture.convex.cloud",
    auth: {
      fetchToken: async () => (await auth.convex.token()).data?.token ?? null,
      subscribe: auth.useSession.subscribe,
      onIdentityChange: () => {
        fixture.reloads++;
      },
    },
  });

const readsOnImport = fixture.sessionReads;
const subscriptionsOnImport = fixture.sessionSubscriptions;
const window = new Window();
for (const name of [
  "document",
  "Node",
  "Element",
  "HTMLElement",
  "Text",
  "Comment",
  "DocumentFragment",
  "MutationObserver",
]) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: window[name],
  });
}
const browserWindow = {
  location: {
    reload() {
      fixture.reloads++;
    },
  },
};
function browser(enabled) {
  if (enabled) globalThis.window = browserWindow;
  else delete globalThis.window;
}
after(async () => {
  hooks.deregister();
  delete globalThis.__figDataFixture;
  await window.happyDOM.close();
});
const query = convexQuery(makeFunctionReference("fixture:read"));
function jwt(user, session = "session-one") {
  return `e30.${Buffer.from(JSON.stringify({ sub: user, sessionId: session })).toString("base64url")}.signature`;
}
function Root({ app, token, children }) {
  app.configureAuth(token);
  return createElement(AppDataContext, { value: app }, children);
}
function Reader() {
  return createElement("p", null, useSuspenseQuery(query).data);
}
function SessionReader() {
  const session = useSession();
  return createElement("p", null, session.data?.user.id ?? "pending");
}
function container(t, html = "") {
  const element = document.createElement("div");
  element.innerHTML = html;
  document.body.append(element);
  t.after(() => element.remove());
  return element;
}
function publishSession(value) {
  fixture.session = { ...fixture.session, ...value };
  for (const listener of fixture.sessionListeners) listener(fixture.session);
}

test("web auth import and repeated SSR reads never mount or read the browser session store", async () => {
  browser(false);
  assert.equal(readsOnImport, 0);
  assert.equal(subscriptionsOnImport, 0);
  const reads = fixture.sessionReads;
  const subscriptions = fixture.sessionSubscriptions;
  publishSession({
    data: { user: { id: "browser-secret" }, session: { id: "secret" } },
    isPending: false,
  });
  assert.equal(await renderToHtml(createElement(SessionReader)), "<p>pending</p>");
  assert.equal(await renderToHtml(createElement(SessionReader)), "<p>pending</p>");
  assert.equal(fixture.sessionReads, reads);
  assert.equal(fixture.sessionSubscriptions, subscriptions);
  publishSession({ data: null, isPending: true });
});

test("routing authentication stays isolated between app instances and clears on disposal", () => {
  browser(false);
  const firstData = createDataStore();
  const secondData = createDataStore();
  const first = createAppData(firstData);
  const second = createAppData(secondData);
  try {
    first.configureAuth(jwt("alice"));
    assert.equal(first.authToken, jwt("alice"));
    assert.equal(second.authToken, undefined);
    second.configureAuth(null);
    assert.equal(second.authToken, null);
    assert.equal(first.authToken, jwt("alice"));
    first.dispose();
    assert.equal(first.authToken, undefined);
  } finally {
    first.dispose();
    second.dispose();
    firstData.dispose();
    secondData.dispose();
  }
});

test("hydration without beforeLoad prepares the private registry before readers and reuses SSR data", async (t) => {
  browser(false);
  const serverData = createDataStore();
  const server = createAppData(serverData);
  const token = jwt("alice");
  server.configureAuth(token);
  assert.equal(await server.queryClient.fetchQuery(query), "private server value");
  const html = await renderToHtml(
    createElement(Root, { app: server, token }, createElement(Reader)),
    { dataStore: serverData },
  );
  const initialData = serverData.snapshot();
  assert.equal(JSON.stringify(initialData).includes(token), false);
  server.dispose();
  serverData.dispose();
  browser(true);
  const data = createDataStore({ initialData });
  const app = createAppData(data);
  const client = fixture.clients.at(-1);
  assert.throws(() => app.queryRegistry(), /configureAuth/);
  const element = container(t, html);
  const original = element.firstChild;
  let root;
  t.after(async () => {
    await act(() => root?.unmount());
    app.dispose();
    data.dispose();
  });
  await act(() => {
    root = hydrateRoot(element, createElement(Root, { app, token }, createElement(Reader)), {
      dataStore: data,
    });
  });
  assert.equal(element.firstChild, original);
  assert.equal(element.textContent, "private server value");
  assert.equal(client.updates.length, 1); // committed live reader only; no preload transport
  assert.equal(client.authCalls, 1);
  assert.equal(await client.fetchToken(), token);
  await act(() => root.render(createElement(Root, { app, token }, createElement(Reader))));
  assert.equal(client.authCalls, 1);
  assert.equal(client.updates.length, 1);
  await act(() => client.updates[0].value("live value"));
  assert.equal(element.textContent, "live value");
  await act(() => root.unmount());
  assert.equal(client.closed, 0);
  app.dispose();
  assert.equal(client.closed, 1);
  assert.equal(client.updates[0].active, false);
  assert.equal(fixture.sessionListeners.size, 0);
  client.updates[0].value("late private result");
  assert.equal(element.textContent, "");
});

// Also run with node --conditions=fig-development --test to exercise native
// first-mount strict effect replay, which aborts effects during cold hydration.
test("hydrated document Suspense recovery and remount preserve externally owned app data until owner teardown", async (t) => {
  const signals = [];
  function Document({ pending }) {
    useBeforePaint((signal) => {
      signals.push(signal);
    }, []);
    return createElement(SuspendedReader, { pending });
  }
  function SuspendedReader({ pending }) {
    if (pending) readPromise(pending);
    return createElement(Reader);
  }
  const token = jwt("alice");
  const tree = (app, pending = null, key = "initial") =>
    createElement(
      Suspense,
      { fallback: createElement("p", { id: "loading" }, "loading") },
      createElement(Root, { app, token, key }, createElement(Document, { pending })),
    );
  browser(false);
  const serverData = createDataStore();
  const server = createAppData(serverData);
  server.configureAuth(token);
  await server.queryClient.fetchQuery(query);
  const html = await renderToHtml(tree(server), { dataStore: serverData });
  const initialData = serverData.snapshot();
  server.dispose();
  serverData.dispose();
  signals.length = 0;
  browser(true);
  const data = createDataStore({ initialData });
  const app = createAppData(data);
  const client = fixture.clients.at(-1);
  const element = container(t, html);
  const original = element.querySelector("p");
  let root;
  t.after(async () => {
    await act(() => root?.unmount());
    app.dispose();
    data.dispose();
  });
  await act(() => {
    root = hydrateRoot(element, tree(app), { dataStore: data });
  });
  assert.equal(element.querySelector("p"), original);
  assert.equal(element.textContent, "private server value");
  const registry = app.queryRegistry();
  const sessionListeners = fixture.sessionListeners.size;
  const hydratedSignal = signals.at(-1);
  assert.equal(hydratedSignal.aborted, false);
  if (import.meta.resolve("@bgub/fig").includes("/dist-development/")) {
    assert.ok(signals.some((signal) => signal.aborted));
  }
  const pending = Promise.withResolvers();
  await act(() => root.render(tree(app, pending.promise)));
  assert.equal(element.querySelector("#loading")?.textContent, "loading");
  // Native Fig aborts committed effects when Suspense hides their subtree.
  // That signal must never be treated as teardown of the router-owned app.
  assert.equal(hydratedSignal.aborted, true);
  assert.equal(client.closed, 0);
  assert.equal(app.queryRegistry(), registry);
  assert.equal(fixture.sessionListeners.size, sessionListeners);
  await act(() => pending.resolve());
  assert.equal(element.querySelector("#loading"), null);
  assert.equal(element.textContent, "private server value");
  assert.equal(signals.at(-1).aborted, false);
  await act(() => root.render(tree(app, null, "remounted")));
  assert.equal(element.textContent, "private server value");
  assert.notEqual(element.querySelector("p"), original);
  assert.equal(app.queryRegistry(), registry);
  assert.equal(client.closed, 0);
  assert.equal(client.authCalls, 1);
  const live = client.updates.at(-1);
  assert.equal(live.active, true);
  await act(() => live.value("live after recovery"));
  assert.equal(element.textContent, "live after recovery");
  await act(() => root.unmount());
  assert.equal(client.closed, 0);
  assert.equal(app.queryRegistry(), registry);
  app.dispose();
  data.dispose();
  assert.equal(client.closed, 1);
  assert.equal(
    client.updates.every((update) => !update.active),
    true,
  );
  assert.equal(fixture.sessionListeners.size, 0);
  assert.equal(await client.fetchToken(), null);
  assert.throws(() => app.configureAuth(token), /App data has been disposed/);
  assert.throws(() => app.queryRegistry(), /App data has been disposed/);
  live.value("late private result");
  assert.equal(element.textContent, "");
  app.dispose();
  assert.equal(client.closed, 1);
});

test("public preparation never requests an auth token and sign-out retires private readers", async (t) => {
  browser(true);
  const data = createDataStore();
  const app = createAppData(data);
  const client = fixture.clients.at(-1);
  t.after(() => {
    app.dispose();
    data.dispose();
    publishSession({ data: null, isPending: true });
  });
  const tokenRequests = fixture.tokenRequests;
  app.configureAuth(null);
  assert.equal(await client.fetchToken(), null);
  assert.equal(fixture.tokenRequests, tokenRequests);
  app.configureAuth(jwt("alice"));
  const pending = app.queryClient.prefetchQuery(query);
  client.updates.at(-1).value("alice's data");
  await pending;
  publishSession({
    data: { user: { id: "alice" }, session: { id: "session-one" } },
    isPending: false,
  });
  const element = container(t);
  const root = createRoot(element, { dataStore: data });
  t.after(() => act(() => root.unmount()));
  await act(() =>
    root.render(
      createElement(
        AppDataContext,
        { value: app },
        createElement(
          ErrorBoundary,
          { fallback: createElement("p", null, "signed out") },
          createElement(Reader),
        ),
      ),
    ),
  );
  const live = client.updates.at(-1);
  const reloads = fixture.reloads;
  await act(() => publishSession({ data: null, isPending: false }));
  assert.equal(fixture.reloads, reloads + 1);
  assert.equal(app.authToken, undefined);
  assert.equal(element.textContent, "signed out");
  assert.equal(live.active, false);
  await act(() => live.value("late alice data"));
  assert.equal(element.textContent, "signed out");
  assert.equal(await client.fetchToken(), null);
});

test("session readers react to store changes and release subscriptions on unmount", async (t) => {
  browser(true);
  publishSession({ data: null, isPending: true });
  const element = container(t);
  const root = createRoot(element);
  t.after(() => act(() => root.unmount()));
  await act(() => root.render(createElement(SessionReader)));
  assert.equal(element.textContent, "pending");
  await act(() =>
    publishSession({
      data: { user: { id: "alice" }, session: { id: "one" } },
      isPending: false,
    }),
  );
  assert.equal(element.textContent, "alice");
  await act(() => root.unmount());
  assert.equal(fixture.sessionListeners.size, 0);
  publishSession({ data: null, isPending: true });
});

test("web mutations keep stable runners, pending state and typed callback values across renders", async (t) => {
  browser(true);
  const app = createAppData(createDataStore());
  const client = fixture.clients.at(-1);
  const element = container(t);
  const root = createRoot(element);
  t.after(async () => {
    await act(() => root.unmount());
    app.dispose();
  });
  const calls = [];
  let mutation;
  let optimisticUpdate = () => {};
  let runMutation;
  function Editor() {
    runMutation = useConvexMutation(makeFunctionReference("fixture:write"), {
      optimisticUpdate,
    });
    mutation = useMutation({
      mutationFn: runMutation,
      onSuccess(value, args) {
        calls.push([value, args]);
      },
      onError(error) {
        calls.push(error.message);
      },
    });
    return createElement(
      "p",
      null,
      mutation.isPending ? "saving" : (mutation.error?.message ?? "idle"),
    );
  }
  await act(() => root.render(createElement(Root, { app, token: null }, createElement(Editor))));
  const runner = mutation.mutateAsync;
  const fireAndForget = mutation.mutate;
  let result;
  await act(() => {
    result = runner({ text: "hello" });
  });
  assert.equal(element.textContent, "saving");
  assert.equal(client.mutations[0].options.optimisticUpdate, optimisticUpdate);
  assert.equal(mutation.mutateAsync, runner);
  assert.equal(mutation.mutate, fireAndForget);
  await act(async () => {
    client.mutations[0].resolve("saved");
    assert.equal(await result, "saved");
  });
  assert.equal(element.textContent, "idle");
  assert.deepEqual(calls, [["saved", { text: "hello" }]]);
  optimisticUpdate = () => {};
  await act(() => root.render(createElement(Root, { app, token: null }, createElement(Editor))));
  await act(() => {
    mutation.mutate({ text: "bad" });
  });
  assert.equal(client.mutations[1].options.optimisticUpdate, optimisticUpdate);
  await act(() => client.mutations[1].reject(new Error("denied")));
  assert.equal(element.textContent, "denied");
  assert.equal(calls.at(-1), "denied");
  const perCallUpdate = () => {};
  const perCall = runMutation({ text: "new" }, { optimisticUpdate: perCallUpdate });
  assert.equal(client.mutations[2].options.optimisticUpdate, perCallUpdate);
  client.mutations[2].resolve("created");
  await perCall;
});

test("transient session failures and refetches preserve identity until a successful logout result", async (t) => {
  browser(true);
  publishSession({
    data: null,
    isPending: true,
    isRefetching: false,
    error: null,
  });
  const data = createDataStore();
  const app = createAppData(data);
  const client = fixture.clients.at(-1);
  t.after(() => {
    app.dispose();
    data.dispose();
    publishSession({
      data: null,
      isPending: true,
      isRefetching: false,
      error: null,
    });
  });
  const token = jwt("alice");
  const reloads = fixture.reloads;
  assert.equal(app.authToken, undefined);
  app.configureAuth(token);
  assert.equal(app.authToken, token);
  const registry = app.queryRegistry();
  // A failure before the first settled session must not establish an anonymous identity.
  publishSession({ data: null, isPending: false, error: new Error("offline") });
  assert.equal(fixture.reloads, reloads);
  assert.equal(await client.fetchToken(), token);
  const session = { user: { id: "alice" }, session: { id: "session-one" } };
  publishSession({ data: session, error: null });
  const pending = app.queryClient.prefetchQuery(query);
  client.updates.at(-1).value("private live data");
  await pending;
  const element = container(t);
  const root = createRoot(element, { dataStore: data });
  t.after(() => act(() => root.unmount()));
  await act(() =>
    root.render(
      createElement(
        AppDataContext,
        { value: app },
        createElement(
          ErrorBoundary,
          { fallback: createElement("p", null, "signed out") },
          createElement(Reader),
        ),
      ),
    ),
  );
  const live = client.updates.at(-1);
  for (const state of [
    {
      data: null,
      error: new Error("network unavailable"),
      isRefetching: false,
    },
    { data: null, error: null, isRefetching: true },
    { data: session, error: null, isRefetching: false },
  ]) {
    await act(() => publishSession(state));
    assert.equal(fixture.reloads, reloads);
    assert.equal(app.queryRegistry(), registry);
    assert.equal(live.active, true);
    assert.equal(element.textContent, "private live data");
    assert.equal(await client.fetchToken(), token);
    assert.equal(app.authToken, token);
  }
  await act(() =>
    publishSession({
      data: null,
      error: null,
      isPending: false,
      isRefetching: false,
    }),
  );
  assert.equal(fixture.reloads, reloads + 1);
  assert.equal(app.authToken, undefined);
  assert.equal(element.textContent, "signed out");
  assert.equal(live.active, false);
});

test("a first settled response for another session of the same user retires routing auth", () => {
  browser(true);
  publishSession({ data: null, isPending: true, error: null, isRefetching: false });
  const data = createDataStore();
  const app = createAppData(data);
  const reloads = fixture.reloads;
  try {
    app.configureAuth(jwt("alice", "old-session"));
    publishSession({
      data: { user: { id: "alice" }, session: { id: "new-session" } },
      isPending: false,
    });
    assert.equal(fixture.reloads, reloads + 1);
    assert.equal(app.authToken, undefined);
  } finally {
    app.dispose();
    data.dispose();
    publishSession({ data: null, isPending: true });
  }
});

test("typed invalidation refreshes every argument variant of only the requested query", async () => {
  browser(false);
  const data = createDataStore();
  const app = createAppData(data);
  app.configureAuth(null);
  const first = makeFunctionReference("items:list");
  const other = makeFunctionReference("users:list");
  try {
    await app.queryClient.fetchQuery(convexQuery(first, { page: 1 }));
    await app.queryClient.fetchQuery(convexQuery(first, { page: 2 }));
    await app.queryClient.fetchQuery(convexQuery(other, {}));
    fixture.httpQueries.length = 0;
    await app.queryClient.invalidate(first);
    assert.deepEqual(
      fixture.httpQueries.map((q) => q.name),
      ["items:list", "items:list"],
    );
    assert.deepEqual(
      fixture.httpQueries.map((q) => q.args.page),
      [1, 2],
    );
    fixture.httpQueries.length = 0;
    await app.queryClient.invalidate();
    assert.equal(fixture.httpQueries.length, 3);
  } finally {
    app.dispose();
    data.dispose();
  }
});
