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

function origin(value: unknown): value is string {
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

// A candidate names a rule for comparison only. It confers no authority to send,
// and a miss cannot override existing protections for a paused browser request.
export function observeCapture(
  plan: unknown,
  scope: CheckoutScope,
  request: ObservedRequest,
  now: number,
): Observation {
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
    plan.version !== 1 ||
    plan.mode !== "test" ||
    scope.mode !== plan.mode ||
    typeof plan.checkoutId !== "string" ||
    !id.test(plan.checkoutId) ||
    plan.checkoutId !== scope.checkoutId ||
    typeof plan.revision !== "string" ||
    !id.test(plan.revision) ||
    plan.revision !== scope.revision ||
    !origin(plan.merchantOrigin) ||
    plan.merchantOrigin !== scope.merchantOrigin ||
    !Number.isSafeInteger(now) ||
    typeof plan.expiresAt !== "number" ||
    !Number.isSafeInteger(plan.expiresAt) ||
    plan.expiresAt <= now ||
    !scope.boundFrameId ||
    !Array.isArray(plan.rules) ||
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
    !origin(rule.origin) ||
    typeof rule.path !== "string" ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(rule.path)
  )
    return { kind: "invalid" };

  // Compare the observed URL verbatim so normalization cannot turn an alias into a match.
  if (
    request.frameId !== scope.boundFrameId ||
    request.method !== rule.method ||
    request.url !== rule.origin + rule.path ||
    request.mediaType !== "application/json"
  )
    return { kind: "miss" };
  return { kind: "candidate", ruleId: rule.id };
}
