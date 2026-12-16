import { Toast } from "@dakia/ui";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithUI } from "./testing/renderWithUI";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

it("keeps live regions mounted across status, error and empty states", () => {
  const view = renderWithUI(<Toast />);
  const polite = view.container.querySelector('[aria-live="polite"]');
  const assertive = view.container.querySelector('[aria-live="assertive"]');

  view.rerender(<Toast tone="success" announcementKey="one">Sent</Toast>);
  expect(screen.getByRole("status")).toBe(polite);
  const first = screen.getByText("Sent");
  view.rerender(<Toast tone="success" announcementKey="two">Sent</Toast>);
  expect(screen.getByText("Sent")).not.toBe(first);

  view.rerender(<Toast tone="error">Delivery unconfirmed.</Toast>);
  expect(screen.getByRole("alert")).toBe(assertive);
  expect(polite?.textContent).toBe("");
  view.rerender(<Toast />);
  expect(assertive?.isConnected).toBe(true);
  expect(assertive?.textContent).toBe("");
});

it("gives a replacement confirmation its own timeout and keeps errors visible", () => {
  vi.useFakeTimers();
  const view = renderWithUI(<Toast autoClose announcementKey="one">Sent</Toast>);
  advance(6000);
  view.rerender(<Toast autoClose announcementKey="two">Sent</Toast>);
  advance(1000);
  expect(screen.getByRole("status").textContent).toBe("Sent");
  advance(6000);
  expect(screen.queryByRole("status")).toBeNull();

  view.rerender(<Toast tone="error">Sent, but the copy could not be saved in Sent.</Toast>);
  advance(14000);
  expect(screen.getByRole("alert").textContent).toContain("could not be saved");
});

it("allows readers to hold a confirmation with hover or keyboard focus", () => {
  vi.useFakeTimers();
  const view = renderWithUI(<Toast autoClose dismiss={{ label: "Dismiss send status", onClick: vi.fn() }}>Sent</Toast>);
  const toast = view.container.querySelector(".dakia-toast")!;
  const dismiss = screen.getByRole("button", { name: "Dismiss send status" });
  fireEvent.mouseEnter(toast);
  advance(7000);
  act(() => dismiss.focus());
  fireEvent.mouseLeave(toast);
  advance(7000);
  expect(document.activeElement).toBe(dismiss);
  expect(screen.getByRole("status").textContent).toBe("Sent");

  act(() => dismiss.blur());
  advance(7000);
  expect(screen.queryByRole("status")).toBeNull();
});

it("returns focus when a notice action disappears", () => {
  const onFocusLost = vi.fn();
  const view = renderWithUI(<Toast actions={<button>Cancel send</button>} onFocusLost={onFocusLost}>Sending…</Toast>);
  act(() => screen.getByRole("button", { name: "Cancel send" }).focus());
  view.rerender(<Toast tone="success" onFocusLost={onFocusLost}>Sent</Toast>);
  expect(onFocusLost).toHaveBeenCalledOnce();
});
