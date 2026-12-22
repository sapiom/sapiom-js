import {
  cloverTokenOrigins,
  cloverTokenPath,
  cloverWidgetOrigins,
} from "./legacy-clover.js";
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

export interface TokenRule {
  profileId: string;
  environment: ProcessorEnvironment;
  origin: string;
  path: string;
  frame: "same-origin-placeholder" | "session-widget-lineage";
  widgetOrigin?: string;
  forwardApiKey?: boolean;
}

export interface PurchaseRules {
  merchantOrigin: string;
  expiresAt: number;
  rules: TokenRule[];
  unsupportedDestinations: ReadonlySet<string>;
}

export function matchesToken(
  rule: TokenRule,
  request: ObservedRequest,
): boolean {
  return !!request.frameId && matchesPost(rule.origin, rule.path, request);
}

function parseTokenRule(
  value: unknown,
  environment: ProcessorEnvironment,
):
  | (TokenRule & { id: string })
  | { id: string; unsupported: string }
  | undefined {
  if (!isRecord(value)) return;
  const { id, frame, headers, path } = value;
  if (
    typeof id !== "string" ||
    id.length > 128 ||
    !/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/(test|live)\/token$/.test(id) ||
    !id.endsWith(`/${environment}/token`) ||
    !isCaptureOrigin(value.origin) ||
    value.origin.length > 256 ||
    typeof path !== "string" ||
    path.length > 256 ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) ||
    value.method !== "POST" ||
    value.capability !== frame ||
    typeof frame !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(frame)
  )
    return;
  // Reserve the destination, but never interpret a future format's private fields.
  const unsupported = { id, unsupported: value.origin + path };
  if (frame !== "same-origin-placeholder" && frame !== "session-widget-lineage")
    return unsupported;
  const fields = [
    "id",
    "origin",
    "path",
    "method",
    "capability",
    "frame",
    "mediaType",
    "query",
  ];
  const { widgetOrigin } = value;
  if (frame !== "same-origin-placeholder") {
    if (headers !== undefined) fields.push("headers");
    if (widgetOrigin !== undefined) fields.push("widgetOrigin");
  }
  if (
    !exact(value, fields) ||
    value.mediaType !== "application/json" ||
    value.query !== "none"
  )
    return;
  const [profileId] = id.split("/");
  if (
    headers !== undefined &&
    (!Array.isArray(headers) || headers.length !== 1 || headers[0] !== "apikey")
  )
    return;
  if (
    widgetOrigin !== undefined &&
    (!isCaptureOrigin(widgetOrigin) || widgetOrigin.length > 256)
  )
    return;
  // These existing routes have separate proof and relay semantics, not tokenizer evidence.
  if (["wix", "adyen-checkout", "shopify-card-vault"].includes(profileId))
    return unsupported;
  const base = { id, profileId, environment, origin: value.origin, path };
  if (frame === "same-origin-placeholder") return { ...base, frame };
  const legacy =
    id === `clover/${environment}-tokenizer/${environment}/token` &&
    value.origin === cloverTokenOrigins[environment] &&
    path === cloverTokenPath;
  if (!widgetOrigin && !legacy) return unsupported;
  return {
    ...base,
    frame,
    widgetOrigin: widgetOrigin ?? cloverWidgetOrigins[environment],
    forwardApiKey: headers !== undefined,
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
    plan.rules.length > 8
  )
    return;
  const rules: TokenRule[] = [];
  const ids = new Set<string>();
  const destinations = new Set<string>();
  const unsupportedDestinations = new Set<string>();
  for (const raw of plan.rules) {
    const rule = parseTokenRule(raw, plan.mode);
    if (!rule || ids.has(rule.id)) return;
    const destination =
      "unsupported" in rule ? rule.unsupported : rule.origin + rule.path;
    if (destinations.has(destination)) return;
    ids.add(rule.id);
    destinations.add(destination);
    // Skipping an unknown format must not turn its POST into a direct or generic send.
    if ("unsupported" in rule) unsupportedDestinations.add(destination);
    else rules.push(rule);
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
