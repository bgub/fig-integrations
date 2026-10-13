import { createElement } from "@bgub/fig";
import { createRoot } from "@bgub/fig-dom";
import { act } from "@bgub/fig-dom/test-utils";
import { renderToHtml } from "@bgub/fig-server";
import { defineChart } from "@tanstack/charts";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { expect, it } from "vitest";

import { Chart } from "../dist/chart.js";

const definition = defineChart({
  marks: [],
  scales: {
    x: { scale: scaleLinear().domain([0, 1]) },
    y: { scale: scaleLinear().domain([0, 1]) },
  },
});

it("reserves chart height during server rendering", async () => {
  const html = await renderToHtml(
    createElement(Chart, { definition, ariaLabel: "Fixture chart", height: 320 }),
  );
  expect(html).toContain("min-height:320px");
  expect(html).not.toContain("<svg");
});

it("updates the mounted chart and removes its SVG on unmount", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(
        createElement(Chart, { definition, ariaLabel: "Fixture chart", height: 280, width: 400 }),
      ),
    );
    const host = container.firstElementChild;
    if (!(host instanceof HTMLDivElement)) throw new Error("Missing chart container");
    expect(host?.querySelector("svg")).not.toBeNull();
    await act(() =>
      root.render(
        createElement(Chart, { definition, ariaLabel: "Fixture chart", height: 360, width: 600 }),
      ),
    );
    expect(container.firstElementChild).toBe(host);
    expect(host.style.minHeight).toBe("360px");
    expect(host?.querySelectorAll("svg")).toHaveLength(1);
    await act(() => root.unmount());
    expect(host?.querySelector("svg")).toBeNull();
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
});
