import { projectHtml, type HtmlProjection } from "./html-projection.js";

export type BlockedPageKind = "anti_bot" | "captcha" | "challenge";

export const MAX_DIAGNOSTIC_BODY_BYTES = 256 * 1024;

const BLOCKED_PAGE_MARKERS: ReadonlyArray<{
  name: string;
  kind: BlockedPageKind;
  matches: (page: HtmlProjection & { html: string }) => boolean;
}> = [
  {
    name: "amazon_cs",
    kind: "anti_bot",
    matches: ({ html }) => /\bref=cs_503\b/.test(html),
  },
  {
    name: "amazon_automated_access",
    kind: "anti_bot",
    matches: ({ comments }) =>
      comments.some((comment) => comment.includes("automated access")),
  },
  {
    name: "amazon_captcha",
    kind: "captcha",
    matches: ({ tags }) =>
      tags.some(
        (tag) =>
          tag.name === "form" &&
          (tag.attributes.get("action") ?? "").includes(
            "/errors/validatecaptcha",
          ),
      ),
  },
  {
    name: "cloudflare_challenge",
    kind: "challenge",
    matches: ({ tags, title }) =>
      tags.some(
        (tag) =>
          /^(?:cf-chl-|cf-chl_)/.test(tag.attributes.get("id") ?? "") ||
          (tag.name === "script" &&
            /\bwindow\._cf_chl_opt\s*=/.test(tag.script)),
      ) ||
      (title.toLowerCase().includes("just a moment") &&
        tags.some(
          (tag) =>
            tag.name === "form" ||
            (tag.name === "script" &&
              (tag.attributes.get("src") ?? "").includes(
                "/challenge-platform/",
              ) &&
              (tag.attributes.get("src") ?? "").includes(
                "/orchestrate/chl_page/",
              )),
        )),
  },
  {
    name: "captcha_widget",
    kind: "captcha",
    matches: ({ tags }) =>
      tags.some((tag) => {
        if (tag.name !== "iframe" && tag.name !== "form") return false;
        const source = tag.attributes.get(
          tag.name === "iframe" ? "src" : "action",
        );
        if (!source || !/^(?:https?:)?\/\//.test(source)) return false;
        let url: URL;
        try {
          url = new URL(source, "https://diagnostics.invalid");
        } catch {
          return false;
        }
        if (
          url.hostname === "hcaptcha.com" ||
          url.hostname.endsWith(".hcaptcha.com") ||
          url.hostname === "recaptcha.net" ||
          url.hostname.endsWith(".recaptcha.net")
        ) {
          return ["challenge", "captcha", "checkbox", "anchor", "bframe"].some(
            (marker) =>
              `${url.pathname}${url.search}${url.hash}`.includes(marker),
          );
        }
        return (
          (url.hostname === "google.com" ||
            url.hostname === "www.google.com") &&
          /^\/recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe|challenge)\b/.test(
            url.pathname,
          )
        );
      }),
  },
];

export function inspectBlockedPage(html: string) {
  if (
    html.length > MAX_DIAGNOSTIC_BODY_BYTES ||
    Buffer.byteLength(html, "utf8") > MAX_DIAGNOSTIC_BODY_BYTES
  )
    return undefined;
  const page = { ...projectHtml(html), html: html.toLowerCase() };
  const markers = BLOCKED_PAGE_MARKERS.filter(({ matches }) => matches(page));
  if (!markers.length) return undefined;
  return {
    kind: markers[0].kind,
    matchedMarkers: markers.map(({ name }) => name),
    title: page.title,
    text: page.text,
  };
}

export function classifyBlockedPage(html: string): BlockedPageKind | undefined {
  return inspectBlockedPage(html)?.kind;
}
