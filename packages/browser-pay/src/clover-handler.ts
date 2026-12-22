import {
  cloverTokenOrigins,
  cloverTokenPath,
  cloverWidgetOrigins,
} from "./capture/legacy-clover.js";
import { legacyTokenizer } from "./capture/token.js";
export const cloverHandler = legacyTokenizer(
  "clover",
  "session-widget-lineage",
  cloverTokenPath,
  cloverTokenOrigins,
  cloverWidgetOrigins,
);
