import { useBeforePaint, useState } from "@bgub/fig";
import { flushSync } from "@bgub/fig-dom";
import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/virtual-core";

/** Element scrolling for Fig; measurement and range calculation belong to Virtual Core. */
export function useVirtualizer<ScrollElement extends Element, ItemElement extends Element>(
  options: PartialKeys<
    VirtualizerOptions<ScrollElement, ItemElement>,
    "observeElementRect" | "observeElementOffset" | "scrollToFn"
  >,
) {
  const [, update] = useState(0);
  const resolved: VirtualizerOptions<ScrollElement, ItemElement> = {
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    ...options,
    onChange(instance, sync) {
      const rerender = () => update((value) => value + 1);
      if (sync) flushSync(rerender);
      else rerender();
      options.onChange?.(instance, sync);
    },
  };
  const [instance] = useState(() => new Virtualizer(resolved));
  instance.setOptions(resolved);
  useBeforePaint(
    (signal) => {
      signal.addEventListener("abort", instance._didMount(), { once: true });
    },
    [instance],
  );
  useBeforePaint(() => {
    instance._willUpdate();
  });
  return instance;
}
