import { legacyTokenizer } from "./capture/token.js";
export const cloverHandler = legacyTokenizer(
  "clover",
  "session-widget-lineage",
  "/v1/tokens",
  {
    test: "https://token-sandbox.dev.clover.com",
    live: "https://token.clover.com",
  },
);
