import type { HeldRequest, PspHandler } from "../psp-handler.js";
import { matchesFields } from "./fields.js";
import { readFields, targets } from "./request.js";
import type { TokenRule } from "./match.js";

function tokenEvidence(rule: TokenRule, request: HeldRequest): boolean {
  if (
    request.resourceType !== "XHR" &&
    request.resourceType !== "Fetch" &&
    !(rule.shape.method === "GET" && request.resourceType === "Script")
  )
    return false;
  const read = readFields(rule, rule.shape, request);
  return !!read && matchesFields(read, rule.checks, request.placeholderDigits);
}

export class UnprovenTokenRequest extends Error {}

export function tokenHandler(rule: TokenRule): PspHandler {
  return {
    profileId: rule.profileId,
    async recognise(request, ports) {
      if (!targets(rule, request)) return;
      const { frameId } = request;
      if (frameId && tokenEvidence(rule, request)) {
        // The interceptor checks the top page and successful save before dispatch.
        if (rule.source.kind === "after")
          return {
            environment: rule.environment,
            forwardHeaders: rule.headers,
          };
        // A watched placeholder can be on the store page itself. Widgets require an embedded frame.
        const origin =
          rule.source.kind === "placeholder"
            ? await ports.placeholderOrigin(frameId)
            : (await ports.frameInSession(frameId)) &&
              (await ports.widgetOrigin?.(frameId));
        if (origin === rule.source.origin)
          return {
            environment: rule.environment,
            origin,
            forwardHeaders: rule.headers,
          };
      }
      // A targeted request without proof must not reach generic relay or direct continuation.
      throw new UnprovenTokenRequest();
    },
  };
}
