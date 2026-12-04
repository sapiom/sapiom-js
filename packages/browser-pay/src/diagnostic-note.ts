import { createHash } from "node:crypto";
import { inspectBlockedPage, type BlockedPageKind } from "./blocked-page.js";

interface DiagnosticNote {
  kind: BlockedPageKind;
  origin: string;
  httpStatus: number | null;
  matchedMarkers: string[];
  title: string;
  textExcerpt: string;
  bytes: number;
  sha256: string;
}

function safeText(text: string): string {
  const redacted = text
    .replace(/[A-Za-z0-9+/=_%-]{16,}/g, "[long]")
    .replace(/\p{Nd}/gu, "#")
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .trim();
  let bytes = 0;
  let end = 0;
  for (const char of redacted) {
    bytes += Buffer.byteLength(char, "utf8");
    if (bytes > 2048) break;
    end += char.length;
  }
  return redacted.slice(0, end);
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
    title: safeText(match.title),
    textExcerpt: safeText(match.text),
    bytes: Buffer.byteLength(body),
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}
