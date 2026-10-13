import { useBeforePaint, useCallback, useStableEvent, useState } from "@bgub/fig";
import type { ChartHost, ChartHostOptions } from "@tanstack/charts";
import { mountChart } from "@tanstack/charts/dom";
import type { ChartValue } from "@tanstack/charts/types";

/** Fig owns the container; TanStack owns its responsive SVG and interactions. */
export function Chart<T, X extends ChartValue = ChartValue, Y extends ChartValue = ChartValue>(
  options: ChartHostOptions<T, X, Y>,
) {
  const [state] = useState(() => ({ host: null as ChartHost<T, X, Y> | null }));
  const getOptions = useStableEvent(() => options);
  const bindChart = useCallback(
    (node: HTMLDivElement, signal: AbortSignal) => {
      const host = mountChart(node, getOptions());
      state.host = host;
      signal.addEventListener(
        "abort",
        () => {
          host.destroy();
          state.host = null;
        },
        { once: true },
      );
      return undefined;
    },
    [state, getOptions],
  );
  useBeforePaint(() => {
    state.host?.update(options);
  });
  return <div bind={bindChart} style={{ minHeight: `${options.height ?? 280}px` }} />;
}
