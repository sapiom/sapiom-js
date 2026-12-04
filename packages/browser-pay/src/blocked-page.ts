export type BlockedPageKind = "anti_bot" | "captcha" | "challenge";

export const MAX_DIAGNOSTIC_BODY_BYTES = 256 * 1024;

type PageTag = {
  name: string;
  attributes: Map<string, string>;
  script: string;
};

type PageMarkers = { html: string; comments: string[]; tags: PageTag[] };

const BLOCKED_PAGE_MARKERS: ReadonlyArray<{
  kind: BlockedPageKind;
  matches: (page: PageMarkers) => boolean;
}> = [
  { kind: "anti_bot", matches: ({ html }) => /\bref=cs_503\b/.test(html) },
  {
    kind: "anti_bot",
    matches: ({ comments }) =>
      comments.some((comment) => comment.includes("automated access")),
  },
  {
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
    kind: "challenge",
    matches: ({ tags }) =>
      tags.some(
        (tag) =>
          (tag.name === "script" &&
            ((tag.attributes.get("src") ?? "").includes(
              "/challenge-platform/",
            ) ||
              /\bwindow\._cf_chl_opt\s*=/.test(tag.script))) ||
          /^(?:cf-chl-|cf-chl_)/.test(tag.attributes.get("id") ?? ""),
      ),
  },
  {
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

function pageMarkers(html: string): PageMarkers {
  const comments: string[] = [];
  const tags: PageTag[] = [];
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start === -1) break;
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      if (end === -1) break;
      comments.push(html.slice(start + 4, end));
      cursor = end + 3;
      continue;
    }
    const end = html.indexOf(">", start + 1);
    if (end === -1) break;
    cursor = end + 1;
    const raw = html.slice(start, end);
    const name = /^<(script|form|iframe|div)\b/.exec(raw)?.[1];
    if (!name) continue;
    const attributes = new Map<string, string>();
    let attributeCursor = name.length + 1;
    while (attributeCursor < raw.length) {
      while (/\s|\//.test(raw[attributeCursor] ?? "")) attributeCursor++;
      const nameStart = attributeCursor;
      while (
        attributeCursor < raw.length &&
        !/[\s=/>]/.test(raw[attributeCursor])
      )
        attributeCursor++;
      const attribute = raw.slice(nameStart, attributeCursor);
      while (/\s/.test(raw[attributeCursor] ?? "")) attributeCursor++;
      if (raw[attributeCursor] !== "=") {
        if (attributeCursor === nameStart) attributeCursor++;
        continue;
      }
      attributeCursor++;
      while (/\s/.test(raw[attributeCursor] ?? "")) attributeCursor++;
      const quote = raw[attributeCursor];
      let value: string;
      if (quote === '"' || quote === "'") {
        const valueEnd = raw.indexOf(quote, attributeCursor + 1);
        if (valueEnd === -1) break;
        value = raw.slice(attributeCursor + 1, valueEnd);
        attributeCursor = valueEnd + 1;
      } else {
        const valueStart = attributeCursor;
        while (attributeCursor < raw.length && !/\s/.test(raw[attributeCursor]))
          attributeCursor++;
        value = raw.slice(valueStart, attributeCursor);
      }
      attributes.set(attribute, value);
    }
    let script = "";
    if (name === "script") {
      const close = html.indexOf("</script", cursor);
      script = html.slice(cursor, close === -1 ? html.length : close);
      cursor = close === -1 ? html.length : close;
    }
    tags.push({ name, attributes, script });
  }
  return { html, comments, tags };
}

export function classifyBlockedPage(html: string): BlockedPageKind | undefined {
  if (
    html.length > MAX_DIAGNOSTIC_BODY_BYTES ||
    Buffer.byteLength(html, "utf8") > MAX_DIAGNOSTIC_BODY_BYTES
  )
    return undefined;
  const page = pageMarkers(html.toLowerCase());
  return BLOCKED_PAGE_MARKERS.find(({ matches }) => matches(page))?.kind;
}
