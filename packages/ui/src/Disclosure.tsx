import type { ReactNode } from "react";

export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  return <details className="dakia-disclosure"><summary>{label}</summary>{children}</details>;
}
