import type { PspHandler } from "./psp-handler.js";

const HOSTS = {
  test: {
    token: "https://token-sandbox.dev.clover.com",
    checkout: "https://checkout.sandbox.dev.clover.com",
  },
  live: {
    token: "https://token.clover.com",
    checkout: "https://checkout.clover.com",
  },
} as const;

const path = "/v1/tokens";
export const cloverDestinations = Object.values(HOSTS).map(
  ({ token }) => token + path,
);

// The widget sends the request from its own INTERMEDIATE frame, not from the
// card-number frame that holds the placeholder, so the frame-held check other
// handlers use cannot apply. The first six and last four digits it sends in
// clear must be the placeholder's instead.
export const cloverHandler: PspHandler = {
  profileId: "clover",
  async recognise(request, ports) {
    const environment = (["test", "live"] as const).find(
      (mode) => request.url === HOSTS[mode].token + path,
    );
    const digits = request.placeholderDigits?.replace(/\D/g, "");
    if (
      !environment ||
      !digits ||
      request.method.toUpperCase() !== "POST" ||
      !["XHR", "Fetch"].includes(request.resourceType ?? "") ||
      request.body.length > 16384 ||
      !request.frameId ||
      !(await ports.frameInSession(request.frameId))
    )
      return undefined;
    let card: Record<string, unknown>;
    try {
      const value: unknown = JSON.parse(request.body);
      if (!value || typeof value !== "object" || Array.isArray(value))
        return undefined;
      const inner = (value as Record<string, unknown>).card;
      if (!inner || typeof inner !== "object" || Array.isArray(inner))
        return undefined;
      card = inner as Record<string, unknown>;
    } catch {
      return undefined;
    }
    if (
      typeof card.encrypted_pan !== "string" ||
      card.public_key_hash !== undefined ||
      card.first6 !== digits.slice(0, 6) ||
      card.last4 !== digits.slice(-4)
    )
      return undefined;
    return {
      environment,
      origin: HOSTS[environment].checkout,
      forwardHeaders: ["accept", "apikey", "content-type", "user-agent"],
    };
  },
};
