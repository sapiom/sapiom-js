import type { CdpConnection } from "./cdp.js";
import { isRecord } from "./guards.js";

export const TYPED_BINDING = "__sapiomTyped";
export const HELD_PLACEHOLDER_ORIGIN =
  'typeof globalThis.__sapiomTypedHolds === "function" && globalThis.__sapiomTypedHolds() === true ? location.origin : null';
const ORIGIN_READ_TIMEOUT_MS = 2_000;

/** The only payload the watch script sends: a field's value never crosses CDP. */
export const TYPED_PAYLOAD = "typed";

/**
 * Runs in each document's watch world, beside the Adyen blob watcher. The
 * comparison with the placeholder number happens here, in the page, so a card
 * a person types in this browser stays in it. The binding is called once per
 * document, on the first field whose digits are the placeholder number's.
 *
 * Like the blob watcher, it takes the binding into the closure and removes it
 * from the world's global, so a second run in the same world does nothing.
 */
export function typedWatchScript(number: string): string {
  const config = JSON.stringify({
    binding: TYPED_BINDING,
    payload: TYPED_PAYLOAD,
    digits: number.replace(/\D/g, ""),
  });
  return `(() => {
  const config = ${config};
  const send = globalThis[config.binding];
  if (typeof send !== "function") return;
  try { delete globalThis[config.binding]; } catch {}
  let sent = false;
  const fields = new Set();
  globalThis.__sapiomTypedHolds = () => {
    for (const field of fields) {
      try {
        if (field.isConnected === true && typeof field.value === "string" && field.value.replace(/\\D/g, "") === config.digits) return true;
      } catch {}
    }
    return false;
  };
  const onValue = (event) => {
    try {
      // Inside an open shadow root the document sees the host as the target.
      const path = event.composedPath();
      const field = path.length > 0 ? path[0] : event.target;
      const value = field ? field.value : undefined;
      if (typeof value !== "string") return;
      if (value.replace(/\\D/g, "") !== config.digits) return;
      for (const kept of fields) if (kept.isConnected !== true) fields.delete(kept);
      if (fields.size < 8) fields.add(field);
      if (sent) return;
      sent = true;
      send(config.payload);
    } catch {}
  };
  document.addEventListener("input", onValue, true);
  document.addEventListener("change", onValue, true);
})();`;
}

/**
 * The origin of the document whose watch world called the binding. A CDP
 * target's URL is its root frame's, and a same-process child frame shares the
 * target, so the calling context is asked. The target's URL stands in when
 * the frame has no http(s) origin or is already gone.
 */
export async function typedFrameUrl(
  connection: CdpConnection,
  session: { sessionId: string; url: string },
  contextId: number,
): Promise<string> {
  // Read now: the target can navigate while the origin is being read.
  const targetUrl = session.url;
  const evaluated = await connection
    .send(
      "Runtime.evaluate",
      { expression: "location.origin", contextId, returnByValue: true },
      session.sessionId,
      ORIGIN_READ_TIMEOUT_MS,
    )
    .catch(() => null);
  const origin =
    isRecord(evaluated) && isRecord(evaluated.result)
      ? evaluated.result.value
      : undefined;
  return typeof origin === "string" && /^https?:\/\//.test(origin)
    ? origin
    : targetUrl;
}

export async function placeholderHeldOrigin(
  connection: CdpConnection,
  sessionId: string,
  contextId: number,
): Promise<string | undefined> {
  const response = await connection
    .send(
      "Runtime.evaluate",
      { expression: HELD_PLACEHOLDER_ORIGIN, contextId, returnByValue: true },
      sessionId,
      ORIGIN_READ_TIMEOUT_MS,
    )
    .catch(() => null);
  const value =
    isRecord(response) && isRecord(response.result)
      ? response.result.value
      : undefined;
  return typeof value === "string" ? value : undefined;
}
