/**
 * `capabilityCall` — the single routed-call seam every capability that lives on
 * the Capability Router goes through (SAP-1116). It is the SDK-side anti-drift
 * foundation: one place builds `POST /v1/capabilities/<id>`, one place resolves the
 * Core base URL, one place sends the credential header, one place maps a non-2xx to
 * a typed error. A NEW routed verb is then ~5 lines (build request DTO → call →
 * map response DTO) and *cannot* diverge on transport, auth, or error handling.
 *
 *   const res = await capabilityCall<ScrapeResponse>("web.scrape", { url }, {
 *     transport, makeError: (m, s, b) => new SearchHttpError(m, s, b),
 *     errorPrefix: "Failed to scrape",
 *   });
 *
 * Delivery is selected here before I/O. Adopted memory/resource verbs supply
 * their existing gateway call as `legacyCall`; execution mode submits and waits
 * through Core. Native lifecycle methods keep their existing gateway protocols.
 * The eligibility inventory and authoring steps are in ../executions/README.md.
 */
import { ensureOk } from "./errors.js";
import { Transport, defaultTransport } from "./index.js";
import { ExecutionClient } from "../executions/client.js";
import {
  ExecutionFailedError,
  ExecutionHttpError,
} from "../executions/errors.js";
import { executionDeliveryEligible } from "./execution-delivery.js";

/**
 * The single Core base URL, resolved at CALL TIME — never frozen in a module-level
 * const. Freezing the base URL at import is the SAP-1107 prod-escape 401 root cause:
 * an in-process workflow step that imported a capability before the runtime set the
 * env kept a stale (often prod) URL forever. Reading it per call means routed caps
 * always honor the current client/runtime config, so that 401 class is structurally
 * gone for routed caps even locally.
 *
 * Mirrors `@sapiom/core`'s base-URL convention (`SAPIOM_BASE_URL` → `SAPIOM_API_URL`
 * → the production default). There is no per-capability URL knob: one Core base URL
 * re-homes every routed verb at once, so nothing silently escapes to a stale host.
 */
export function resolveCoreBaseUrl(baseUrl?: string): string {
  const url =
    baseUrl ??
    process.env.SAPIOM_BASE_URL ??
    process.env.SAPIOM_API_URL ??
    "https://api.sapiom.ai";
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end--;
  return url.slice(0, end);
}

/** Options for {@link capabilityCall}. */
export interface CapabilityCallOptions<Res = unknown> {
  /** Existing gateway call, selected only before I/O in legacy mode. Never an error fallback. */
  legacyCall?: () => Promise<Res>;
  /** Transport carrying the tenant credential. Defaults to the ambient transport. */
  transport?: Transport;
  /**
   * Override the Core base URL. Defaults to {@link resolveCoreBaseUrl} evaluated at
   * call time — the seam tests pin and the only place a routed verb's host is set.
   */
  baseUrl?: string;
  /**
   * Build the capability-specific typed error to throw on a non-2xx response. Each
   * capability namespace passes its own (`SearchHttpError`, `ContentGenerationHttpError`,
   * …) so the public error surface stays unchanged; the call/parse path is shared.
   */
  makeError: (message: string, status: number, body: unknown) => Error;
  /** Human-readable prefix for the thrown error's message. */
  errorPrefix: string;
  /**
   * Extra request headers to merge in (after `content-type`, so they can't drop it).
   * The async-dispatch verbs use this to forward the engine's `x-sapiom-workflow-token`
   * so the service can resume a paused workflow step on completion — a header, not a
   * body field, so author-supplied request fields can't clobber it.
   */
  headers?: Record<string, string>;
  /** Aborts the routed request. Not applied to execution delivery or `legacyCall`. */
  signal?: AbortSignal;
}

/**
 * Send a routed capability request: `POST <core>/v1/capabilities/<id>` with the
 * tenant credential on `x-api-key` (the header the `/v1` controller guard reads —
 * NOT the gateway-direct `x-sapiom-api-key`, which would silently 401 here), the
 * request DTO as a JSON body, and the parsed JSON response DTO returned. A non-2xx
 * throws the capability's typed error (parsed JSON body when possible, else raw text).
 */
export async function capabilityCall<Res>(
  id: string,
  req: Record<string, unknown>,
  opts: CapabilityCallOptions<Res>,
): Promise<Res> {
  const transport = opts.transport ?? defaultTransport();
  const baseUrl = resolveCoreBaseUrl(opts.baseUrl ?? transport.coreBaseUrl);
  // Snapshot mode/origin/key once. No error path switches transport after acceptance ambiguity.
  if (
    transport.capabilityDelivery === "executions" &&
    executionDeliveryEligible(id)
  ) {
    const executions = new ExecutionClient(transport);
    const submission = executions.prepare(id, req, { baseUrl });
    try {
      const handle = await executions.submit(submission, {
        baseUrl,
        headers: opts.headers,
      });
      return await executions.wait<Res>(handle, { baseUrl });
    } catch (error) {
      if (
        error instanceof ExecutionFailedError ||
        error instanceof ExecutionHttpError
      ) {
        throw Object.assign(
          opts.makeError(
            `${opts.errorPrefix}: ${error.message}`,
            error.status,
            error.body,
          ),
          {
            executionId: error.executionId,
            submissionKey: error.submissionKey,
          },
        );
      }
      throw error;
    }
  }

  if (opts.legacyCall) return opts.legacyCall();

  const res = await transport.fetch(
    `${baseUrl}/v1/capabilities/${id}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...opts.headers },
      body: JSON.stringify(req),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    },
    { authHeader: "x-api-key" },
  );

  await ensureOk(res, opts.errorPrefix, ({ message, status, body }) =>
    opts.makeError(message, status, body),
  );

  return (await res.json()) as Res;
}
