// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderWithUI as render } from "./testing/renderWithUI";
import { Translation } from "./Translation";
import { messages, content } from "../browser/fixtures";
import { ApiFailure, api } from "./api";
import { extraApi } from "./extra-api";
import type { ModelJob } from "@dakia/api-types";
import { deviceTranslator, DeviceTranslationError } from "./deviceTranslation";
import registry from "../../../workers/translation/models.json";

const policyFixture = vi.hoisted(() => ({ mode: "host" as "host" | "device" | "automatic" }));
vi.mock("./translationPolicy", () => ({ useTranslationPolicy: () => ({ data: { mode: policyFixture.mode, can_manage: false }, isError: false, refetch: vi.fn() }) }));
beforeEach(() => { policyFixture.mode = "host"; });

// jsdom does not implement the reader's standard browser resize API.
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("does not offer Estonian translation for unknown or English regional content", () => {
  const request = vi.spyOn(extraApi, "translate");
  const client = new QueryClient();
  const ui = (detectedLanguage: string | null) => <QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage={detectedLanguage} /></QueryClientProvider>;
  const view = render(ui(null));
  expect(screen.queryByRole("button", { name: "Translate to English" })).toBeNull();
  view.rerender(ui("en-US"));
  expect(screen.queryByRole("button", { name: "Translate to English" })).toBeNull();
  expect(request).not.toHaveBeenCalled();
  client.clear();
});

it("offers only registered sources, normalized without an Estonian fallback", () => {
  const request = vi.spyOn(extraApi, "translate");
  const client = new QueryClient();
  const ui = (detectedLanguage: string | null) => <QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage={detectedLanguage} /></QueryClientProvider>;
  const view = render(ui(null));
  for (const value of [null, "en", "en-US", "en_GB", "xx", "rus", "sr-Latn", "zh-Hant", ""]) {
    view.rerender(ui(value));
    expect(screen.queryByLabelText("Translate from")).toBeNull();
  }
  for (const model of registry.models) {
    view.rerender(ui(`${model.source}-XX`));
    expect((screen.getByLabelText("Translate from") as HTMLSelectElement).value).toBe(model.source);
  }
  expect(request).not.toHaveBeenCalled();
  client.clear();
});

const job: ModelJob = { id: "j1", account_id: "work", message_id: "m0", content_revision: 1, model_revision: "fixture", kind: "translate", status: "succeeded", deadline: "2026-11-03T00:00:00Z" };
it("translates only on click, shows original, resets source selection and ignores discarded completion", async () => {
  let finish!: (job: ModelJob) => void;
  const translate = vi.spyOn(extraApi, "translate").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(job);
  vi.spyOn(extraApi, "job").mockResolvedValue(job);
  vi.spyOn(extraApi, "translation").mockResolvedValue({ ...content, text: "Translated synthetic message", html: "<p>Translated synthetic message</p>" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (language: string | null, account = "work", html = content.html) => <QueryClientProvider client={client}><Translation message={{ ...messages[0], account_id: account }} html={html} text={content.text} dark={false} detectedLanguage={language} /></QueryClientProvider>;
  const view = render(ui("et"));
  expect(translate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  expect(translate).toHaveBeenCalledWith(messages[0], "et");
  view.rerender(ui("ar", "personal"));
  expect((screen.getByLabelText("Translate from") as HTMLSelectElement).value).toBe("ar");
  await act(async () => { finish(job); });
  expect(screen.queryByRole("button", { name: "Show original" })).toBeNull();
  fireEvent.change(screen.getByLabelText("Translate from"), { target: { value: "ru" } });
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  await screen.findByRole("button", { name: "Show original" });
  expect(translate).toHaveBeenLastCalledWith(expect.objectContaining({ account_id: "personal" }), "ru");
  expect(screen.getByTitle("Translated message")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show original" }));
  expect(screen.getByTitle("Message body")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show translation" }));
  expect(translate).toHaveBeenCalledTimes(2);
  view.rerender(ui("ja", "personal", "<p>Revised body</p>"));
  expect((screen.getByLabelText("Translate from") as HTMLSelectElement).value).toBe("ja");
  expect(screen.queryByTitle("Translated message")).toBeNull();
  view.rerender(ui(null));
  expect(screen.queryByLabelText("Translate from")).toBeNull();
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  client.clear();
});


it("downloads locally with accessible progress and never queues a host job in device-only mode", async () => {
  policyFixture.mode = "device";
  const host = vi.spyOn(extraApi, "translate");
  let finish!: (text: string) => void;
  vi.spyOn(deviceTranslator, "translate").mockImplementation((_owner, _source, _text, _html, _signal, progress) => {
    progress({ stage: "downloading", downloaded: 20_000_000, total: 40_000_000 });
    return new Promise(resolve => { finish = resolve; });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage="et" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  expect(screen.getByRole("progressbar", { name: "Downloading Estonian" }).getAttribute("aria-valuenow")).toBe("50");
  await act(async () => { finish("<p>Your meeting is tomorrow.</p>"); });
  expect(screen.getByTitle("Translated message")).toBeTruthy();
  expect(host).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Show original" }));
  expect(screen.getByTitle("Message body")).toBeTruthy(); client.clear();
});

it("uses host fallback only when the administrator permits it", async () => {
  policyFixture.mode = "automatic";
  vi.spyOn(deviceTranslator, "translate").mockRejectedValue(new DeviceTranslationError("Not enough memory."));
  const host = vi.spyOn(extraApi, "translate").mockResolvedValue({ ...job, status: "pending" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage="et" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  await waitFor(() => expect(host).toHaveBeenCalledTimes(1));
  expect(screen.queryByText("Using host translation because this device could not finish.")).toBeNull(); client.clear();
});

it("does not fall back or show late local results after cancellation", async () => {
  policyFixture.mode = "automatic";
  const host = vi.spyOn(extraApi, "translate");
  let signal!: AbortSignal, finish!: (text: string) => void;
  vi.spyOn(deviceTranslator, "translate").mockImplementation((_o,_s,_t,_h,abort,progress) => {
    signal = abort; progress({ stage:"downloading",downloaded:1,total:10 });
    return new Promise(resolve => { finish = resolve; });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage="et" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel translation" }));
  expect(signal.aborted).toBe(true);
  await act(async () => { finish("<p>Late translation</p>"); });
  expect(screen.queryByTitle("Translated message")).toBeNull(); expect(host).not.toHaveBeenCalled(); client.clear();
});

it("reports local failure without host fallback in device-only mode", async () => {
  policyFixture.mode = "device";
  const host = vi.spyOn(extraApi, "translate");
  vi.spyOn(deviceTranslator, "translate").mockRejectedValue(new DeviceTranslationError("This device could not translate."));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage="et" /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  await screen.findByText("This device could not translate."); expect(host).not.toHaveBeenCalled(); client.clear();
});

it("aborts a discarded local translation and ignores completion in another account", async()=>{
  policyFixture.mode="device";
  let signal!:AbortSignal, finish!:(text:string)=>void;
  vi.spyOn(deviceTranslator,"translate").mockImplementation((_o,_s,_t,_h,abort)=>{
    signal=abort;return new Promise(resolve=>{finish=resolve;});
  });
  const host=vi.spyOn(extraApi,"translate");
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
  const ui=(account:string)=><QueryClientProvider client={client}><Translation message={{...messages[0],account_id:account}} html={content.html} text={content.text} dark={false} detectedLanguage="et" /></QueryClientProvider>;
  const view=render(ui("work"));fireEvent.click(screen.getByRole("button",{name:"Translate to English"}));
  view.rerender(ui("personal"));expect(signal.aborted).toBe(true);
  await act(async()=>{finish("<p>Discarded account translation</p>");});
  expect(screen.queryByTitle("Translated message")).toBeNull();expect(host).not.toHaveBeenCalled();client.clear();
});

for (const detectedLanguage of [null, "xx", "sr-Latn"]) it(`manual source selection translates locally with detection ${detectedLanguage}`, async () => {
  policyFixture.mode = "device";
  const host = vi.spyOn(extraApi, "translate");
  const local = vi.spyOn(deviceTranslator, "translate").mockResolvedValue("<p>Synthetic translation</p>");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Translation message={messages[0]} html={content.html} text={content.text} dark={false} detectedLanguage={detectedLanguage} manualRequest={1} /></QueryClientProvider>);
  expect((screen.getByLabelText("Translate from") as HTMLSelectElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  expect(local).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Translate from"), { target: { value: "de" } });
  fireEvent.click(screen.getByRole("button", { name: "Translate to English" }));
  await screen.findByRole("button", { name: "Show original" });
  expect(local).toHaveBeenCalledWith(expect.any(String), "de", expect.any(String), true, expect.any(AbortSignal), expect.any(Function));
  expect(host).not.toHaveBeenCalled();
  client.clear();
});

it("omits a missing remote image without interrupting the message", async () => {
  const logo = "https://assets.example.org/logo.png";
  const thumbnail = "https://assets.example.org/thumbnail.jpg";
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAFAAAAAgCAIAAAAKUWg7AAAAQklEQVR4nO3PAQkAIBDAQCMawKxmM4awP1iA3Tr7jmp9PwAGBgYGBgYeE3A94HrA9YDrAdcDrgdcD7gecD3gesD1HgWJJNNntUVKAAAAAElFTkSuQmCC";
  const message = messages[0];
  const client = new QueryClient();
  vi.spyOn(api, "loadImage")
    .mockRejectedValueOnce(new ApiFailure(502, "remote_image_unavailable", "Image not found"))
    .mockResolvedValueOnce(png);

  render(
    <QueryClientProvider client={client}>
      <Translation message={message} dark={false} text=""
        html={`<p>New listing message</p><img src="${thumbnail}" alt="Listing thumbnail"><img src="${logo}" alt="Logo">`}
      />
    </QueryClientProvider>,
  );
  const frame = screen.getByTitle("Message body");
  const postMessage = vi.fn();
  Object.defineProperty(frame, "contentWindow", { value: { postMessage } });
  fireEvent.load(frame);

  await waitFor(() => {
    expect(client.isFetching({ queryKey: ["remote-images"] })).toBe(0);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "dakia-mail-update", source: expect.stringContaining(png) }),
      "*",
    );
  });
  const readerHtml = postMessage.mock.calls.at(-1)?.[0].source;
  const body = new DOMParser().parseFromString(readerHtml, "text/html").body;
  expect(body.textContent).toContain("New listing message");
  expect([...body.querySelectorAll("img")].map(image => image.alt)).toEqual(["Logo"]);
  expect(screen.queryByText(/images? unavailable/i)).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry loading images" })).toBeNull();
  client.clear();
});
