import assert from "node:assert/strict";
import { after, test } from "node:test";

import { createDataStore, createElement, ErrorBoundary } from "@bgub/fig";
import { createRoot, hydrateRoot } from "@bgub/fig-dom";
import { act } from "@bgub/fig-dom/test-utils";
import { Window } from "happy-dom";

import { createLiveQuery, useSuspenseQuery } from "../dist/live-query.js";

const window = new Window();
for (const name of [
  "window",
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
    value: name === "window" ? window : window[name],
  });
}
after(() => window.happyDOM.close());

function source() {
  let loads = 0;
  let active = 0;
  const callbacks = [];
  return {
    load: async () => {
      loads++;
      return "initial";
    },
    subscribe(value, error) {
      active++;
      callbacks.push({ value, error });
      return () => {
        active--;
      };
    },
    get loads() {
      return loads;
    },
    get active() {
      return active;
    },
    get latest() {
      return callbacks.at(-1);
    },
  };
}

function Reader({ query }) {
  return createElement("p", null, useSuspenseQuery(query).data);
}

function setup(t, initialData) {
  const data = createDataStore({ initialData });
  const transport = source();
  const query = createLiveQuery(data, ["convex", "episode:get"], transport);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container, { dataStore: data });
  t.after(async () => {
    await act(() => root.unmount());
    query.dispose();
    container.remove();
  });
  return { data, transport, query, container, root };
}

test("two readers share a live subscription that survives multiple publications", async (t) => {
  const { transport, query, root, container } = setup(t);
  await query.prefetchQuery();
  await act(() =>
    root.render(
      createElement(
        "main",
        null,
        createElement(Reader, { query }),
        createElement(Reader, { query }),
      ),
    ),
  );
  assert.equal(transport.loads, 1);
  assert.equal(transport.active, 1);
  assert.equal(container.textContent, "initialinitial");
  await act(() => transport.latest.value("second"));
  await act(() => transport.latest.value("third"));
  assert.equal(container.textContent, "thirdthird");
  assert.equal(transport.active, 1);
  await act(() => root.render(createElement(Reader, { query })));
  assert.equal(transport.active, 1);
  const late = transport.latest;
  await act(() => root.render(null));
  assert.equal(transport.active, 0);
  await act(() => late.value("late callback"));
  assert.equal(container.textContent, "");
});

test("a hydrated value starts its live subscription without repeating the initial load", async () => {
  const data = createDataStore({
    initialData: [{ key: ["convex", "episode:get"], value: "server" }],
  });
  const transport = source();
  const query = createLiveQuery(data, ["convex", "episode:get"], transport);
  const container = document.createElement("div");
  container.innerHTML = "<p>server</p>";
  document.body.append(container);
  const serverElement = container.firstChild;
  let root;
  try {
    await act(() => {
      root = hydrateRoot(container, createElement(Reader, { query }), {
        dataStore: data,
      });
    });
    assert.equal(container.firstChild, serverElement);
    assert.equal(transport.loads, 0);
    assert.equal(transport.active, 1);
    await act(() => transport.latest.value("live"));
    assert.equal(container.textContent, "live");
  } finally {
    await act(() => root?.unmount());
    query.dispose();
    container.remove();
  }
});

test("live errors reach the nearest error boundary and release the subscription", async (t) => {
  const { transport, query, root, container } = setup(t);
  await query.prefetchQuery();
  await act(() =>
    root.render(
      createElement(
        ErrorBoundary,
        { fallback: (error) => createElement("p", null, error.message) },
        createElement(Reader, { query }),
      ),
    ),
  );
  await act(() => transport.latest.error(new Error("Session expired")));
  assert.equal(container.textContent, "Session expired");
  assert.equal(transport.active, 0);
});

test("retiring a query rejects late callbacks from the previous session", async (t) => {
  const { data, transport, query, root, container } = setup(t);
  await query.prefetchQuery();
  await act(() =>
    root.render(
      createElement(
        ErrorBoundary,
        { fallback: createElement("p", null, "Signed out") },
        createElement(Reader, { query }),
      ),
    ),
  );
  const old = transport.latest;
  await act(() => query.dispose());
  assert.equal(container.textContent, "Signed out");
  assert.equal(transport.active, 0);
  await act(() => old.value("old private result"));
  assert.equal(data.snapshot()[0].value, "initial");
  // This is callback retirement, not a cache purge; logout still needs one.
});

test("a mutation seed renders without a load and is replaced by live confirmation", async (t) => {
  const { transport, query, root, container } = setup(t);
  query.seed("prepared session");
  await query.prefetchQuery();
  assert.equal(transport.loads, 0);
  await act(() => root.render(createElement(Reader, { query })));
  assert.equal(container.textContent, "prepared session");
  assert.equal(transport.active, 1);
  await act(() => transport.latest.value("confirmed session"));
  assert.equal(container.textContent, "confirmed session");
  await act(() => root.render(null));
  query.dispose();
  assert.throws(() => query.seed("retired session"));
});
