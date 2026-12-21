import { cardConnectHandler } from "./cardconnect-handler.js";
import { cloverHandler } from "./clover-handler.js";
import { wixHandler } from "./wix-handler.js";
import type {
  HandlerPorts,
  HeldRequest,
  PspHandler,
  Recognised,
} from "./psp-handler.js";

export const UNMIGRATED_HANDLERS: readonly PspHandler[] = [wixHandler];
// Only callers outside public enrollment use the released local selectors.
export const PSP_HANDLERS: readonly PspHandler[] = [
  cardConnectHandler,
  cloverHandler,
  ...UNMIGRATED_HANDLERS,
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
