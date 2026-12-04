import {
  scanPageMarkup,
  type PageMarkup,
  type PageTag,
} from "./html-markup.js";

export type BlockedPageKind = "anti_bot" | "captcha" | "challenge";

export const MAX_DIAGNOSTIC_BODY_BYTES = 256 * 1024;

type Provider = "amazon" | "cloudflare" | "recaptcha" | "hcaptcha";
type ProviderRule = ReadonlyArray<{
  name: string;
  kind: BlockedPageKind;
  matches: (page: PageMarkup) => boolean;
}>;

// Closed provider table. Integration signals alone never imply a blocked page.
// Provider docs describe widget modes, not stable internal URLs. Endpoint/ID
// anatomy below is a fixture-backed heuristic, not a provider API guarantee.
const BLOCKED_PAGE_PROVIDERS = {
  // Positive: cs_503 link, automated-access comment, validateCaptcha form.
  // Integration: ordinary storefront/payment forms, loader scripts and prose.
  // Anatomy: fixtures/cs-503.html and the original automated-access response.
  amazon: [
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
  ],
  // Positive: cf-chl element; executable options + platform reference; or
  // challenge title + form/chl_page orchestration. Inline references count
  // exactly like executable static src. Title + options alone is insufficient.
  // Integration: JS detection platform loader alone, title/prose, data blocks.
  // https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/
  // https://developers.cloudflare.com/cloudflare-challenges/challenge-types/javascript-detections/
  cloudflare: [
    {
      name: "cloudflare_challenge",
      kind: "challenge",
      matches: ({ tags, challengeTitle }) =>
        tags.some((tag) =>
          /^(?:cf-chl-|cf-chl_)/.test(tag.attributes.get("id") ?? ""),
        ) ||
        (tags.some((tag) =>
          /\bwindow\._cf_chl_opt\s*=/.test(tag.scriptContent ?? ""),
        ) &&
          tags.some((tag) => scriptReferences(tag, "/challenge-platform/"))) ||
        (challengeTitle &&
          tags.some(
            (tag) =>
              tag.name === "form" ||
              (scriptReferences(tag, "/challenge-platform/") &&
                scriptReferences(tag, "/orchestrate/chl_page/")),
          )),
    },
  ],
  // Positive: bframe/challenge endpoint, explicit recaptcha/captcha-challenge
  // page ID, or visible non-invisible anchor plus captcha/challenge form.
  // Integration: api.js loader, checkbox anchor alone, invisible anchor/badge.
  // https://developers.google.com/recaptcha/docs/versions
  // https://developers.google.com/recaptcha/docs/invisible
  recaptcha: [
    {
      name: "captcha_widget",
      kind: "captcha",
      matches: (page) => {
        const challengeForm = page.tags.some(
          (form) =>
            form.name === "form" &&
            /(?:captcha|challenge)/.test(
              `${form.attributes.get("id") ?? ""} ${form.attributes.get("action") ?? ""}`,
            ),
        );
        return (
          page.tags.some((tag) =>
            /^(?:recaptcha|captcha)[-_]challenge(?:[-_]|$)/.test(
              tag.attributes.get("id") ?? "",
            ),
          ) ||
          page.tags.some((tag) => {
            const url = widgetUrl(tag);
            if (
              !url ||
              (!["google.com", "www.google.com", "recaptcha.net"].includes(
                url.hostname,
              ) &&
                !url.hostname.endsWith(".recaptcha.net"))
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
          })
        );
      },
    },
  ],
  // Positive: frame=challenge, /challenge endpoint, explicit hcaptcha-challenge
  // page ID. Frame type takes precedence over incidental path/query words.
  // Integration: api.js loader, checkbox/invisible/anchor frames and badges,
  // even on a form whose name mentions captcha. No generic "captcha" URL hit.
  // https://docs.hcaptcha.com/
  // https://docs.hcaptcha.com/invisible
  hcaptcha: [
    {
      name: "captcha_widget",
      kind: "captcha",
      matches: ({ tags }) =>
        tags.some((tag) =>
          /^hcaptcha[-_]challenge(?:[-_]|$)/.test(
            tag.attributes.get("id") ?? "",
          ),
        ) ||
        tags.some((tag) => {
          const url = widgetUrl(tag);
          if (
            !url ||
            (url.hostname !== "hcaptcha.com" &&
              !url.hostname.endsWith(".hcaptcha.com"))
          )
            return false;
          const frame =
            new URLSearchParams(url.hash.slice(1)).get("frame") ??
            url.searchParams.get("frame");
          return frame !== null
            ? frame === "challenge"
            : /^\/challenge(?:\/|$)/.test(url.pathname);
        }),
    },
  ],
} satisfies Record<Provider, ProviderRule>;

function scriptReferences(tag: PageTag, path: string): boolean {
  return (
    tag.name === "script" &&
    (tag.attributes.get("src") ?? tag.scriptContent ?? "").includes(path)
  );
}

function widgetUrl(tag: PageTag): URL | undefined {
  if (tag.name !== "iframe" && tag.name !== "form") return undefined;
  const source = tag.attributes.get(tag.name === "iframe" ? "src" : "action");
  if (!source || !/^(?:https?:)?\/\//.test(source)) return undefined;
  try {
    return new URL(source, "https://diagnostics.invalid");
  } catch {
    return undefined;
  }
}

export function inspectBlockedPage(html: string) {
  if (
    html.length > MAX_DIAGNOSTIC_BODY_BYTES ||
    Buffer.byteLength(html, "utf8") > MAX_DIAGNOSTIC_BODY_BYTES
  )
    return undefined;
  const page = scanPageMarkup(html);
  const markers = Object.values(BLOCKED_PAGE_PROVIDERS).flatMap((rules) =>
    rules.filter(({ matches }) => matches(page)),
  );
  if (!markers.length) return undefined;
  return {
    kind: markers[0].kind,
    matchedMarkers: [...new Set(markers.map(({ name }) => name))],
  };
}

export function classifyBlockedPage(html: string): BlockedPageKind | undefined {
  return inspectBlockedPage(html)?.kind;
}
