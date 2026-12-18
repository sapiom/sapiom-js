import { isRecord } from "./guards.js";

export const NEWEGG_CARD_ORIGIN = "https://pmtcards.newegg.com";
const save = NEWEGG_CARD_ORIGIN + "/payment/api/SaveCardEdit";

// The client can return a shorter encoded block after its retry loop.
// These are shape checks for a refusal, never proof of a trusted recipient.
function ciphertext(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length >= 40 &&
    value.length <= 1024 &&
    Buffer.from(value, "base64").toString("base64") === value
  );
}

// The guest page encrypts the number and security code
// separately before sending the signed guest save. Never select a relay profile.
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
