export interface PageTag {
  name: string;
  attributes: Map<string, string>;
  script: string;
}

export interface HtmlProjection {
  comments: string[];
  tags: PageTag[];
  title: string;
  text: string;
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

export function projectHtml(html: string): HtmlProjection {
  const lower = html.replace(/[A-Z]/g, (char) => char.toLowerCase());
  const comments: string[] = [];
  const tags: PageTag[] = [];
  const text: string[] = [];
  const title: string[] = [];
  let inTitle = false;
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    const content = html.slice(cursor, start === -1 ? html.length : start);
    (inTitle ? title : text).push(content);
    if (start === -1) break;
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      if (end === -1) break;
      comments.push(lower.slice(start + 4, end));
      cursor = end + 3;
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
    const match = /^<(\/?)([a-z][a-z0-9:-]*)\b/i.exec(raw);
    if (!match) continue;
    const name = match[2].toLowerCase();
    if (name === "title") inTitle = match[1] !== "/";
    if (match[1]) continue;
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
      if (raw[attributeCursor] !== "=") {
        if (attributeCursor === nameStart) attributeCursor++;
        continue;
      }
      attributeCursor++;
      while (/\s/.test(raw[attributeCursor] ?? "")) attributeCursor++;
      const delimiter = raw[attributeCursor];
      let value: string;
      if (delimiter === '"' || delimiter === "'") {
        const valueEnd = raw.indexOf(delimiter, attributeCursor + 1);
        if (valueEnd === -1) break;
        value = raw.slice(attributeCursor + 1, valueEnd);
        attributeCursor = valueEnd + 1;
      } else {
        const valueStart = attributeCursor;
        while (attributeCursor < raw.length && !/\s/.test(raw[attributeCursor]))
          attributeCursor++;
        value = raw.slice(valueStart, attributeCursor);
      }
      if (!attributes.has(attribute))
        attributes.set(attribute, decodeHtmlEntities(value).toLowerCase());
    }
    let script = "";
    if (["script", "style", "iframe", "template", "noscript"].includes(name)) {
      let close = lower.indexOf(`</${name}`, cursor);
      while (
        close !== -1 &&
        !/[\s/>]/.test(lower[close + name.length + 2] ?? "")
      )
        close = lower.indexOf(`</${name}`, close + name.length + 2);
      if (name === "script")
        script = lower.slice(cursor, close === -1 ? html.length : close);
      cursor = close === -1 ? html.length : close;
    }
    tags.push({ name, attributes, script });
  }
  return {
    comments,
    tags,
    title: decodeHtmlEntities(title.join(" ")),
    text: decodeHtmlEntities(text.join(" ")),
  };
}
