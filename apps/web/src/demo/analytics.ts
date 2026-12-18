import posthog from "posthog-js";

type DemoFeature = "search" | "translation" | "send" | "sender_cleanup" | "unsubscribe";

let enabled = false;

export async function startDemoAnalytics() {
  const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN;
  const host = import.meta.env.VITE_POSTHOG_HOST?.trim().replace(/\/$/, "");
  if (location.hostname !== "demo.dakiamail.com" || !token || !host) return;

  // Cloudflare's same-origin response includes a derived country code.
  // Read only that field and leave analytics enabled if the lookup fails.
  const country = await fetch("/cdn-cgi/trace", { signal: AbortSignal.timeout(600) })
    .then(async response => response.ok ? (await response.text()).match(/^loc=([A-Z]{2})$/m)?.[1] : undefined)
    .catch(() => undefined);
  const countryName = country && country !== "XX"
    ? new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(country)
    : undefined;

  posthog.init(token, {
    api_host: host,
    defaults: "2026-08-30",
    cookieless_mode: "always",
    person_profiles: "never",
    respect_dnt: true,
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    disable_conversations: true,
    disable_external_dependency_loading: true,
    disable_product_tours: true,
    disable_web_experiments: true,
    advanced_disable_flags: true,
    capture_dead_clicks: false,
    capture_exceptions: false,
    capture_heatmaps: false,
    capture_performance: { web_vitals: false },
    // Reader links place account and message IDs in the query string.
    get_current_url: () => location.origin + "/",
    property_denylist: ["$prev_pageview_pathname"],
    before_send(event) {
      if (!event?.properties) return event;
      for (const [key, value] of Object.entries(event.properties)) {
        if (typeof value !== "string" || !/^https?:\/\//.test(value) || !URL.canParse(value)) continue;
        event.properties[key] = new URL(value).origin + (key.endsWith("referrer") ? "" : "/");
      }
      event.properties.$pathname = "/";
      if (countryName) {
        event.properties.$geoip_country_code = country;
        event.properties.$geoip_country_name = countryName;
      }
      event.properties.dakia_site = "demo";
      return event;
    },
  });
  enabled = true;
}

export function recordDemoFeature(request: Request, response: Response, target: URL) {
  if (!enabled || !response.ok) return;
  let feature: DemoFeature | undefined;
  if (request.method === "GET" && target.pathname === "/api/search" && target.searchParams.get("q")?.trim()) {
    feature = "search";
  } else if (request.method === "POST") {
    if (/^\/api\/accounts\/[^/]+\/submissions$/.test(target.pathname)) feature = "send";
    if (/^\/api\/accounts\/[^/]+\/sender-cleanups$/.test(target.pathname)) feature = "sender_cleanup";
    if (/^\/api\/accounts\/[^/]+\/messages\/[^/]+\/translation$/.test(target.pathname)) feature = "translation";
    if (/^\/api\/accounts\/[^/]+\/messages\/[^/]+\/unsubscribe$/.test(target.pathname)) feature = "unsubscribe";
  }
  if (feature) posthog.capture("demo feature used", { feature });
}
