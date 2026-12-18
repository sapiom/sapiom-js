import { cardConnectHandler } from "./cardconnect-handler.js";
import { cloverHandler } from "./clover-handler.js";
import { wixHandler } from "./wix-handler.js";
import type {
  HandlerPorts,
  HeldRequest,
  PspHandler,
  Recognised,
} from "./psp-handler.js";

export const PSP_HANDLERS: readonly PspHandler[] = [
  cardConnectHandler,
  cloverHandler,
  wixHandler,
];
export type HandlerMatch =
  | { kind: "none" }
  | { kind: "refused" }
  | { kind: "matched"; profileId: string; recognised: Recognised };

export async function recognisePsp(
  request: HeldRequest,
  ports: HandlerPorts,
  handlers: readonly PspHandler[] = PSP_HANDLERS,
): Promise<HandlerMatch> {
  let match: Extract<HandlerMatch, { kind: "matched" }> | undefined;
  for (const handler of handlers) {
    try {
      const recognised = await handler.recognise(request, ports);
      if (!recognised) continue;
      if (
        match ||
        !handler.profileId.trim() ||
        !["test", "live"].includes(recognised.environment)
      )
        return { kind: "refused" };
      match = { kind: "matched", profileId: handler.profileId, recognised };
    } catch {
      return { kind: "refused" };
    }
  }
  return match ?? { kind: "none" };
}

export async function recogniseCapture(
  request: HeldRequest,
  ports: HandlerPorts,
  planned: readonly PspHandler[],
): Promise<HandlerMatch & { planned?: true }> {
  if (!planned.length) return recognisePsp(request, ports);
  const match = await recognisePsp(request, ports, planned);
  if (match.kind !== "matched") {
    // A known placeholder outside the plan must still hit the legacy refusal guard.
    return match.kind === "refused" ? match : recognisePsp(request, ports);
  }
  const others = PSP_HANDLERS.filter(
    (handler) => handler.profileId !== match.profileId,
  );
  const other = await recognisePsp(request, ports, others);
  return other.kind === "none"
    ? { ...match, planned: true }
    : { kind: "refused" };
}
