import { isRecord } from "../guards.js";
import type { HeldRequest, PspHandler, Recognised } from "../psp-handler.js";
import { matchesToken, type TokenRule } from "./match.js";

function tokenEvidence(
  rule: TokenRule,
  request: HeldRequest,
): Recognised | undefined {
  const { environment } = rule;
  let fields: unknown;
  try {
    fields = JSON.parse(request.body);
  } catch {
    return;
  }
  if (!isRecord(fields)) return;
  if (rule.frame === "same-origin-placeholder") {
    if (
      fields.encryptionhandler !== "RSA_OAEP" ||
      fields.source !== "iToke" ||
      fields.unique !== false ||
      typeof fields.account !== "string"
    )
      return;
    const account = Buffer.from(fields.account, "base64");
    if (account.length < 256 || account.toString("base64") !== fields.account)
      return;
    return {
      environment,
      origin: rule.origin,
      forwardHeaders: [
        "accept",
        "content-type",
        "origin",
        "referer",
        "user-agent",
      ],
    };
  }
  // The widget submits from an intermediate frame, not the watched number field.
  const digits = request.placeholderDigits?.replace(/\D/g, "");
  const { card } = fields;
  if (
    !rule.widgetOrigin ||
    !digits ||
    !isRecord(card) ||
    typeof card.encrypted_pan !== "string" ||
    card.public_key_hash !== undefined ||
    card.first6 !== digits.slice(0, 6) ||
    card.last4 !== digits.slice(-4)
  )
    return;
  return {
    environment,
    origin: rule.widgetOrigin,
    forwardHeaders: rule.forwardApiKey
      ? ["accept", "apikey", "content-type", "user-agent"]
      : ["accept", "content-type", "user-agent"],
  };
}

export class UnprovenTokenRequest extends Error {}

export function tokenHandler(rule: TokenRule, enrolled: boolean): PspHandler {
  return {
    profileId: rule.profileId,
    async recognise(request, ports) {
      if (
        (enrolled ? request.url.split(/[?#]/, 1)[0] : request.url) !==
          rule.origin + rule.path ||
        request.method.toUpperCase() !== "POST"
      )
        return;
      const { frameId, contentType } = request;
      const mediaType =
        !enrolled ||
        /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(
          contentType?.trim() ?? "",
        )
          ? "application/json"
          : "";
      if (
        frameId &&
        matchesToken(rule, {
          url: request.url,
          method: enrolled ? request.method : request.method.toUpperCase(),
          frameId,
          mediaType,
        }) &&
        ["XHR", "Fetch"].includes(request.resourceType ?? "") &&
        request.body.length <= 16384 &&
        (!enrolled || Buffer.byteLength(request.body) <= 16384)
      ) {
        const evidence = tokenEvidence(rule, request);
        if (
          evidence &&
          (await ports.frameInSession(frameId)) &&
          (rule.frame === "same-origin-placeholder"
            ? (await ports.placeholderOrigin(frameId)) === rule.origin
            : !enrolled ||
              (await ports.widgetOrigin?.(frameId)) === evidence.origin)
        )
          return evidence;
      }
      // An enrolled token POST without proof cannot fall through to generic relay.
      if (enrolled) throw new UnprovenTokenRequest();
      return;
    },
  };
}

// Non-enrolled callers keep the previously released destinations and opt-in checks.
export function legacyTokenizer(
  profileId: string,
  frame: TokenRule["frame"],
  path: string,
  origins: Record<"test" | "live", string>,
  widgetOrigins?: Record<"test" | "live", string>,
): PspHandler & { destinations: readonly string[] } {
  const handlers = (["test", "live"] as const).map((environment) =>
    tokenHandler(
      {
        profileId,
        frame,
        path,
        environment,
        origin: origins[environment],
        ...(widgetOrigins
          ? {
              widgetOrigin: widgetOrigins[environment],
              forwardApiKey: true,
            }
          : {}),
      },
      false,
    ),
  );
  return {
    profileId,
    destinations: Object.values(origins).map((origin) => origin + path),
    async recognise(request, ports) {
      return (
        (await handlers[0].recognise(request, ports)) ??
        handlers[1].recognise(request, ports)
      );
    },
  };
}
