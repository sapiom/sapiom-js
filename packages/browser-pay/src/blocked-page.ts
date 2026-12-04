import {
  scanPageMarkup,
  type PageMarkup,
  type PageTag,
} from "./html-markup.js";

export type BlockedPageKind = "anti_bot" | "captcha" | "challenge";

export const MAX_DIAGNOSTIC_BODY_BYTES = 256 * 1024;

const BLOCKED_PAGE_MARKERS: ReadonlyArray<{
  name: string;
  kind: BlockedPageKind;
  matches: (page: PageMarkup) => boolean;
}> = [
  {
    name: "amazon_cs",
    kind: "anti_bot",
    matches: ({ tags }) =>
      tags.some(
        (tag) =>
          tag.name === "a" &&
          /\bref=cs_503\b/.test(tag.attributes.get("href") ?? ""),
      ),
  },
  {
    name: "amazon_automated_access",
    kind: "anti_bot",
    matches: ({ automatedAccess }) => automatedAccess,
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
    matches: ({ tags, challengeTitle }) =>
      tags.some((tag) =>
        /^(?:cf-chl-|cf-chl_)/.test(tag.attributes.get("id") ?? ""),
      ) ||
      (tags.some((tag) => tag.cloudflareOptions) &&
        tags.some(
          (tag) =>
            tag.name === "script" &&
            (tag.attributes.get("src") ?? "").includes("/challenge-platform/"),
        )) ||
      (challengeTitle &&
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
    matches: ({ tags }) => {
      const explicitChallenge = tags.some((tag) =>
        /^(?:recaptcha|captcha)[-_]challenge(?:[-_]|$)/.test(
          tag.attributes.get("id") ?? "",
        ),
      );
      const challengeForm = tags.some(
        (tag) =>
          tag.name === "form" &&
          /(?:captcha|challenge)/.test(
            `${tag.attributes.get("id") ?? ""} ${tag.attributes.get("action") ?? ""}`,
          ),
      );
      return (
        explicitChallenge ||
        tags.some((tag) => captchaWidget(tag, challengeForm))
      );
    },
  },
];

function captchaWidget(tag: PageTag, challengeForm: boolean): boolean {
  if (tag.name !== "iframe" && tag.name !== "form") return false;
  const source = tag.attributes.get(tag.name === "iframe" ? "src" : "action");
  if (!source || !/^(?:https?:)?\/\//.test(source)) return false;
  let url: URL;
  try {
    url = new URL(source, "https://diagnostics.invalid");
  } catch {
    return false;
  }
  if (url.hostname === "hcaptcha.com" || url.hostname.endsWith(".hcaptcha.com"))
    return ["challenge", "captcha", "checkbox", "anchor", "bframe"].some(
      (marker) => `${url.pathname}${url.search}${url.hash}`.includes(marker),
    );
  if (
    !["google.com", "www.google.com", "recaptcha.net"].includes(url.hostname) &&
    !url.hostname.endsWith(".recaptcha.net")
  )
    return false;
  const endpoint =
    /^\/recaptcha\/(?:api2|enterprise)\/(anchor|bframe|challenge)\b/.exec(
      url.pathname,
    )?.[1];
  return (
    endpoint === "bframe" ||
    endpoint === "challenge" ||
    (endpoint === "anchor" &&
      url.searchParams.get("size") !== "invisible" &&
      !tag.hidden &&
      challengeForm)
  );
}

export function inspectBlockedPage(html: string) {
  if (
    html.length > MAX_DIAGNOSTIC_BODY_BYTES ||
    Buffer.byteLength(html, "utf8") > MAX_DIAGNOSTIC_BODY_BYTES
  )
    return undefined;
  const page = scanPageMarkup(html);
  const markers = BLOCKED_PAGE_MARKERS.filter(({ matches }) => matches(page));
  if (!markers.length) return undefined;
  return {
    kind: markers[0].kind,
    matchedMarkers: markers.map(({ name }) => name),
  };
}

export function classifyBlockedPage(html: string): BlockedPageKind | undefined {
  return inspectBlockedPage(html)?.kind;
}
