import { createHash } from "node:crypto";
import { inspectBlockedPage, type BlockedPageKind } from "./blocked-page.js";

interface DiagnosticNote {
  kind: BlockedPageKind;
  origin: string;
  httpStatus: number | null;
  matchedMarkers: string[];
  bytes: number;
  sha256: string;
}

export function createDiagnosticNote(
  body: string | Buffer,
  origin: string,
  httpStatus: number | null,
): DiagnosticNote | undefined {
  const html = typeof body === "string" ? body : body.toString("utf8");
  const match = inspectBlockedPage(html);
  if (!match) return undefined;
  return {
    kind: match.kind,
    origin,
    httpStatus,
    matchedMarkers: match.matchedMarkers,
    bytes: Buffer.byteLength(body),
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}
