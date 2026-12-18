import { isRecord } from "./guards.js";
import type { HeldPlaceholder } from "./detect.js";
import type { PspHandler, ProcessorEnvironment } from "./psp-handler.js";

const allowedHeaders = new Set([
  "accept",
  "content-type",
  "origin",
  "referer",
  "user-agent",
  "apikey",
]);
const fieldName = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const ruleKeys = new Set([
  "profileId",
  "environment",
  "url",
  "origin",
  "headers",
  "proof",
  "encryptedField",
  "container",
  "equals",
  "absent",
  "firstSix",
  "lastFour",
]);

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid Browser Pay capture plan");
}

function field(value: unknown): string {
  requireValid(typeof value === "string" && fieldName.test(value));
  return value;
}

function endpoint(raw: unknown, originOnly: boolean): string {
  requireValid(
    typeof raw === "string" && raw.length <= 512 && !/[?#*]/.test(raw),
  );
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid Browser Pay capture plan");
  }
  requireValid(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      raw === (originOnly ? url.origin : url.href),
  );
  return raw;
}

function parseRule(value: unknown) {
  requireValid(
    isRecord(value) && Object.keys(value).every((key) => ruleKeys.has(key)),
  );
  const { profileId, environment, proof, headers, equals } = value;
  requireValid(
    typeof profileId === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(profileId),
  );
  requireValid(environment === "test" || environment === "live");
  const url = endpoint(value.url, false);
  const origin = endpoint(value.origin, true);
  requireValid(
    Array.isArray(headers) &&
      headers.length > 0 &&
      headers.length <= allowedHeaders.size &&
      headers.every(
        (name) => typeof name === "string" && allowedHeaders.has(name),
      ) &&
      new Set(headers).size === headers.length,
  );
  const conditions: [string, string | boolean][] = [];
  if (equals !== undefined) {
    requireValid(isRecord(equals) && Object.keys(equals).length <= 8);
    for (const [name, expected] of Object.entries(equals)) {
      requireValid(
        typeof expected === "boolean" ||
          (typeof expected === "string" && expected.length <= 64),
      );
      conditions.push([field(name), expected]);
    }
  }
  const encryptedField = field(value.encryptedField);
  const container =
    value.container === undefined ? undefined : field(value.container);
  const absent = value.absent === undefined ? undefined : field(value.absent);
  requireValid(proof === "typed_frame" || proof === "number_parts");
  if (proof === "typed_frame") {
    requireValid(
      new URL(url).origin === origin &&
        !headers.includes("apikey") &&
        value.firstSix === undefined &&
        value.lastFour === undefined,
    );
  } else {
    requireValid(!headers.includes("referer") && !headers.includes("origin"));
  }
  const parts =
    proof === "number_parts"
      ? { first: field(value.firstSix), last: field(value.lastFour) }
      : undefined;
  return {
    profileId,
    environment: environment as ProcessorEnvironment,
    url,
    origin,
    headers: [...headers] as string[],
    conditions,
    encryptedField,
    container,
    absent,
    parts,
  };
}

type Rule = ReturnType<typeof parseRule>;

function matchesBody(rule: Rule, body: string, placeholder?: string): boolean {
  if (body.length > 16384) return false;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return false;
  }
  if (!isRecord(data)) return false;
  const fields = rule.container ? data[rule.container] : data;
  if (
    !isRecord(fields) ||
    (rule.absent && fields[rule.absent] !== undefined) ||
    !rule.conditions.every(([key, value]) => fields[key] === value)
  )
    return false;
  const encrypted = fields[rule.encryptedField];
  if (typeof encrypted !== "string") return false;
  if (rule.parts) {
    const digits = placeholder?.replace(/\D/g, "");
    return (
      !!digits &&
      fields[rule.parts.first] === digits.slice(0, 6) &&
      fields[rule.parts.last] === digits.slice(-4)
    );
  }
  const bytes = Buffer.from(encrypted, "base64");
  return bytes.length >= 256 && bytes.toString("base64") === encrypted;
}

function tokenizationHandler(rules: readonly Rule[]): PspHandler {
  const profileId = rules[0].profileId;
  return {
    profileId,
    async recognise(request, ports) {
      const rule = rules.find((candidate) => candidate.url === request.url);
      if (
        !rule ||
        request.method.toUpperCase() !== "POST" ||
        !["XHR", "Fetch"].includes(request.resourceType ?? "") ||
        !request.frameId ||
        !matchesBody(rule, request.body, request.placeholderDigits) ||
        !(await ports.frameInSession(request.frameId))
      )
        return undefined;
      if (
        !rule.parts &&
        (await ports.placeholderOrigin(request.frameId)) !== rule.origin
      )
        return undefined;
      return {
        environment: rule.environment,
        origin: rule.origin,
        forwardHeaders: [...rule.headers],
      };
    },
  };
}

export function captureHandlers(
  placeholder: HeldPlaceholder,
): readonly PspHandler[] {
  const plan = placeholder.capturePlan;
  if (plan === undefined) return [];
  requireValid(
    isRecord(plan) &&
      plan.version === 1 &&
      plan.injectionRef === placeholder.injectionRef &&
      Array.isArray(plan.rules) &&
      plan.rules.length > 0 &&
      plan.rules.length <= 8,
  );
  const rules = Array.from(plan.rules, parseRule);
  requireValid(new Set(rules.map((rule) => rule.url)).size === rules.length);
  return rules.map((rule) => tokenizationHandler([rule]));
}

export function legacyTokenization(test: unknown, live: unknown): PspHandler {
  return tokenizationHandler([parseRule(test), parseRule(live)]);
}
