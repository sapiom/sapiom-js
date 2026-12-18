import { legacyTokenization } from "./capture-plan.js";

function selector(environment: "test" | "live", token: string, origin: string) {
  return {
    profileId: "clover",
    environment,
    url: token + "/v1/tokens",
    origin,
    headers: ["accept", "apikey", "content-type", "user-agent"],
    proof: "number_parts",
    container: "card",
    encryptedField: "encrypted_pan",
    absent: "public_key_hash",
    firstSix: "first6",
    lastFour: "last4",
  };
}

export const cloverHandler = legacyTokenization(
  selector(
    "test",
    "https://token-sandbox.dev.clover.com",
    "https://checkout.sandbox.dev.clover.com",
  ),
  selector("live", "https://token.clover.com", "https://checkout.clover.com"),
);
