import type { AttachOptions } from "../interceptor.js";
import { failAfter } from "../relay-transfers.js";
import {
  REQUEST_RULE,
  parsePurchaseRules,
  type PurchaseRules,
} from "./match.js";
import { tokenHandler } from "./token.js";
import { UNMIGRATED_HANDLERS } from "../handler-registry.js";
import {
  RelayHttpError,
  RelayTimeoutError,
  isRetryableRelayError,
} from "../relay.js";
import { MAX_RULE_BYTES, CaptureRulesError } from "./response.js";

export async function loadRules(options: AttachOptions) {
  const { rules, relay, placeholder, processorProfiles } = options;
  const controller = new AbortController();
  try {
    if (!rules || !relay.captureRules) throw new Error();
    const revision = placeholder.injectionRef;
    const payload = {
      injectionRef: revision,
      pageOrigin: rules.pageOrigin,
      versions: [2],
      capabilities: ["json-fields-v2", REQUEST_RULE],
    };
    if (Buffer.byteLength(JSON.stringify(payload)) > 2048) throw new Error();
    const deadline = Date.now() + 1000;
    const { transactionId, text } = await failAfter(
      relay.captureRules(payload, controller.signal),
      1000,
    );
    if (Date.now() >= deadline) throw new RelayTimeoutError();
    if (
      typeof text !== "string" ||
      Buffer.byteLength(text) > MAX_RULE_BYTES ||
      !transactionId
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
  } catch (error) {
    if (error instanceof CaptureRulesError) throw error;
    throw new CaptureRulesError(
      isRetryableRelayError(error) ||
        (error instanceof RelayHttpError &&
          error.status >= 500 &&
          error.status < 600),
    );
  } finally {
    controller.abort();
  }
}

function enrolled(plan: PurchaseRules) {
  return {
    ...plan,
    handlers: [...plan.rules.map(tokenHandler), ...UNMIGRATED_HANDLERS],
  };
}
export type EnrolledRules = Awaited<ReturnType<typeof loadRules>>;
