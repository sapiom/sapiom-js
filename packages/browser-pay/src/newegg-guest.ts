import { isRecord } from "./guards.js";

export const NEWEGG_CARD_ORIGIN = "https://pmtcards.newegg.com";
export const NEWEGG_CHECKOUT = "https://secure.newegg.com/shop/checkout";
export const NEWEGG_PROFILE = "newegg-guest";
const save = NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit";

// The client can return a shorter encoded block after its retry loop.
// These are shape checks for a refusal, never proof of a trusted recipient.
function ciphertext(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 40 &&
    value.length <= 1024 &&
    Buffer.from(value, "base64").toString("base64") === value
  );
}

// The guest page encrypts the number and security code
// separately before sending the signed guest save. Recognition is broader than admission.
export function isNeweggGuestSave(
  request: { url: string; method: string; resourceType?: string },
  body: string,
): boolean {
  if (
    request.method !== "POST" ||
    (request.url !== save && !request.url.startsWith(save + "?")) ||
    (request.resourceType !== "XHR" && request.resourceType !== "Fetch")
  )
    return false;
  try {
    const data: unknown = JSON.parse(body);
    if (
      !isRecord(data) ||
      !isRecord(data.Billing) ||
      !isRecord(data.CreditCard)
    )
      return false;
    const card = data.CreditCard;
    return (
      // Guest checkout hides the save checkbox but still serializes its
      // inverse. Either boolean is possible on a new card.
      typeof card.DoNotSave === "boolean" &&
      card.IsDefault === false &&
      !("TransactionNumber" in card) &&
      typeof card.ExpirationDate === "string" &&
      ciphertext(card.CreditCardNumber2) &&
      ciphertext(card.Cvv22)
    );
  } catch {
    return false;
  }
}

// The browser can narrow a candidate, never authorize a recipient. The relay
// independently verifies the checkout and key before it touches a credential.
export function eligibleGuestSave(url: string, body: string): boolean {
  if (url !== save || body.length > 65536) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!isRecord(parsed) || !isRecord(parsed.CreditCard)) return false;
    const card = parsed.CreditCard;
    const size = (value: unknown) =>
      ciphertext(value) ? Buffer.from(value, "base64").length : 0;
    const bytes = size(card.CreditCardNumber2);
    return (
      card.DoNotSave === true &&
      bytes >= 256 &&
      bytes <= 512 &&
      size(card.Cvv22) === bytes &&
      card.CreditCardNumber2 !== card.Cvv22
    );
  } catch {
    return false;
  }
}
