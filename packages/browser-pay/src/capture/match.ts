import { validRuleHeaders } from "../relay-headers.js";
import {
  overlaps,
  requestShape,
  validPath,
  type Destination,
  type Shape,
} from "./request.js";
import { compileFields, type FieldCheck } from "./fields.js";
import type { ProcessorEnvironment } from "../psp-handler.js";
import { isRecord } from "../guards.js";

interface CheckoutScope {
  checkoutId: string;
  merchantOrigin: string;
  revision: string;
  mode: "test" | "live";
  boundFrameId: string;
}

interface ObservedRequest {
  url: string;
  method: string;
  frameId?: string;
  mediaType: string;
}

type Observation =
  | { kind: "invalid" }
  | { kind: "miss" }
  | { kind: "candidate"; ruleId: string };

function exact(value: Record<string, unknown>, fields: string[]): boolean {
  return (
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

export function isCaptureOrigin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 261) return false;
  try {
    const url = new URL(value);
    const labels = url.hostname.split(".");
    return (
      url.protocol === "https:" &&
      !url.port &&
      url.origin === value &&
      labels.length > 1 &&
      /^[a-z]/.test(labels[labels.length - 1]) &&
      labels.every((label) =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      )
    );
  } catch {
    return false;
  }
}

function validEnvelope(
  plan: unknown,
  scope: Omit<CheckoutScope, "boundFrameId">,
  now: number,
  version: 1 | 2,
): plan is {
  merchantOrigin: string;
  mode: ProcessorEnvironment;
  expiresAt: number;
  rules: unknown[];
} {
  const id = /^[a-zA-Z0-9_-]{1,128}$/;
  if (
    !isRecord(plan) ||
    !exact(plan, [
      "version",
      "checkoutId",
      "merchantOrigin",
      "mode",
      "revision",
      "expiresAt",
      "rules",
    ]) ||
    plan.version !== version ||
    (plan.mode !== "test" && (version !== 2 || plan.mode !== "live")) ||
    scope.mode !== plan.mode ||
    typeof plan.checkoutId !== "string" ||
    !id.test(plan.checkoutId) ||
    plan.checkoutId !== scope.checkoutId ||
    typeof plan.revision !== "string" ||
    !id.test(plan.revision) ||
    plan.revision !== scope.revision ||
    !isCaptureOrigin(plan.merchantOrigin) ||
    plan.merchantOrigin !== scope.merchantOrigin ||
    !Number.isSafeInteger(now) ||
    typeof plan.expiresAt !== "number" ||
    !Number.isSafeInteger(plan.expiresAt) ||
    plan.expiresAt <= now ||
    !Array.isArray(plan.rules)
  )
    return false;
  return true;
}

// A candidate names a rule for comparison only. It confers no authority to send,
// and a miss cannot override existing protections for a paused browser request.
export function observeCapture(
  plan: unknown,
  scope: CheckoutScope,
  request: ObservedRequest,
  now: number,
): Observation {
  if (
    !validEnvelope(plan, scope, now, 1) ||
    !scope.boundFrameId ||
    plan.rules.length !== 1
  )
    return { kind: "invalid" };

  const [rule] = plan.rules;
  if (
    !isRecord(rule) ||
    !exact(rule, ["id", "origin", "path", "method", "frame", "capability"]) ||
    typeof rule.id !== "string" ||
    !/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/test\/token$/.test(rule.id) ||
    rule.frame !== "bound-child" ||
    rule.method !== "POST" ||
    rule.capability !== "json-fields-v1" ||
    !isCaptureOrigin(rule.origin) ||
    typeof rule.path !== "string" ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(rule.path)
  )
    return { kind: "invalid" };

  // Compare the observed URL verbatim so normalization cannot turn an alias into a match.
  if (
    request.frameId !== scope.boundFrameId ||
    !matchesPost(rule.origin, rule.path, request)
  )
    return { kind: "miss" };
  return { kind: "candidate", ruleId: rule.id };
}

function matchesPost(
  host: string,
  path: string,
  request: ObservedRequest,
): boolean {
  return (
    request.method === "POST" &&
    request.url === host + path &&
    request.mediaType === "application/json"
  );
}

export const REQUEST_RULE = "request-rule-v1";

export interface TokenRule extends Destination {
  id: string;
  profileId: string;
  environment: ProcessorEnvironment;
  shape: Shape;
  source:
    | { kind: "placeholder" | "widget"; origin: string }
    | { kind: "after"; rule: string };
  checks: ReadonlyMap<string, FieldCheck>;
  /** An explicit list requires every name. Browsers such as Safari and Firefox may omit client hints;
   * list them only if the processor would reject the request without them. */
  headers: readonly string[] | "page";
}

export interface PurchaseRules {
  merchantOrigin: string;
  expiresAt: number;
  rules: TokenRule[];
  unsupportedDestinations: Destination[];
}

function parseTokenRule(
  value: unknown,
  environment: ProcessorEnvironment,
): TokenRule | { id: string; unsupported: Destination } | undefined {
  if (!isRecord(value)) return;
  const { id, frame, headers, path, method } = value;
  if (
    typeof id !== "string" ||
    id.length > 128 ||
    !/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/(test|live)\/token$/.test(id) ||
    !id.endsWith(`/${environment}/token`) ||
    !isCaptureOrigin(value.origin) ||
    value.origin.length > 256 ||
    typeof path !== "string" ||
    !validPath(path) ||
    typeof method !== "string" ||
    !/^[A-Z0-9!#$%&'+.^_`|~-]+$/.test(method) ||
    value.capability !== frame ||
    typeof frame !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(frame)
  )
    return;
  // Reserve the destination, but never interpret a future format's private fields.
  const destination: Destination = { origin: value.origin, path, method };
  const unsupported = { id, unsupported: destination };
  if (frame !== REQUEST_RULE) return unsupported;
  const { source } = value;
  const keys = [
    "id",
    "origin",
    "path",
    "method",
    "capability",
    "frame",
    "query",
    "source",
    "fields",
  ];
  if (method !== "GET") keys.push("mediaType");
  const shape = requestShape(value);
  if (headers !== undefined) keys.push("headers");
  if (!isRecord(source)) return unsupported;
  let parsedSource: TokenRule["source"];
  if (source.kind === "after") {
    if (!exact(source, ["kind", "rule"]) || typeof source.rule !== "string")
      return unsupported;
    parsedSource = { kind: "after", rule: source.rule };
  } else {
    if (source.kind !== "placeholder" && source.kind !== "widget")
      return unsupported;
    if (!isCaptureOrigin(source.origin)) return;
    if (!exact(source, ["kind", "origin"])) return unsupported;
    parsedSource = { kind: source.kind, origin: source.origin };
  }
  if (
    !exact(value, keys) ||
    !shape ||
    (headers !== undefined && headers !== "page" && !validRuleHeaders(headers))
  )
    return unsupported;
  const [profileId] = id.split("/");
  // Dedicated routes cannot acquire tokenizer permissions from a served profile.
  if (["wix", "adyen-checkout", "shopify-card-vault"].includes(profileId))
    return unsupported;
  const checks = compileFields(value.fields);
  if (!checks || checks === "unsupported") return unsupported;
  return {
    id,
    profileId,
    environment,
    ...destination,
    shape,
    source: parsedSource,
    checks,
    headers: headers ?? [],
  };
}

export function parsePurchaseRules(
  response: unknown,
  scope: Omit<CheckoutScope, "boundFrameId">,
  now: number,
): PurchaseRules | undefined {
  if (
    !isRecord(response) ||
    !exact(response, ["data"]) ||
    !isRecord(response.data)
  )
    return;
  const { data } = response;
  const { plan, savedPsp } = data;
  if (
    !exact(
      data,
      savedPsp === undefined
        ? ["injectionRef", "plan"]
        : ["injectionRef", "plan", "savedPsp"],
    ) ||
    (savedPsp !== undefined &&
      (typeof savedPsp !== "string" || savedPsp.length > 64)) ||
    data.injectionRef !== scope.revision ||
    !validEnvelope(plan, scope, now, 2) ||
    !plan.rules.length ||
    plan.rules.length > 32
  )
    return;
  const rules: TokenRule[] = [];
  const ids = new Set<string>();
  const unsupportedSaves = new Set<string>();
  const destinations: Destination[] = [];
  const unsupportedDestinations: Destination[] = [];
  for (const raw of plan.rules) {
    const rule = parseTokenRule(raw, plan.mode);
    if (!rule || ids.has(rule.id)) return;
    const destination = "unsupported" in rule ? rule.unsupported : rule;
    // The backend reserves a path across methods, including ones this reader does not know.
    if (destinations.some((other) => overlaps(other, destination))) return;
    ids.add(rule.id);
    destinations.push(destination);
    // Skipping an unknown format must not turn its request into a direct or generic send.
    if ("unsupported" in rule) {
      unsupportedDestinations.push(destination);
      if (
        !(isRecord(raw) && isRecord(raw.source) && raw.source.kind === "after")
      )
        unsupportedSaves.add(rule.id);
      continue;
    }
    const { source, profileId } = rule;
    if (source.kind === "after") {
      if (!source.rule.startsWith(profileId + "/")) return;
      if (unsupportedSaves.has(source.rule)) {
        unsupportedDestinations.push(destination);
        continue;
      }
      if (
        !rules.some(
          (save) => save.id === source.rule && save.source.kind !== "after",
        )
      )
        return;
    }
    rules.push(rule);
  }
  if (!rules.length) return;
  // Preserve all candidates, including those after the hint, for conflict detection.
  rules.sort(
    (a, b) =>
      Number(b.profileId === savedPsp) - Number(a.profileId === savedPsp),
  );
  return {
    merchantOrigin: plan.merchantOrigin,
    // A server clock ahead of ours must not invalidate an otherwise fresh plan.
    expiresAt: Math.min(plan.expiresAt, now + 300_000),
    rules,
    unsupportedDestinations,
  };
}
