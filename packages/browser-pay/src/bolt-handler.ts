import { BOLT_EXCHANGE, boltEndpoint } from "./bolt.js";
import type { PspHandler, HeldRequest } from "./psp-handler.js";

/** Inactive provider definition. The shared runtime alone owns key exchange and dispatch. */
export const boltHandler: PspHandler = Object.freeze({
  profileId: "bolt-sealed",
  sealedExchange: BOLT_EXCHANGE,
  async recognise(request: HeldRequest) {
    if (request.method === "OPTIONS") return;
    try {
      boltEndpoint(request.url, "/token");
    } catch {
      return;
    }
    // Claim malformed requests on the exact route too: runtime must refuse, never pass through.
    return {
      environment: BOLT_EXCHANGE.keyEnvironments[new URL(request.url).hostname],
      delivery: { kind: "sealed-exchange" as const },
      forwardHeaders: [
        "accept",
        "content-type",
        "origin",
        "referer",
        "user-agent",
      ],
    };
  },
});
