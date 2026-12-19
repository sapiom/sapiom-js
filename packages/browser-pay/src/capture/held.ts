import type { HandlerPorts } from "../psp-handler.js";
import { observeCapture } from "./match.js";

export interface CheckoutCapture {
  readonly plan: unknown;
  readonly checkoutId: string;
  readonly merchantOrigin: string;
  readonly mode: "test";
}

interface Held {
  pageOrigin: string;
  injectionRef: string;
  frameId?: string;
  resourceType?: string;
  url: string;
  method: string;
  contentType: string;
  body: string;
}

// Only narrow an already-held placeholder. An SDK rule cannot introduce a
// destination, claim encrypted traffic or assign a processor profile.
export async function heldRule(
  capture: CheckoutCapture,
  held: Held,
  ports: Pick<HandlerPorts, "frameInSession" | "placeholderOrigin">,
): Promise<string | undefined> {
  const { frameId, pageOrigin } = held;
  if (
    !capture ||
    !frameId ||
    pageOrigin !== capture.merchantOrigin ||
    !held.url.startsWith(pageOrigin + "/") ||
    !["XHR", "Fetch"].includes(held.resourceType ?? "") ||
    !/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/i.test(
      held.contentType.trim(),
    )
  )
    return undefined;
  try {
    const doc: unknown = JSON.parse(held.body);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return undefined;
    if (
      !(await ports.frameInSession(frameId)) ||
      (await ports.placeholderOrigin(frameId)) !== pageOrigin
    )
      return undefined;
    const observation = observeCapture(
      capture.plan,
      {
        checkoutId: capture.checkoutId,
        revision: held.injectionRef,
        merchantOrigin: pageOrigin,
        mode: capture.mode,
        boundFrameId: frameId,
      },
      {
        url: held.url,
        method: held.method,
        frameId,
        mediaType: "application/json",
      },
      Date.now(),
    );
    return observation.kind === "candidate" ? observation.ruleId : undefined;
  } catch {
    return undefined;
  }
}
