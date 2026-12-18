import { redactHeld, textHoldsPlaceholderNumber } from "./detect.js";

export function eventUrl(value: string, number: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "";
  }
  const origin = parsed.origin !== "null" ? parsed.origin : parsed.protocol;
  const redacted = redactHeld(origin, number);
  // Fail closed if masking ever leaves a held number behind.
  return textHoldsPlaceholderNumber(redacted, number) ? "" : redacted;
}

export function inflightKey(sessionId: string, requestId: string): string {
  return `${sessionId}\n${requestId}`;
}
