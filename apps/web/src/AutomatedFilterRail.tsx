import { ChevronLeft, ChevronRight } from "@dakia/ui/icons";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export function AutomatedFilterRail({ children }: { children: ReactNode }) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; left: number } | null>(null);
  const dragged = useRef(false);
  const [edges, setEdges] = useState({ previous: false, next: false });

  useLayoutEffect(() => {
    const el = rail.current!;
    function measure() {
      const previous = el.scrollLeft > 1;
      const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges(old => old.previous === previous && old.next === next ? old : { previous, next });
    }
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.shiftKey || event.deltaX || !event.deltaY) return;
      const max = el.scrollWidth - el.clientWidth;
      if (event.deltaY > 0 ? el.scrollLeft >= max - 1 : el.scrollLeft <= 1) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += event.deltaY * unit;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", wheel, { passive: false });
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  function page(direction: number) {
    const el = rail.current!;
    el.scrollLeft += direction * Math.max(60, el.clientWidth - 80);
  }
  const overflow = edges.previous || edges.next;
  return <div className="automated-filter-bar">
    {overflow && <button className="filter-scroll" aria-label="Scroll filters left" disabled={!edges.previous} onClick={() => page(-1)}><ChevronLeft size={16} /></button>}
    <div ref={rail} className="email-type-filters" role="group" aria-label="Filter automated email"
      onPointerDown={event => {
        dragged.current = false;
        if (event.pointerType === "mouse" && event.button === 0)
          drag.current = { start: event.clientX, left: event.currentTarget.scrollLeft };
      }}
      onPointerMove={event => {
        if (!drag.current || event.buttons !== 1) return;
        const distance = event.clientX - drag.current.start;
        if (!dragged.current && Math.abs(distance) < 5) return;
        dragged.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.scrollLeft = drag.current.left - distance;
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onClickCapture={event => {
        if (event.detail && dragged.current) { event.stopPropagation(); dragged.current = false; }
      }}>
      {children}
    </div>
    {overflow && <button className="filter-scroll" aria-label="Scroll filters right" disabled={!edges.next} onClick={() => page(1)}><ChevronRight size={16} /></button>}
  </div>;
}
