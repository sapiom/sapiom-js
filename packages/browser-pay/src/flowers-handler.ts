import type { PspHandler } from "./psp-handler.js";

const ORIGIN = "https://www.harryanddavid.com";

export const flowersHandler = {
  recognise(_body: string, _observed: Iterable<string>, url: string): boolean {
    try {
      const parsed = new URL(url);
      return (
        parsed.origin === ORIGIN &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash &&
        /^\/r\/api\/checkout\/v2\/cart\/[A-Za-z0-9_-]{1,128}\/submitcart$/.test(
          parsed.pathname,
        )
      );
    } catch {
      return false;
    }
  },
  send({ method, pageOrigin }: { method: string; pageOrigin: string }) {
    return method === "POST" && pageOrigin === ORIGIN
      ? { kind: "prepared" as const, profileId: "flowers-order" as const }
      : {
          kind: "refused" as const,
          reason: "destination_not_allowed" as const,
        };
  },
} satisfies PspHandler<{ method: string; pageOrigin: string }, unknown>;
