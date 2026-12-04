export interface PageTag {
  name: string;
  attributes: Map<string, string>;
  hidden: boolean;
  cloudflareOptions: boolean;
}

export interface PageMarkup {
  tags: PageTag[];
  automatedAccess: boolean;
  challengeTitle: boolean;
}

const HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["nbsp", "\u00a0"],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["Tab", "\t"],
  ["NewLine", "\n"],
  ["sol", "/"],
  ["colon", ":"],
  ["period", "."],
  ["quest", "?"],
  ["equals", "="],
  ["num", "#"],
]);

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{1,32});?/gi,
    (raw, entity: string) => {
      if (entity[0] !== "#") return HTML_ENTITIES.get(entity) ?? raw;
      const hex = entity[1].toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "\ufffd";
    },
  );
}

function tagBoundary(char: string): boolean {
  return /[\t\n\f\r />]/.test(char);
}

function rawTextEnd(lower: string, name: string, cursor: number): number {
  let close = lower.indexOf(`</${name}`, cursor);
  while (close !== -1 && !tagBoundary(lower[close + name.length + 2] ?? ""))
    close = lower.indexOf(`</${name}`, close + name.length + 2);
  return close === -1 ? lower.length : close;
}

function scriptEnd(lower: string, cursor: number): number {
  let state: "data" | "escaped" | "double-escaped" = "data";
  for (; cursor < lower.length; cursor++) {
    if (state === "data" && lower.startsWith("<!--", cursor)) {
      state = "escaped";
      cursor++;
    } else if (state !== "data" && lower.startsWith("-->", cursor)) {
      state = "data";
      cursor += 2;
    } else if (
      lower.startsWith("</script", cursor) &&
      tagBoundary(lower[cursor + 8] ?? "")
    ) {
      if (state !== "double-escaped") return cursor;
      // A double-escaped </script> returns to escaped data, not HTML markup.
      state = "escaped";
      cursor += 7;
    } else if (
      state === "escaped" &&
      lower.startsWith("<script", cursor) &&
      tagBoundary(lower[cursor + 7] ?? "")
    ) {
      state = "double-escaped";
      cursor += 6;
    }
  }
  return lower.length;
}

const RAW_TEXT = new Set([
  "textarea",
  "title",
  "script",
  "style",
  "noscript",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
]);
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const JAVASCRIPT_MIME_TYPES = new Set([
  "application/ecmascript",
  "application/javascript",
  "application/x-ecmascript",
  "application/x-javascript",
  "text/ecmascript",
  "text/javascript",
  "text/javascript1.0",
  "text/javascript1.1",
  "text/javascript1.2",
  "text/javascript1.3",
  "text/javascript1.4",
  "text/javascript1.5",
  "text/jscript",
  "text/livescript",
  "text/x-ecmascript",
  "text/x-javascript",
]);

function isExecutableScript(attributes: ReadonlyMap<string, string>): boolean {
  const type = attributes.get("type");
  if (type === "module") return true;
  if (attributes.has("nomodule")) return false;
  if (type === undefined) {
    const language = attributes.get("language");
    return !language || JAVASCRIPT_MIME_TYPES.has(`text/${language}`);
  }
  if (type === "") return true;
  let start = 0;
  let end = type.length;
  while (start < end && /[\t\n\f\r ]/.test(type[start])) start++;
  while (end > start && /[\t\n\f\r ]/.test(type[end - 1])) end--;
  // HTML accepts MIME essence strings, not MIME parameters or padded module.
  return JAVASCRIPT_MIME_TYPES.has(type.slice(start, end));
}

export function scanPageMarkup(html: string): PageMarkup {
  const lower = html.replace(/[A-Z]/g, (char) => char.toLowerCase());
  const page: PageMarkup = {
    tags: [],
    automatedAccess: false,
    challengeTitle: false,
  };
  const ancestors: { name: string; hidden: boolean; previous?: number }[] = [];
  const lastAncestor = new Map<string, number>();
  let hiddenAncestors = 0;
  let templateDepth = 0;
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start === -1) break;
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      if (end === -1) break;
      if (
        !templateDepth &&
        lower.slice(start + 4, end).includes("automated access")
      )
        page.automatedAccess = true;
      cursor = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[start + 1] ?? "")) {
      cursor = start + 1;
      continue;
    }
    let end = start + 1;
    let quote: string | undefined;
    for (; end < html.length; end++) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") break;
    }
    if (end === html.length) break;
    cursor = end + 1;
    const raw = html.slice(start, end);
    const match = /^<(\/?)([a-z][a-z0-9:-]*)(?=[\t\n\f\r />]|$)/i.exec(raw);
    if (!match) continue;
    const name = match[2].toLowerCase();
    if (name === "template") {
      templateDepth = Math.max(0, templateDepth + (match[1] ? -1 : 1));
      continue;
    }
    if (match[1]) {
      if (templateDepth) continue;
      const ancestor = lastAncestor.get(name);
      if (ancestor !== undefined) {
        while (ancestors.length > ancestor) {
          const popped = ancestors.pop()!;
          if (popped.hidden) hiddenAncestors--;
          if (popped.previous === undefined) lastAncestor.delete(popped.name);
          else lastAncestor.set(popped.name, popped.previous);
        }
      }
      continue;
    }
    if (name === "plaintext") break;
    const contentEnd = RAW_TEXT.has(name)
      ? name === "script"
        ? scriptEnd(lower, cursor)
        : rawTextEnd(lower, name, cursor)
      : cursor;
    if (templateDepth) {
      cursor = contentEnd;
      continue;
    }
    const attributes = new Map<string, string>();
    let attributeCursor = match[0].length;
    while (attributeCursor < raw.length) {
      while (/[\s/]/.test(raw[attributeCursor] ?? "")) attributeCursor++;
      const nameStart = attributeCursor;
      while (
        attributeCursor < raw.length &&
        !/[\s=/>]/.test(raw[attributeCursor])
      )
        attributeCursor++;
      const attribute = raw.slice(nameStart, attributeCursor).toLowerCase();
      while (/\s/.test(raw[attributeCursor] ?? "")) attributeCursor++;
      let value = "";
      if (raw[attributeCursor] === "=") {
        attributeCursor++;
        while (/\s/.test(raw[attributeCursor] ?? "")) attributeCursor++;
        const delimiter = raw[attributeCursor];
        if (delimiter === '"' || delimiter === "'") {
          const valueEnd = raw.indexOf(delimiter, attributeCursor + 1);
          if (valueEnd === -1) break;
          value = raw.slice(attributeCursor + 1, valueEnd);
          attributeCursor = valueEnd + 1;
        } else {
          const valueStart = attributeCursor;
          while (
            attributeCursor < raw.length &&
            !/\s/.test(raw[attributeCursor])
          )
            attributeCursor++;
          value = raw.slice(valueStart, attributeCursor);
        }
      }
      if (attribute && !attributes.has(attribute))
        attributes.set(attribute, decodeHtmlEntities(value).toLowerCase());
      if (attributeCursor === nameStart) attributeCursor++;
    }
    if (name === "script" && !isExecutableScript(attributes)) {
      cursor = contentEnd;
      continue;
    }
    const hidden =
      attributes.has("hidden") ||
      attributes.get("aria-hidden") === "true" ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/.test(
        attributes.get("style") ?? "",
      ) ||
      attributes.get("width") === "0" ||
      attributes.get("height") === "0";
    page.tags.push({
      name,
      attributes,
      hidden: hidden || hiddenAncestors > 0,
      cloudflareOptions:
        name === "script" &&
        !attributes.has("src") &&
        /\bwindow\._cf_chl_opt\s*=/.test(lower.slice(cursor, contentEnd)),
    });
    if (name === "title")
      page.challengeTitle ||= decodeHtmlEntities(html.slice(cursor, contentEnd))
        .toLowerCase()
        .includes("just a moment");
    if (!RAW_TEXT.has(name) && !VOID_ELEMENTS.has(name)) {
      const previous = lastAncestor.get(name);
      lastAncestor.set(name, ancestors.length);
      ancestors.push({ name, hidden, previous });
      if (hidden) hiddenAncestors++;
    }
    cursor = contentEnd;
  }
  return page;
}
