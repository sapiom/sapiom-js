import { cardConnectHandler } from "./cardconnect-handler.js";
import { cloverHandler } from "./clover-handler.js";
import { wixHandler } from "./wix-handler.js";
import { CardShapedMetadata } from "./psp-handler.js";
import type {
  HandlerPorts,
  HeldRequest,
  PspHandler,
  Recognised,
} from "./psp-handler.js";

import { worldpayEprotectHandler } from "./worldpay-eprotect-handler.js";

export const PSP_HANDLERS: readonly PspHandler[] = [
  cardConnectHandler,
  cloverHandler,
  wixHandler,
  worldpayEprotectHandler,
];
export function isPspCandidateUrl(value: string): boolean {
  return PSP_HANDLERS.some((handler) => {
    try {
      return handler.candidateUrl?.(value) === true;
    } catch {
      return true;
    }
  });
}
export type HandlerMatch =
  | { kind: "none" }
  | { kind: "refused"; reason?: "card_shaped_metadata" }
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
    } catch (error) {
      if (error instanceof CardShapedMetadata)
        return { kind: "refused", reason: "card_shaped_metadata" };
      return { kind: "refused" };
    }
  }
  return match ?? { kind: "none" };
}
