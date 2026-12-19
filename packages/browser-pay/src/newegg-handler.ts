import type { PspHandler } from "./psp-handler.js";

export const NEWEGG_PROFILE_ID = "newegg";
export const NEWEGG_CARD_ORIGIN = "https://pmtcards.newegg.com";
export const NEWEGG_CHECKOUT_ORIGIN = "https://secure.newegg.com";
export const NEWEGG_SAVE_PATH = "/payment/api/SaveCardEdit";
export const NEWEGG_PLACE_ORDER_PATH = "/shop/api/PlaceOrderApi";
const MAX_BODY = 65_536;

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
  if (body.length < 48 || body.length > 3500 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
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

export function extractNeweggPublicKeyPem(raw: string): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const source = decodeEscapes(raw);
  const pemMatch = source.match(/-----BEGIN PUBLIC KEY-----[\s\S]{30,4000}?-----END PUBLIC KEY-----/);
  if (pemMatch) {
    const normalized = normalizeSpkiPem(pemMatch[0]);
    if (normalized) return normalized;
  }
  for (const field of source.matchAll(
    /(?<![\w$])["']?(?:public)?key["']?\s*[:=]\s*["']([^"']{48,4000})["']/gi,
  )) {
    const normalized = normalizeSpkiPem(field[1]);
    if (normalized) return normalized;
  }
  return undefined;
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
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return false;
  }
  if (
    parsedUrl.origin !== NEWEGG_CARD_ORIGIN ||
    parsedUrl.pathname !== NEWEGG_SAVE_PATH
  )
    return false;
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
