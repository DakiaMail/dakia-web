import { DakiaProvider } from "@dakia/ui";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";

export function renderWithUI(element: ReactElement) {
  if (!window.matchMedia) {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  }
  return render(element, { wrapper: DakiaProvider });
}
