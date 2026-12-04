import { textHoldsPlaceholderNumber } from "./detect.js";

const HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["nbsp", "\u00a0"],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["tab", "\t"],
  ["newline", "\n"],
  ["thinsp", "\u2009"],
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["num", "#"],
]);

function decodeEvidence(html: string): string | undefined {
  let decoded = html;
  for (let pass = 0; pass < 4; pass++) {
    let uncertain = false;
    const next = decoded
      .replace(
        /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{1,32});/gi,
        (_, entity: string) => {
          if (entity[0] !== "#") {
            const value = HTML_ENTITIES.get(entity.toLowerCase());
            if (value !== undefined) return value;
            uncertain = true;
            return "";
          }
          const hex = entity[1].toLowerCase() === "x";
          const value = Number.parseInt(
            entity.slice(hex ? 2 : 1),
            hex ? 16 : 10,
          );
          if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
            uncertain = true;
            return "";
          }
          return String.fromCodePoint(value);
        },
      )
      .replace(
        /\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|%([0-9a-f]{2})/gi,
        (
          _,
          unicode: string | undefined,
          hex: string | undefined,
          percent: string | undefined,
        ) =>
          String.fromCharCode(Number.parseInt(unicode ?? hex ?? percent!, 16)),
      )
      .replace(
        /\\([\\nrtbf/"'])/g,
        (_, char: string) =>
          ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" })[char] ?? char,
      );
    if (uncertain) return undefined;
    if (next === decoded) break;
    decoded = next;
  }
  // Unsupported or nested encodings cannot establish clean evidence.
  if (/\\|&[a-z0-9#]|%[0-9a-f]{2}/i.test(decoded)) return undefined;
  return decoded;
}

function withoutTags(html: string): string | undefined {
  let text = "";
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf("<", cursor);
    if (start === -1) {
      text += html.slice(cursor);
      break;
    }
    text += html.slice(cursor, start);
    if (html.startsWith("<!--", start)) {
      const end = html.indexOf("-->", start + 4);
      if (end === -1) return undefined;
      cursor = end + 3;
      continue;
    }
    if (!/^<(?:\/?[a-z]|!doctype\b)/i.test(html.slice(start, start + 10)))
      return undefined;
    let end = start + 1;
    let quote: string | undefined;
    for (; end < html.length; end++) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        let previous = end - 1;
        while (previous > start && /\s/.test(html[previous])) previous--;
        if (html[previous] !== "=") return undefined;
        quote = char;
      } else if (char === ">") break;
    }
    if (end === html.length) return undefined;
    cursor = end + 1;
  }
  return text;
}

export function isCleanDiagnosticEvidence(
  html: string,
  number: string,
): boolean {
  if (textHoldsPlaceholderNumber(html, number) || /\d{13,}/.test(html))
    return false;
  const decoded = decodeEvidence(html);
  const rawText = withoutTags(html);
  if (decoded === undefined || rawText === undefined) return false;
  // Entity quotes are attribute data, not HTML delimiters. Check both orders.
  const decodedText = decodeEvidence(rawText);
  const text = withoutTags(decoded);
  if (decodedText === undefined || text === undefined) return false;
  const digits = number.replace(/\D/g, "");
  return [decoded, decodedText, text].every((value) => {
    const stream = value.replace(
      /[^0-9]{1,3}(?=[0-9])/g,
      (separator, offset: number) =>
        offset > 0 && /[0-9]/.test(value[offset - 1]) ? "" : separator,
    );
    return !(digits && stream.includes(digits)) && !/\d{13,}/.test(stream);
  });
}
