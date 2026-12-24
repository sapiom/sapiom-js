import { isRecord } from "./guards.js";

const FORWARDED_HEADERS = new Set([
  "accept",
  "content-type",
  "shopify-identification-signature",
]);

/** Headers of the connection, or set by whoever sends the request on. */
const UNFORWARDED_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The relay accepts at most this many headers, each name and value within these lengths. */
export const MAX_FORWARDED_HEADERS = 32;
const MAX_HEADER_NAME_LENGTH = 128;
const MAX_HEADER_VALUE_LENGTH = 8192;

const RESERVED_RULE_HEADERS = new Set([
  ...UNFORWARDED_HEADERS,
  "proxy-authenticate",
  "origin",
  "authorization",
  "__proto__",
  "prototype",
  "constructor",
]);

const RULE_CLIENT_HINTS = new Set([
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
]);

export function validRuleHeaders(names: unknown): names is string[] {
  // The verified browser origin occupies the remaining relay slot.
  return (
    Array.isArray(names) &&
    names.length < MAX_FORWARDED_HEADERS &&
    new Set(names).size === names.length &&
    names.every(
      (name) =>
        typeof name === "string" &&
        name.length <= MAX_HEADER_NAME_LENGTH &&
        /^[a-z0-9!#$%&'+.^_`|~-]+$/.test(name) &&
        !RESERVED_RULE_HEADERS.has(name) &&
        !name.startsWith("sec-fetch-") &&
        !name.startsWith("bt-") &&
        (!name.startsWith("sec-ch-") || RULE_CLIENT_HINTS.has(name)),
    )
  );
}

const ANALYTICS_COOKIE_NAMES = [
  "_ga",
  "_gid",
  "_gat",
  "_fbp",
  "_fbc",
  "_ttp",
  "_clck",
  "_clsk",
];
const ANALYTICS_COOKIE_PREFIXES = [
  "_ga_",
  "_gat_",
  "_gcl_",
  "_hj",
  "_uet",
  "ajs_",
  "amplitude",
  "amp_",
  "mp_",
  "_tt_",
  "_pin_",
];

export const profileHeader = (key: string) => FORWARDED_HEADERS.has(key);
export const adyenHeader = (key: string) =>
  key === "accept" || key === "content-type" || key === "origin";
export const genericHeader = (key: string) =>
  !UNFORWARDED_HEADERS.has(key) &&
  !key.startsWith("sec-fetch-") &&
  !key.startsWith("sec-ch-") &&
  !key.startsWith(":");

// Match the relay's card-number check without rejecting ordinary numeric identifiers.
function looksLikeCardNumber(value: string): boolean {
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]) * (i % 2 === 0 ? 1 : 2);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

export function invalidRuleHeader(
  headers: Record<string, string>,
  required: ReadonlySet<string>,
): string | undefined {
  for (const name of required) {
    const value = headers[name];
    if (
      !value ||
      value.length > MAX_HEADER_VALUE_LENGTH ||
      /[\r\n\0]|\{\{|\{%|%\}|\}\}/.test(value) ||
      looksLikeCardNumber(value)
    )
      return name;
  }
}

/**
 * The headers relayed with a paused request, or `undefined` when the relay
 * can't take every non-cookie header that should go: past its limits, a header
 * would be dropped, and the merchant could refuse the changed request after the card
 * was sent. Which header matters (a CSRF token, an authorization) can't be
 * told from its name, so none is chosen.
 */
export function forwardedHeaders(
  raw: unknown,
  forwarded: (key: string) => boolean,
  ruleHeaders = false,
): Record<string, string> | undefined {
  // No prototype: a header named `__proto__` is kept, and one named
  // `constructor` counts toward the limit like any other.
  const out: Record<string, string> = Object.create(null);
  const connectionOptions: string[] = [];
  let unrelayable = false;
  let cookie: string | undefined;
  const take = (name: string, value: string) => {
    const key = name.toLowerCase();
    if (ruleHeaders && key === "connection")
      connectionOptions.push(value.toLowerCase());
    if (!forwarded(key)) return;
    if (key === "cookie") {
      cookie = value;
      return;
    }
    if (
      key.length > MAX_HEADER_NAME_LENGTH ||
      (!ruleHeaders && value.length > MAX_HEADER_VALUE_LENGTH) ||
      (!(key in out) && Object.keys(out).length >= MAX_FORWARDED_HEADERS)
    ) {
      unrelayable = true;
      return;
    }
    out[key] = value;
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string"
      ) {
        take(entry[0], entry[1]);
        continue;
      }
      if (isRecord(entry) && typeof entry.name === "string") {
        take(entry.name, typeof entry.value === "string" ? entry.value : "");
      }
    }
  } else if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === "string") take(key, value);
    }
  }
  if (unrelayable) return undefined;
  if (cookie !== undefined && Object.keys(out).length < MAX_FORWARDED_HEADERS) {
    if (cookie.length > MAX_HEADER_VALUE_LENGTH) {
      cookie = cookie
        .split(";")
        .map((pair) => pair.trim())
        .filter((pair) => {
          if (!pair) return false;
          const name = pair.split("=", 1)[0].trim();
          return (
            !ANALYTICS_COOKIE_NAMES.includes(name) &&
            !ANALYTICS_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
          );
        })
        .join("; ");
      if (!cookie) return out;
    }
    if (cookie.length <= MAX_HEADER_VALUE_LENGTH) out.cookie = cookie;
  }
  // Cookie is added last, but Connection can nominate it too.
  for (const line of connectionOptions)
    for (const option of line.split(",")) delete out[option.trim()];
  return out;
}
