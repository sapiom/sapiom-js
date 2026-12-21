import { legacyTokenizer } from "./capture/token.js";
export const cardConnectHandler = legacyTokenizer(
  "cardconnect",
  "same-origin-placeholder",
  "/cardsecure/api/v1/ccn/tokenize",
  {
    test: "https://fts-uat.cardconnect.com",
    live: "https://fts.cardconnect.com",
  },
);
