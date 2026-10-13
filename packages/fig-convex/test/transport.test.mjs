import assert from "node:assert/strict";
import { test } from "node:test";

import { createDataStore } from "@bgub/fig";
import { makeFunctionReference } from "convex/server";

import { createConvexBrowserQueries } from "../dist/client.js";
import { createConvexServerQueries } from "../dist/server.js";

const episode = makeFunctionReference("episode:get");

function transport() {
  const callbacks = [];
  return {
    callbacks,
    onUpdate(query, args, value, error) {
      const entry = { query, args, value, error, active: true };
      callbacks.push(entry);
      return () => {
        entry.active = false;
      };
    },
  };
}

test("equivalent descriptors share a handle and initial subscription", async (t) => {
  const data = createDataStore();
  const client = transport();
  const queries = createConvexBrowserQueries({
    data,
    client,
    scope: "session-one",
  });
  t.after(() => {
    queries.dispose();
    data.dispose();
  });
  const first = queries.query(episode, { id: "one", optional: undefined });
  const second = queries.query(episode, { id: "one" });
  assert.equal(first, second);
  const a = first.prefetchQuery();
  const b = second.prefetchQuery();
  assert.equal(client.callbacks.length, 1);
  client.callbacks[0].value("loaded");
  await Promise.all([a, b]);
  assert.equal(client.callbacks[0].active, false);
  assert.equal(await data.ensureData(first.resource), "loaded");
});

test("disposing an in-flight query stops its transport and rejects late data", async (t) => {
  const data = createDataStore();
  const client = transport();
  const queries = createConvexBrowserQueries({
    data,
    client,
    scope: "old-session",
  });
  t.after(() => data.dispose());
  const query = queries.query(episode, { id: "one" });
  const pending = query.prefetchQuery();
  queries.dispose();
  await pending;
  assert.equal(client.callbacks[0].active, false);
  client.callbacks[0].value("old private result");
  assert.deepEqual(data.snapshot(), []);
  assert.throws(() => queries.query(episode, {}), /disposed/);
});

test("prefetch retains errors for readers and retry can recover", async (t) => {
  const data = createDataStore();
  const client = transport();
  const queries = createConvexBrowserQueries({ data, client, scope: "one" });
  t.after(() => {
    queries.dispose();
    data.dispose();
  });
  const query = queries.query(episode, {});
  const first = query.prefetchQuery();
  client.callbacks[0].error(new Error("Unavailable"));
  await first;
  await assert.rejects(data.ensureData(query.resource), /Unavailable/);
  query.retry();
  const retry = query.prefetchQuery();
  client.callbacks[1].value("recovered");
  await retry;
  assert.equal(await data.ensureData(query.resource), "recovered");
});

test("server reads use consistent queries and isolate session identities", async (t) => {
  const data = createDataStore();
  t.after(() => data.dispose());
  const calls = [];
  const create = (scope) =>
    createConvexServerQueries({
      data,
      scope,
      client: {
        consistentQuery: async (query, args) => {
          calls.push({ query, args });
          return scope;
        },
      },
    });
  const alice = create("alice");
  const bob = create("bob");
  t.after(() => {
    alice.dispose();
    bob.dispose();
  });
  const first = alice.query(episode, {});
  const second = bob.query(episode, {});
  await Promise.all([first.prefetchQuery(), second.prefetchQuery()]);
  assert.equal(await data.ensureData(first.resource), "alice");
  assert.equal(await data.ensureData(second.resource), "bob");
  assert.equal(calls.length, 2);
});

test("invalidation can target one function without evicting unrelated data", async (t) => {
  const data = createDataStore();
  let loads = 0;
  const registry = createConvexServerQueries({
    data,
    scope: "public",
    client: {
      async consistentQuery() {
        return ++loads;
      },
    },
  });
  t.after(() => {
    registry.dispose();
    data.dispose();
  });
  const first = registry.query(episode, { id: "one" });
  const second = registry.query(makeFunctionReference("feed:list"), {});
  await first.prefetchQuery();
  await second.prefetchQuery();
  await registry.invalidate("episode:get");
  assert.equal(await data.ensureData(second.resource), 2);
  assert.equal(await data.ensureData(first.resource), 3);
});

test("query retry policies retain the final error and stop at their limit", async (t) => {
  const data = createDataStore();
  let attempts = 0;
  const registry = createConvexServerQueries({
    data,
    scope: "retry",
    client: {
      async consistentQuery() {
        attempts++;
        throw new Error("offline");
      },
    },
  });
  t.after(() => {
    registry.dispose();
    data.dispose();
  });
  const query = registry.query(episode, {}, (count) => count < 2);
  await query.prefetchQuery();
  assert.equal(attempts, 3);
  await assert.rejects(data.ensureData(query.resource), /offline/);
});
