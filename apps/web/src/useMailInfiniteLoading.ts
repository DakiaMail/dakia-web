import { useLayoutEffect, useRef, type RefObject } from "react";

// A native intersection observes the real footer after TanStack measures rows.
// Re-arm after a completed page even if a short viewport is still unfilled.
export function useMailInfiniteLoading(root: RefObject<HTMLDivElement | null>,
  scope: string, enabled: boolean, load: () => void) {
  const footer = useRef<HTMLDivElement>(null);
  const latest = useRef(load);
  useLayoutEffect(() => { latest.current = load; });
  useLayoutEffect(() => {
    const element = root.current, tail = footer.current;
    if (!enabled || !element || !tail) return;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!active || !element.clientHeight || !entries.at(-1)?.isIntersecting) return;
      active = false;
      observer.disconnect();
      latest.current();
    }, { root: element, rootMargin: "0px 0px 240px" });
    observer.observe(tail);
    return () => { active = false; observer.disconnect(); };
  }, [root, scope, enabled]);
  return footer;
}
