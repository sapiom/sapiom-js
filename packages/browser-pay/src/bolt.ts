import {
  SealedDocumentSession,
  sealedEndpoint,
  type SealedExchangeProtocol,
  type SealedDocument,
} from "./sealed-exchange.js";
export type {
  SealedDocument as BoltDocument,
  SealedBinding as BoltBinding,
  SealedContinuation as BoltContinuation,
  SealedCapturedRequest as BoltCapturedRequest,
} from "./sealed-exchange.js";

export const BOLT_KEY_SIBLINGS: Readonly<Record<string, string>> =
  Object.freeze({
    "production.bolttk.com": "tokenizer.boltapp.com",
    "tokenizer.boltapp.com": "production.bolttk.com",
    "sandbox.bolttk.com": "tokenizer-sandbox.boltapp.com",
    "tokenizer-sandbox.boltapp.com": "sandbox.bolttk.com",
  });
/** Pure Bolt wire rules; shared runtime owns all keys, transport and lifecycle. */
export const BOLT_EXCHANGE: SealedExchangeProtocol = Object.freeze({
  profileId: "bolt-sealed",
  keySiblings: BOLT_KEY_SIBLINGS,
  keyPath: "/public_key",
  tokenPath: "/token",
  encodePlaceholder: (value: { number: string; cvc: string }) =>
    JSON.stringify({ cc: value.number, cvv: value.cvc }),
  encodeToken: (token: string) => JSON.stringify({ token }),
});
export function boltEndpoint(raw: string, path: "/public_key" | "/token"): URL {
  try {
    return sealedEndpoint(
      BOLT_EXCHANGE,
      raw,
      path === "/public_key" ? "key" : "token",
    );
  } catch {
    throw new Error("bolt_destination");
  }
}
/** Backward-compatible standalone API; this does not register a browser handler. */
export class BoltDocumentSession extends SealedDocumentSession {
  constructor(scope: SealedDocument, now = Date.now) {
    super(scope, BOLT_EXCHANGE, now);
  }
}
