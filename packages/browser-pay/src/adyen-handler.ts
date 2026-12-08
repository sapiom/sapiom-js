import {
  placeholderBlobHashes,
  type AdyenEncryptedField,
} from "./adyen-blobs.js";
import type { RelayRequest } from "./contract.js";
import { adyenPayCandidate, bodyJweHashes } from "./detect.js";
import type { PspHandler } from "./psp-handler.js";

interface AdyenSendInput {
  clientKey: string;
  // Only Pay carries the page's card blobs. Details uses its challenge's key.
  pay?: {
    body: string;
    observedHashes: ReadonlyMap<AdyenEncryptedField, string>;
  };
  isMerchantOrigin(): boolean;
}

type AdyenPreparation =
  | {
      kind: "prepared";
      adyen: NonNullable<RelayRequest["adyen"]>;
      headerPolicy: "merchant" | "adyen";
    }
  | {
      kind: "refused";
      reason: "adyen_placeholder_unobserved";
      missing: string;
    };

export const adyenHandler = {
  recognise: adyenPayCandidate,
  send({ clientKey, pay, isMerchantOrigin }): AdyenPreparation {
    let adyen: NonNullable<RelayRequest["adyen"]> = { clientKey };
    if (pay) {
      const blobs = placeholderBlobHashes(pay.observedHashes);
      // The body's ciphertexts must be exactly the four observed ones, each
      // in raw bytes the relay can swap without re-encoding the body.
      const { raw, swappable } = bodyJweHashes(pay.body);
      const observed = "missing" in blobs ? [] : Object.values(blobs.hashes);
      if (
        "missing" in blobs ||
        !swappable ||
        raw.size !== observed.length ||
        observed.some((hash) => !raw.has(hash))
      ) {
        return {
          kind: "refused",
          reason: "adyen_placeholder_unobserved",
          missing: "missing" in blobs ? blobs.missing.join(",") : "body",
        };
      }
      adyen = { clientKey, placeholderBlobHashes: blobs.hashes };
    }
    // Merchant endpoints may need the page's cookie or CSRF header; Adyen's
    // endpoints must never see them. Decide only after the Pay checks pass.
    return {
      kind: "prepared",
      adyen,
      headerPolicy: isMerchantOrigin() ? "merchant" : "adyen",
    };
  },
} satisfies PspHandler<AdyenSendInput, AdyenPreparation>;
