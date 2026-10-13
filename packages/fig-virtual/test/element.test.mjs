import assert from "node:assert/strict";
import { after, test } from "node:test";

import { createElement } from "@bgub/fig";
import { createRoot } from "@bgub/fig-dom";
import { act } from "@bgub/fig-dom/test-utils";
import { Window } from "happy-dom";

import { useVirtualizer } from "../dist/element.js";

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
]) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value: name === "window" ? window : window[name],
  });
}
after(() => window.happyDOM.close());

test("updates the visible range and count, keeps the instance, and releases observers", async () => {
  const host = document.createElement("div");
  const container = document.createElement("div");
  document.body.append(host, container);
  let setOffset;
  let activeObservers = 0;
  let instance;
  const options = {
    getScrollElement: () => host,
    estimateSize: () => 20,
    overscan: 0,
    observeElementRect(_instance, notify) {
      activeObservers++;
      notify({ width: 200, height: 40 });
      return () => {
        activeObservers--;
      };
    },
    observeElementOffset(_instance, notify) {
      activeObservers++;
      setOffset = notify;
      notify(0, false);
      return () => {
        activeObservers--;
      };
    },
    scrollToFn: () => {},
  };
  function List({ count }) {
    instance = useVirtualizer({ ...options, count });
    return createElement(
      "p",
      null,
      `${instance.getTotalSize()}:${instance
        .getVirtualItems()
        .map((item) => item.index)
        .join(",")}`,
    );
  }
  const root = createRoot(container);
  try {
    await act(() => root.render(createElement(List, { count: 100 })));
    const first = instance;
    assert.equal(container.textContent, "2000:0,1");
    assert.equal(activeObservers, 2);
    await act(() => setOffset(100, true));
    assert.equal(container.textContent, "2000:5,6");
    await act(() => root.render(createElement(List, { count: 200 })));
    assert.equal(instance, first);
    assert.equal(container.textContent, "4000:5,6");
    await act(() => root.render(null));
    assert.equal(activeObservers, 0);
  } finally {
    await act(() => root.unmount());
    host.remove();
    container.remove();
  }
});
