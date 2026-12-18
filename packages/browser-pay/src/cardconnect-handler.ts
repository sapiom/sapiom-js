import { legacyTokenization } from "./capture-plan.js";

function selector(environment: "test" | "live", origin: string) {
  return {
    profileId: "cardconnect",
    environment,
    url: origin + "/cardsecure/api/v1/ccn/tokenize",
    origin,
    headers: ["accept", "content-type", "origin", "referer", "user-agent"],
    proof: "typed_frame",
    encryptedField: "account",
    equals: { encryptionhandler: "RSA_OAEP", source: "iToke", unique: false },
  };
}

export const cardConnectHandler = legacyTokenization(
  selector("test", "https://fts-uat.cardconnect.com"),
  selector("live", "https://fts.cardconnect.com"),
);
