import { useEffect, type RefObject } from "react";

// Android nested scrollers may stop abruptly. Keep momentum and gesture
// arbitration in the browser. Only move the painted content at a confirmed end.
export function useEndPull(
  ref: RefObject<HTMLDivElement | null>,
  ready: boolean,
  scope: string,
) {
  useEffect(() => {
    const list = ref.current;
    if (!ready || !list || !/Android/i.test(navigator.userAgent)) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let start: Touch | undefined;
    let surface: HTMLElement | undefined;
    function release() {
      start = undefined;
      if (!surface) return;
      surface.style.transition = motion.matches
        ? ""
        : "translate 190ms cubic-bezier(.2,.85,.3,1)";
      surface.style.translate = "";
      surface = undefined;
    }
    const atEnd = () =>
      navigator.onLine &&
      !motion.matches &&
      list.scrollHeight > list.clientHeight + 1 &&
      list.scrollHeight - list.clientHeight - list.scrollTop <= 1 &&
      list.querySelector(".tail-end");
    function begin(e: TouchEvent) {
      release();
      const t = e.touches[0];
      if (
        e.touches.length === 1 &&
        t.clientX > 28 &&
        t.clientX < innerWidth - 28 &&
        atEnd()
      )
        start = t;
    }
    function move(e: TouchEvent) {
      if (!start) return;
      if (e.touches.length !== 1 || !atEnd()) return release();
      const dy = start.clientY - e.touches[0].clientY;
      if (dy < 0 || Math.abs(start.clientX - e.touches[0].clientX) > dy)
        return release();
      if (dy < 4) return;
      surface = list!.firstElementChild as HTMLElement;
      surface.style.transition = "none";
      surface.style.translate = `0 ${-14 * (1 - Math.exp(-dy / 100))}px`;
    }
    list.addEventListener("touchstart", begin, { passive: true });
    list.addEventListener("touchmove", move, { passive: true });
    list.addEventListener("touchend", release);
    list.addEventListener("touchcancel", release);
    window.addEventListener("blur", release);
    return () => {
      release();
      list.removeEventListener("touchstart", begin);
      list.removeEventListener("touchmove", move);
      list.removeEventListener("touchend", release);
      list.removeEventListener("touchcancel", release);
      window.removeEventListener("blur", release);
    };
  }, [ref, ready, scope]);
}
