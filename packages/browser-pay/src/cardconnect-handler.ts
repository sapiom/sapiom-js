import type { PspHandler } from "./psp-handler.js";
type CardConnectMode = "test" | "live";

function cardConnectOrigin(
  mode: CardConnectMode | undefined,
  request: { method: string; url: string; resourceType?: string },
  body: string,
): string | undefined {
  if (!mode || !["test", "live"].includes(mode)) return undefined;
  const origin =
    mode === "test"
      ? "https://fts-uat.cardconnect.com"
      : "https://fts.cardconnect.com";
  if (
    request.method.toUpperCase() !== "POST" ||
    request.url !== origin + "/cardsecure/api/v1/ccn/tokenize" ||
    !["XHR", "Fetch"].includes(request.resourceType ?? "") ||
    body.length > 16384
  )
    return undefined;
  try {
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return undefined;
    const fields = value as Record<string, unknown>;
    if (
      fields.encryptionhandler !== "RSA_OAEP" ||
      fields.source !== "iToke" ||
      fields.unique !== false ||
      typeof fields.account !== "string" ||
      Buffer.from(fields.account, "base64").length < 256 ||
      Buffer.from(fields.account, "base64").toString("base64") !==
        fields.account
    )
      return undefined;
    return origin;
  } catch {
    return undefined;
  }
}

const cardConnectHeader = (name: string): boolean =>
  ["accept", "content-type", "origin", "referer", "user-agent"].includes(name);

export const cardConnectHandler: PspHandler = {
  profileId: "cardconnect",
  async recognise(request, ports) {
    const origin =
      cardConnectOrigin("test", request, request.body) ??
      cardConnectOrigin("live", request, request.body);
    if (
      !origin ||
      !request.frameId ||
      !(await ports.frameInSession(request.frameId))
    )
      return undefined;
    if ((await ports.placeholderOrigin(request.frameId)) !== origin)
      return undefined;
    return {
      environment:
        origin === "https://fts-uat.cardconnect.com" ? "test" : "live",
      origin,
      forwardHeaders: [
        "accept",
        "content-type",
        "origin",
        "referer",
        "user-agent",
      ].filter(cardConnectHeader),
    };
  },
};
