import { createPublicKey } from "node:crypto";
import type { PspHandler } from "./psp-handler.js";

export const NEWEGG_PROFILE_ID = "newegg";
export const NEWEGG_CARD_ORIGIN = "https://pmtcards.newegg.com";
export const NEWEGG_CHECKOUT_ORIGIN = "https://secure.newegg.com";
export const NEWEGG_SAVE_PATH = "/payment/api/SaveCardEdit";
export const NEWEGG_PLACE_ORDER_PATH = "/shop/api/PlaceOrderApi";
const MAX_BODY = 65_536;
/** Page text scanned for the key; keeps CDP replies far below its 16 MiB message limit. */
export const NEWEGG_KEY_SOURCE_MAX = 2_000_000;
const MIN_RSA_BITS = 256;
const MAX_RSA_BITS = 4096;

export function rsaKeyBits(pem: string): number {
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === "rsa"
      ? (key.asymmetricKeyDetails?.modulusLength ?? 0)
      : 0;
  } catch {
    return 0;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseJsonObject(body: string): Record<string, unknown> | undefined {
  if (!body || body.length > MAX_BODY) return undefined;
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function normalizeSpkiPem(raw: string): string | undefined {
  const unescaped = raw.replace(/\\r\\n|\\n|\r\n/g, "\n").trim();
  const body = unescaped
    .replace(/^-----BEGIN PUBLIC KEY-----/, "")
    .replace(/-----END PUBLIC KEY-----$/, "")
    .replace(/\s+/g, "");
  if (
    body.length < 48 ||
    body.length > 3500 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(body)
  ) {
    return undefined;
  }
  const lines = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return "-----BEGIN PUBLIC KEY-----\n" + lines + "\n-----END PUBLIC KEY-----";
}

function decodeEscapes(source: string): string {
  return source
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\\//g, "/")
    .replace(/\\r\\n|\\n|\\r/g, "\n");
}

/** The candidate as a PEM only when it parses as an RSA SPKI key of a plausible size. */
function rsaSpkiPem(candidate: string): string | undefined {
  const pem = normalizeSpkiPem(candidate);
  if (!pem) return undefined;
  const bits = rsaKeyBits(pem);
  return bits >= MIN_RSA_BITS && bits <= MAX_RSA_BITS ? pem : undefined;
}

export function extractNeweggPublicKeyPem(raw: string): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const source = decodeEscapes(raw.slice(0, NEWEGG_KEY_SOURCE_MAX));
  // Pages carry look-alike fields: keep only real RSA keys. Two different
  // real keys are ambiguous, and encrypting to the wrong one loses the card.
  const found = new Set<string>();
  for (const pemMatch of source.matchAll(
    /-----BEGIN PUBLIC KEY-----[\s\S]{30,4000}?-----END PUBLIC KEY-----/g,
  )) {
    const pem = rsaSpkiPem(pemMatch[0]);
    if (pem) found.add(pem);
  }
  for (const field of source.matchAll(
    /(?<![\w$])["']?(?:public)?key["']?\s*[:=]\s*["']([^"']{48,4000})["']/gi,
  )) {
    const pem = rsaSpkiPem(field[1]);
    if (pem) found.add(pem);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

export function isNeweggSaveUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === NEWEGG_CARD_ORIGIN &&
      parsed.pathname === NEWEGG_SAVE_PATH
    );
  } catch {
    return false;
  }
}

/** A 200 alone doesn't prove the card saved: the body must report `Result: "Success"`. */
export function isNeweggSaveSuccess(
  url: string,
  response: { status: number; body: string },
): boolean {
  return (
    isNeweggSaveUrl(url) &&
    response.status === 200 &&
    parseJsonObject(response.body)?.Result === "Success"
  );
}

export function isNeweggSaveRequest(
  request: { method: string; url: string; resourceType?: string },
  body: string,
): boolean {
  if (
    request.method.toUpperCase() !== "POST" ||
    !["XHR", "Fetch"].includes(request.resourceType ?? "")
  )
    return false;
  if (!isNeweggSaveUrl(request.url)) return false;
  const data = parseJsonObject(body);
  if (!data || !isRecord(data.Billing) || !isRecord(data.CreditCard))
    return false;
  const card = data.CreditCard;
  return (
    typeof card.DoNotSave === "boolean" &&
    card.IsDefault === false &&
    !("TransactionNumber" in card) &&
    typeof card.ExpirationDate === "string" &&
    isNonEmptyString(card.CreditCardNumber2) &&
    isNonEmptyString(card.Cvv22) &&
    card.CreditCardNumber2 !== card.Cvv22
  );
}

export function isNeweggPlaceOrderWithCvv(
  request: { method: string; url: string; resourceType?: string },
  body: string,
): boolean {
  if (
    request.method.toUpperCase() !== "POST" ||
    !["XHR", "Fetch"].includes(request.resourceType ?? "")
  )
    return false;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return false;
  }
  if (
    parsedUrl.origin !== NEWEGG_CHECKOUT_ORIGIN ||
    parsedUrl.pathname !== NEWEGG_PLACE_ORDER_PATH
  )
    return false;
  const data = parseJsonObject(body);
  if (!data) return false;
  return isNonEmptyString(data.Cvv2);
}

export const neweggHandler: PspHandler = {
  profileId: NEWEGG_PROFILE_ID,
  async recognise(request, ports) {
    if (
      ports.profileRelayed?.(NEWEGG_PROFILE_ID) === true &&
      isNeweggPlaceOrderWithCvv(request, request.body)
    ) {
      return {
        environment: "live",
        forwardHeaders: "browser",
      };
    }
    if (!isNeweggSaveRequest(request, request.body)) return undefined;
    if (!request.frameId || !(await ports.frameInSession(request.frameId)))
      return undefined;
    const heldOrigin = await ports.placeholderOrigin(request.frameId);
    if (
      heldOrigin !== NEWEGG_CARD_ORIGIN &&
      heldOrigin !== NEWEGG_CHECKOUT_ORIGIN
    )
      return undefined;
    const publicKeyPem = await ports.readFramePublicKeyPem?.(request.frameId);
    return {
      environment: "live",
      origin: NEWEGG_CARD_ORIGIN,
      forwardHeaders: "browser",
      ...(publicKeyPem ? { newegg: { publicKeyPem } } : {}),
    };
  },
};
