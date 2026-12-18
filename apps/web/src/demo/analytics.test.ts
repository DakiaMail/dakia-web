import { afterEach, expect, it, vi } from "vitest";
import posthog from "posthog-js";
import { recordDemoFeature, startDemoAnalytics } from "./analytics";

vi.mock("posthog-js", () => ({
  default: { capture: vi.fn(), init: vi.fn() },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("limits demo tracking to its public host and sends only the feature name", async () => {
  vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "test-token");
  vi.stubEnv("VITE_POSTHOG_HOST", "https://eu.i.posthog.com");
  vi.stubGlobal("location", new URL("https://preview.example.com/"));
  await startDemoAnalytics();
  expect(posthog.init).not.toHaveBeenCalled();

  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("ip=private\nloc=EE\n")));
  vi.stubGlobal("location", new URL("https://demo.dakiamail.com/?account=private&message=private"));
  await startDemoAnalytics();
  const options = vi.mocked(posthog.init).mock.calls[0][1]!;
  expect(options.get_current_url?.(location.href)).toBe("https://demo.dakiamail.com/");
  expect(options).toMatchObject({
    autocapture: false,
    disable_session_recording: true,
    cookieless_mode: "always",
  });

  const scrub = options.before_send;
  const event = { uuid: "test-event", event: "$pageview", properties: { $current_url: location.href } };
  if (typeof scrub !== "function") throw new Error("Missing analytics scrubber");
  expect(scrub(event)?.properties).toEqual({
    $current_url: "https://demo.dakiamail.com/",
    $pathname: "/",
    $geoip_country_code: "EE",
    $geoip_country_name: "Estonia",
    dakia_site: "demo",
  });

  const search = new Request("https://demo.dakiamail.com/api/search?q=private");
  recordDemoFeature(search, new Response(null, { status: 500 }), new URL(search.url));
  expect(posthog.capture).not.toHaveBeenCalled();
  recordDemoFeature(search, new Response(null), new URL(search.url));
  expect(posthog.capture).toHaveBeenCalledExactlyOnceWith("demo feature used", { feature: "search" });
});
