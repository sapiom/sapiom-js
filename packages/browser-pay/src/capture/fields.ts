import { isRecord } from "../guards.js";

export type FieldCheck = (value: unknown, digits: string) => boolean;
export type FieldReader = (name: string) => unknown;

export function jsonFields(text: string): FieldReader | undefined {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return;
  }
  if (!isRecord(body)) return;
  return (name) => {
    let value: unknown = body;
    for (const key of name.split(".")) {
      // A property inherited from JavaScript is not evidence sent by the page.
      if (!isRecord(value) || !Object.prototype.hasOwnProperty.call(value, key))
        return;
      value = value[key];
    }
    return value;
  };
}

export function matchesFields(
  read: FieldReader,
  checks: ReadonlyMap<string, FieldCheck>,
  placeholderDigits: string | undefined,
): boolean {
  const digits = placeholderDigits?.replace(/\D/g, "") ?? "";
  for (const [name, check] of checks) {
    if (!check(read(name), digits)) return false;
  }
  return checks.size > 0;
}

function fieldCheck(spec: unknown): FieldCheck | "unsupported" | undefined {
  if (!isRecord(spec) || typeof spec.kind !== "string") return;
  const size = Object.keys(spec).length;
  switch (spec.kind) {
    case "exact": {
      const { value } = spec;
      if (
        size !== 2 ||
        (typeof value !== "string" && typeof value !== "boolean")
      )
        return;
      return (actual) => actual === value;
    }
    case "base64": {
      const { minBytes } = spec;
      if (
        size !== 2 ||
        typeof minBytes !== "number" ||
        !Number.isSafeInteger(minBytes) ||
        minBytes < 1 ||
        minBytes > 16384
      )
        return;
      return (actual) => {
        if (typeof actual !== "string") return false;
        // Node's decoder alone accepts whitespace, URL-safe variants and missing padding.
        const bytes = Buffer.from(actual, "base64");
        return bytes.length >= minBytes && bytes.toString("base64") === actual;
      };
    }
    case "first6":
      return size === 1
        ? (value, digits) => digits.length >= 6 && value === digits.slice(0, 6)
        : undefined;
    case "last4":
      return size === 1
        ? (value, digits) => digits.length >= 4 && value === digits.slice(-4)
        : undefined;
    case "absent":
      return size === 1 ? (value) => value === undefined : undefined;
    case "digits":
      return size === 1
        ? (value) => typeof value === "string" && /^[0-9]+$/.test(value)
        : undefined;
    case "filled":
    case "encrypted":
      return size === 1
        ? (value) => typeof value === "string" && value.length > 0
        : undefined;
    default:
      return "unsupported";
  }
}

export function compileFields(
  fields: unknown,
): ReadonlyMap<string, FieldCheck> | "unsupported" | undefined {
  if (!isRecord(fields)) return;
  const entries = Object.entries(fields);
  if (!entries.length || entries.length > 8) return;
  const checks = new Map<string, FieldCheck>();
  for (const [name, spec] of entries) {
    if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(name)) return;
    const check = fieldCheck(spec);
    if (!check || check === "unsupported") return check;
    checks.set(name, check);
  }
  return checks;
}
