import type { PspHandler } from "./psp-handler.js";

export const WIX_TOKENIZE_URL =
  "https://cashier-pci.wixapps.net/_api/payment-gateway-web/tokenize/v2/tokens";
export const WIX_DETAILS_PATH =
  "/_api/payment-services-web/payments/v2/payment-details";

export const wixHandler: PspHandler = {
  profileId: "wix",
  async recognise(request, ports) {
    // Unselected callers retain their existing plaintext/generic route.
    if (ports.profileSelected?.("wix", "live") !== true) return undefined;
    if (
      request.method.toUpperCase() !== "POST" ||
      !["XHR", "Fetch"].includes(request.resourceType ?? "") ||
      request.body.length > 65536
    )
      return undefined;
    const url = new URL(request.url);
    const initial = url.href === WIX_TOKENIZE_URL;
    const continuation =
      url.protocol === "https:" &&
      url.pathname === WIX_DETAILS_PATH &&
      !url.search &&
      !url.hash &&
      ports.profileRelayed?.("wix") === true;
    if (!initial && !continuation) return undefined;
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(request.body);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return undefined;
      body = parsed as Record<string, unknown>;
    } catch {
      return undefined;
    }
    if (initial) {
      const card = body.creditCard as Record<string, unknown> | undefined;
      if (
        typeof card?.number !== "string" ||
        !request.placeholderDigits ||
        card.number.replace(/[\s-]/g, "") !==
          request.placeholderDigits.replace(/[\s-]/g, "")
      )
        return undefined;
    }
    // The backend binds tokens and exact merchant origin to the sealed initial response.
    // Hold malformed continuations too: they must not escape after an owned tokenization.
    return { environment: "live", forwardHeaders: "request" };
  },
};
