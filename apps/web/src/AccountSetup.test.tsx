import { renderWithUI } from "./testing/renderWithUI";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AccountSetup } from "./AccountSetup";
import { request, api } from "./api";
vi.mock("./api", () => ({ request: vi.fn(), api: { discover: vi.fn(), connect: vi.fn(), probe: vi.fn() } }));
vi.mock("./ui", async (importOriginal) => ({
  ...await importOriginal<typeof import("./ui")>(),
  Modal: ({ children }: any) => <div>{children}</div>,
}));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
function setup(enabled: boolean | "failed" = true) {
  if (enabled === "failed") vi.mocked(request).mockRejectedValue(new Error("offline"));
  else vi.mocked(request).mockResolvedValue({ enabled });
  renderWithUI(<QueryClientProvider client={new QueryClient()}><AccountSetup onClose={() => {}} /></QueryClientProvider>);
}
it.each(["person@gmail.com", "Person@GOOGLEMAIL.COM"])("defaults %s to OAuth without discovery", async (email) => {
  setup();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  await waitFor(() => expect(screen.queryByLabelText("Password")).toBeNull());
  expect(api.discover).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /^Connect Gmail$/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use app password instead" }));
  expect(screen.getByLabelText("App password")).toBeTruthy();
});
it("uses discovered Workspace Gmail without guessing other domains", async () => {
  setup();
  vi.mocked(api.discover).mockResolvedValue({ provider: "gmail", imap_host: "imap.gmail.com", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.gmail.com", smtp_port: 587, smtp_tls: "starttls", username: "user@company.test", source: "dns" });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@company.test" } });
  expect(screen.getByLabelText("Password")).toBeTruthy();
  await waitFor(() => expect(screen.queryByLabelText("Password")).toBeNull());
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "other@example.test" } });
  expect(screen.getByLabelText("Password")).toBeTruthy();
});
it.each(["disabled", "failed"])("does not silently fall back to a password when Gmail status is %s", async (status) => {
  setup(status === "failed" ? "failed" : false);
  fireEvent.click(screen.getByRole("button", { name: /^Connect Gmail$/ }));
  await screen.findByRole("alert");
  expect(screen.queryByLabelText("App password")).toBeNull();
  expect((screen.getByRole("button", { name: /^Connect Gmail$/ }) as HTMLButtonElement).disabled).toBe(true);
});
it("restores OAuth default when the address changes", async () => {
  setup();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "first@gmail.com" } });
  await screen.findByRole("button", { name: "Use app password instead" });
  fireEvent.click(screen.getByRole("button", { name: "Use app password instead" }));
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "second@gmail.com" } });
  expect(screen.queryByLabelText("App password")).toBeNull();
});
it("retries a failed status check without exposing a password", async () => {
  setup("failed");
  fireEvent.click(screen.getByRole("button", { name: /^Connect Gmail$/ }));
  await screen.findByRole("alert");
  vi.mocked(request).mockResolvedValue({ enabled: true });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect((screen.getByRole("button", { name: /^Connect Gmail$/ }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByLabelText("App password")).toBeNull();
});
it.each(["user@gmail.com.evil.test", "user@notgmail.com", "user@example.test"])("does not guess Gmail for %s", email => {
  setup();
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  expect(screen.getByLabelText("Password")).toBeTruthy();
});
it("offers Gmail prominently before choosing a provider", async () => {
  setup();
  const button = await screen.findByRole("button", { name: /^Connect Gmail$/ });
  expect(button.querySelector('img[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByLabelText("Password")).toBeNull());
  expect(screen.getByRole("button", { name: "Use app password instead" })).toBeTruthy();
});

it("uses STARTTLS submission for Gmail app passwords", async () => {
  setup();
  vi.mocked(api.connect).mockResolvedValue({ id: "fixture-account" } as Awaited<ReturnType<typeof api.connect>>);
  fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Fixture" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@gmail.com" } });
  fireEvent.click(await screen.findByRole("button", { name: "Use app password instead" }));
  fireEvent.change(screen.getByLabelText("App password"), { target: { value: "fixture-only" } });
  fireEvent.submit(screen.getByLabelText("App password").closest("form")!);
  await waitFor(() => expect(api.connect).toHaveBeenCalledWith(expect.objectContaining({
    smtp_host: "smtp.gmail.com", smtp_port: 587, smtp_tls: "starttls",
  })));
});

it("distinguishes a failed Microsoft check from confirmed unavailability after retry", async () => {
  setup("failed");
  fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "microsoft" } });
  await screen.findByText("Couldn’t check Microsoft sign-in.");
  vi.mocked(request).mockResolvedValue({ enabled: false });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Microsoft accounts aren’t supported on this instance yet.");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("starts Microsoft authorization when Automatic discovers an Outlook account", async () => {
  vi.mocked(api.discover).mockResolvedValue({ provider: "microsoft", source: "provider" });
  setup();
  expect(screen.getByLabelText("Provider")).toHaveProperty("value", "imap");
  fireEvent.change(screen.getByLabelText("Account name"), { target: { value: "Mailbox" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@outlook.com" } });
  const continueButton = await screen.findByRole("button", { name: "Continue with Microsoft" });
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(screen.queryByRole("button", { name: "Enter server settings" })).toBeNull();
  vi.mocked(request).mockRejectedValueOnce(new Error("Fixture stops before redirect"));
  fireEvent.click(continueButton);
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("/accounts/microsoft", {
    method: "POST",
    body: JSON.stringify({ email: "person@outlook.com", display_name: "Mailbox", account_id: null }),
  }));
  expect(api.connect).not.toHaveBeenCalled();
});

it("shows unavailable Microsoft sign-in and lets users override custom-domain detection", async () => {
  vi.mocked(api.discover).mockResolvedValue({ provider: "microsoft", source: "mx" });
  setup(false);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.org" } });
  await screen.findByText("Microsoft accounts aren’t supported on this instance yet.");
  expect(screen.getByRole("link", { name: "Microsoft setup guide" }).getAttribute("href"))
    .toBe("https://github.com/DakiaMail/dakia-web/blob/main/docs/microsoft-oauth.md#operator-setup");
  expect(screen.getByRole("button", { name: "Connect account" })).toHaveProperty("disabled", true);
  expect(screen.queryByLabelText("Password")).toBeNull();

  fireEvent.change(screen.getByRole("combobox", { name: "Provider" }), { target: { value: "imap" } });
  expect(screen.getByLabelText("Password")).toBeTruthy();
  expect(screen.getByRole("group", { name: "IMAP" })).toBeTruthy();
});
