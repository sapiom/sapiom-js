import { isRecord } from "../guards.js";
import type { HeldRequest } from "../psp-handler.js";
import { jsonFields, type FieldReader } from "./fields.js";

export interface Destination {
  origin: string;
  path: string;
  method: string;
}

export type Shape =
  | { method: "GET"; query: "fields" }
  | {
      method: "POST" | "PUT";
      mediaType:
        | "application/json"
        | "application/x-www-form-urlencoded"
        | "application/jose";
      query: "none" | "any" | ReadonlyMap<string, string | null>;
    };

export function requestShape(
  value: Record<string, unknown>,
): Shape | undefined {
  const { method, mediaType, query } = value;
  if (method === "GET")
    return query === "fields" && !("mediaType" in value)
      ? { method, query }
      : undefined;
  if (
    (method !== "POST" && method !== "PUT") ||
    (mediaType !== "application/json" &&
      mediaType !== "application/x-www-form-urlencoded" &&
      mediaType !== "application/jose")
  )
    return;
  if (query === "none" || query === "any") return { method, mediaType, query };
  if (!isRecord(query)) return;
  const pairs = new Map<string, string | null>();
  for (const [name, expected] of Object.entries(query)) {
    if (
      !name ||
      [...name].length > 128 ||
      pairs.size >= 16 ||
      (expected !== null &&
        (typeof expected !== "string" || [...expected].length > 512))
    )
      return;
    pairs.set(name, expected);
  }
  if (pairs.size) return { method, mediaType, query: pairs };
}

const variableValue = /^[A-Za-z0-9_-]{1,128}$/;

export function validPath(path: string): boolean {
  return (
    path.startsWith("/") &&
    path.length <= 256 &&
    path
      .slice(1)
      .split("/")
      .every(
        (part) =>
          /^:[A-Za-z][A-Za-z0-9_-]*$/.test(part) ||
          (/^[A-Za-z0-9._-]+$/.test(part) && part !== "." && part !== ".."),
      )
  );
}

// A malformed variable still belongs to this route for refusal, never for a match.
export function targets(
  route: Destination,
  request: Pick<HeldRequest, "url" | "method">,
): boolean {
  if (
    request.method.toUpperCase() !== route.method ||
    !request.url.startsWith(route.origin + "/")
  )
    return false;
  const parts = request.url
    .slice(route.origin.length)
    .split(/[?#]/, 1)[0]
    .split("/");
  const pattern = route.path.split("/");
  return (
    parts.length === pattern.length &&
    pattern.every((part, i) => part.startsWith(":") || part === parts[i])
  );
}

export function overlaps(left: Destination, right: Destination): boolean {
  if (left.origin !== right.origin) return false;
  const a = left.path.split("/"),
    b = right.path.split("/");
  return (
    a.length === b.length &&
    a.every(
      (part, i) =>
        part === b[i] || part.startsWith(":") || b[i].startsWith(":"),
    )
  );
}

function decode(text: string): string {
  return decodeURIComponent(text.replace(/\+/g, " "));
}

// Unrestricted query names and values must still be safe vault metadata.
function safeMetadata(text: string): boolean {
  if (/\{\{|\{%|%\}|\}\}/.test(text)) return false;
  // Millisecond timestamps can pass Luhn but are not card numbers.
  if (/^1\d{12}$/.test(text)) return true;
  const digits = text.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return true;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 !== 0;
}

// URLSearchParams would accept malformed escapes and silently choose one duplicate.
function pairs(
  text: string,
  anyQuery = false,
): Map<string, string> | undefined {
  const values = new Map<string, string>();
  try {
    for (const pair of text.split("&")) {
      const split = pair.indexOf("=");
      if (anyQuery) {
        if (
          !safeMetadata(decode(split < 0 ? pair : pair.slice(0, split))) ||
          (split >= 0 && !safeMetadata(decode(pair.slice(split + 1))))
        )
          return;
        continue;
      }
      if (split < 1) return;
      const key = decode(pair.slice(0, split));
      if (values.has(key)) return;
      values.set(key, decode(pair.slice(split + 1)));
    }
  } catch {
    return;
  }
  return values;
}

function protectedFields(body: string): FieldReader | undefined {
  const parts = body.split(".");
  if (
    parts.length !== 5 ||
    parts.some(
      (part, i) =>
        !(i === 1 && part === "") &&
        (!/^[a-zA-Z0-9_-]+$/.test(part) || part.length % 4 === 1),
    )
  )
    return;
  const bytes = Buffer.from(parts[0], "base64url");
  if (bytes.toString("base64url") !== parts[0]) return;
  try {
    return jsonFields(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return;
  }
}

export function readFields(
  route: Destination,
  shape: Shape,
  request: HeldRequest,
): FieldReader | undefined {
  if (
    request.method !== shape.method ||
    request.url.includes("#") ||
    Buffer.byteLength(request.body, "utf8") > 65_536 ||
    request.url.length > 2048
  )
    return;
  const target = request.url.slice(route.origin.length);
  const split = target.indexOf("?");
  const path = (split < 0 ? target : target.slice(0, split)).split("/");
  if (
    !route.path
      .split("/")
      .every((part, i) => !part.startsWith(":") || variableValue.test(path[i]))
  )
    return;
  const query =
    split < 0
      ? undefined
      : pairs(target.slice(split + 1), shape.query === "any");
  if (shape.method === "GET") {
    if (request.body || !query) return;
    return (name) => query.get(name);
  }
  if (shape.query === "none") {
    if (split >= 0) return;
  } else if (
    split >= 0 &&
    (!query || /[^\x21-\x7e]|#|\{\{|\{%|%\}|\}\}/.test(request.url))
  )
    return;
  else if (shape.query !== "any") {
    if (!query || query.size !== shape.query.size) return;
    for (const [name, expected] of shape.query) {
      const actual = query.get(name);
      // null permits any value, including an empty one, but never a missing name.
      if (
        actual === undefined ||
        [...actual].length > 512 ||
        (expected !== null && expected !== actual)
      )
        return;
    }
  }
  const media = request.contentType
    ?.trim()
    .toLowerCase()
    .replace(/\s*;\s*charset\s*=\s*utf-8$/, "");
  if (media !== shape.mediaType) return;
  if (media === "application/json") return jsonFields(request.body);
  if (media === "application/jose") return protectedFields(request.body);
  const form = pairs(request.body);
  if (form) return (name) => form.get(name);
}
