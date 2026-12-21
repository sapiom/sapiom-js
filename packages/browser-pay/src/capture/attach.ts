import type { AttachOptions } from "../interceptor.js";
import { failAfter } from "../relay-transfers.js";
import { parsePurchaseRules, type PurchaseRules } from "./match.js";
import { tokenHandler } from "./token.js";
import { UNMIGRATED_HANDLERS } from "../handler-registry.js";
import { MAX_RULE_BYTES, RULES_UNAVAILABLE } from "./response.js";

export async function loadRules(options: AttachOptions) {
  const { rules, relay, placeholder, processorProfiles } = options;
  const controller = new AbortController();
  try {
    if (
      !rules ||
      options.capture !== undefined ||
      !relay.captureRules ||
      (rules.mode !== "test" && rules.mode !== "live") ||
      typeof rules.pageOrigin !== "string" ||
      rules.pageOrigin.length > 200 ||
      new URL(rules.pageOrigin).origin !== rules.pageOrigin ||
      !rules.pageOrigin.startsWith("https://")
    )
      throw new Error();
    const revision = placeholder.injectionRef;
    const payload = {
      injectionRef: revision,
      pageOrigin: rules.pageOrigin,
      versions: [2],
      capabilities: [
        "json-fields-v2",
        "same-origin-placeholder",
        "session-widget-lineage",
      ],
    };
    if (Buffer.byteLength(JSON.stringify(payload)) > 2048) throw new Error();
    const deadline = Date.now() + 1000;
    const { transactionId, text } = await failAfter(
      relay.captureRules(payload, controller.signal),
      1000,
    );
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text) > MAX_RULE_BYTES ||
      !transactionId ||
      Date.now() >= deadline
    )
      throw new Error();
    const plan = parsePurchaseRules(
      JSON.parse(text),
      {
        checkoutId: transactionId,
        merchantOrigin: rules.pageOrigin,
        mode: rules.mode,
        revision,
      },
      Date.now(),
    );
    if (
      !plan ||
      (processorProfiles &&
        !plan.rules.some((rule) =>
          processorProfiles.some(
            (pair) =>
              pair.profileId === rule.profileId &&
              pair.environment === rule.environment,
          ),
        ))
    )
      throw new Error();
    return enrolled(plan);
  } catch {
    throw new Error(RULES_UNAVAILABLE);
  } finally {
    controller.abort();
  }
}

function enrolled(plan: PurchaseRules) {
  return {
    ...plan,
    handlers: [
      ...plan.rules.map((rule) => tokenHandler(rule, true)),
      ...UNMIGRATED_HANDLERS,
    ],
  };
}
export type EnrolledRules = Awaited<ReturnType<typeof loadRules>>;
