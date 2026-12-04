import {
  assertCredentialMayTravel,
  credentialFetch,
  resolveCredentialPolicy,
  type CredentialPolicy,
} from "@sapiom/analytics-core/credential";

import {
  adyenResultRefusal,
  parseAdyenResultResponse,
  parseRelayResponse,
  type AdyenResultRequest,
  type AdyenResultResponse,
  type RelayRequest,
  type RelayResponse,
} from "./contract.js";

export interface RelayCallOptions {
  signal?: AbortSignal;
}

export interface PaymentRelay {
  relay(
    request: RelayRequest,
    options?: RelayCallOptions,
  ): Promise<RelayResponse>;
  /**
   * Tells the backend Adyen's final answer after 3-D Secure when the page
   * sent its details through the merchant's own server, out of the relay's
   * sight. A relay without this method reports nothing.
   */
  adyenResult?(
    request: AdyenResultRequest,
    options?: RelayCallOptions,
  ): Promise<AdyenResultResponse>;
}

export interface HttpRelayOptions {
  baseUrl: string;
  apiKey?: string;
  transactionId: string;
  fetchImpl?: typeof fetch;
}

export class RelayTimeoutError extends Error {
  constructor() {
    super("Payment relay timed out");
    this.name = "RelayTimeoutError";
  }
}

export function isRelayTimeout(error: unknown): boolean {
  return error instanceof RelayTimeoutError || isAbortError(error);
}

const ROUTER_STATUS = new Set([502, 503, 504]);

export class RelayHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, code?: string) {
    super(`Payment relay failed (HTTP ${status})`);
    this.name = "RelayHttpError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

export class RelayTransportError extends Error {
  constructor() {
    super("Payment relay failed");
    this.name = "RelayTransportError";
  }
}

export function isRetryableRelayError(error: unknown): boolean {
  if (isRelayTimeout(error)) return true;
  if (error instanceof RelayTransportError) return true;
  return error instanceof RelayHttpError && ROUTER_STATUS.has(error.status);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

function assertBaseUrl(baseUrl: string, policy: CredentialPolicy): void {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Payment relay baseUrl must be a valid URL");
  }
  if (
    baseUrl.includes("#") ||
    baseUrl.includes("?") ||
    url.hash ||
    url.search
  ) {
    throw new Error(
      "Payment relay baseUrl must not contain a query or fragment",
    );
  }
  // Refuse at construction, not on the first payment.
  assertCredentialMayTravel(url, policy);
}

function requireHttpOptions(options: HttpRelayOptions): {
  baseUrl: string;
  apiKey: string;
  transactionId: string;
  fetchImpl: typeof fetch;
  policy: CredentialPolicy;
} {
  if (!options || typeof options.baseUrl !== "string" || !options.baseUrl) {
    throw new Error("Payment relay baseUrl is required");
  }
  const policy = resolveCredentialPolicy(undefined, {
    label: "@sapiom/browser-pay",
  });
  assertBaseUrl(options.baseUrl, policy);
  if (!options.transactionId) {
    throw new Error("Payment relay transactionId is required");
  }
  const apiKey = options.apiKey ?? process.env.SAPIOM_API_KEY;
  if (!apiKey) {
    throw new Error(
      "SAPIOM_API_KEY is required for the payment relay HTTP client",
    );
  }
  return {
    baseUrl: options.baseUrl.replace(/\/$/, ""),
    apiKey,
    transactionId: options.transactionId,
    fetchImpl: options.fetchImpl ?? fetch,
    policy,
  };
}

function transportError(error: unknown, signal?: AbortSignal): Error {
  if (error instanceof RelayTimeoutError) return error;
  if (signal?.aborted || isAbortError(error)) return new RelayTimeoutError();
  return new RelayTransportError();
}

async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

type HttpConfig = ReturnType<typeof requireHttpOptions>;

/**
 * POSTs JSON under the transaction path and returns the 2xx body
 * text. With `readErrorBody`, a non-2xx, non-redirect body is returned too.
 */
async function postTransaction(
  config: HttpConfig,
  path: string,
  payload: unknown,
  signal: AbortSignal | undefined,
  readErrorBody = false,
  redirectError?: (status: number) => Error,
): Promise<{ status: number; text: string }> {
  const url = `${config.baseUrl}/v1/transactions/${encodeURIComponent(config.transactionId)}/${path}`;
  let response: Response;
  try {
    response = await credentialFetch(
      config.fetchImpl,
      url,
      {
        method: "POST",
        redirect: "manual",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        signal,
      },
      { header: "x-api-key", value: config.apiKey },
      config.policy,
    );
  } catch (error) {
    throw transportError(error, signal);
  }
  const redirect = response.status >= 300 && response.status < 400;
  const ok = response.status >= 200 && response.status < 300;
  if (redirect || (!ok && !readErrorBody)) {
    await discardBody(response);
    if (redirect) {
      throw (
        redirectError?.(response.status) ??
        new Error("Payment relay refused a redirect")
      );
    }
    throw new RelayHttpError(response.status);
  }
  try {
    return { status: response.status, text: await response.text() };
  } catch (error) {
    throw transportError(error, signal);
  }
}

export function httpPaymentRelay(options: HttpRelayOptions): PaymentRelay {
  const config = requireHttpOptions(options);
  return {
    async relay(request, call) {
      const { status, text } = await postTransaction(
        config,
        "payment/relay",
        request,
        call?.signal,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      if (parsed !== undefined) {
        try {
          return parseRelayResponse(parsed);
        } catch {
          // The thrown error must not include the response text.
        }
      }
      throw new Error(`Payment relay failed (HTTP ${status})`);
    },
    async adyenResult(request, call) {
      const { status, text } = await postTransaction(
        config,
        "payment/adyen/result",
        {
          injectionRef: request.injectionRef,
          resultCode: request.resultCode,
          ...(request.pspReference !== undefined
            ? { pspReference: request.pspReference }
            : {}),
        },
        call?.signal,
        true,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // The thrown error must not include the response text.
      }
      if (status < 200 || status >= 300) {
        const refusal = adyenResultRefusal(status, parsed);
        if (refusal) return refusal;
        throw new RelayHttpError(status);
      }
      return parseAdyenResultResponse(parsed);
    },
  };
}

type OrderReportRequest =
  | { outcome: "placed"; merchantOrderRef: string }
  | { outcome: "not_placed"; merchantOrderRef?: string };

export type ReportOrderResult =
  | { outcome: "placed"; merchantOrderRef: string; reportedAt: string }
  | {
      outcome: "not_placed";
      merchantOrderRef: string | null;
      reportedAt: string;
    };

export type ReportOrderOptions = HttpRelayOptions &
  RelayCallOptions &
  OrderReportRequest;

function isOrderReport(value: unknown): value is OrderReportRequest {
  if (typeof value !== "object" || value === null) return false;
  const { outcome, merchantOrderRef } = value as Record<string, unknown>;
  if (outcome !== "placed" && outcome !== "not_placed") return false;
  if (merchantOrderRef !== undefined && typeof merchantOrderRef !== "string") {
    return false;
  }
  return (
    outcome === "not_placed" ||
    (typeof merchantOrderRef === "string" && merchantOrderRef.trim() !== "")
  );
}

/** Reports a known merchant order outcome. Pass a signal to bound the call. */
export async function reportOrder(
  options: ReportOrderOptions,
): Promise<ReportOrderResult> {
  if (!isOrderReport(options)) {
    throw new TypeError(
      "Order report requires placed with a non-empty merchantOrderRef, or not_placed",
    );
  }
  const config = requireHttpOptions(options);
  const { status, text } = await postTransaction(
    config,
    "order",
    {
      outcome: options.outcome,
      ...(options.merchantOrderRef !== undefined
        ? { merchantOrderRef: options.merchantOrderRef }
        : {}),
    },
    options.signal,
    true,
    (status) => new RelayHttpError(status, "unrecognized"),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Response text can contain credentials and must not reach errors.
  }
  if (status !== 200) {
    const code =
      typeof parsed === "object" && parsed !== null && "code" in parsed
        ? parsed.code
        : undefined;
    throw new RelayHttpError(
      status,
      typeof code === "string" &&
        code.length <= 48 &&
        (/^[a-z]+(_[a-z]+)*$/.test(code) || /^[A-Z]+(_[A-Z]+)*$/.test(code))
        ? code.toLowerCase()
        : "unrecognized",
    );
  }
  const order =
    typeof parsed === "object" && parsed !== null && "order" in parsed
      ? parsed.order
      : undefined;
  if (typeof order !== "object" || order === null) {
    throw new TypeError("Order report returned an invalid response");
  }
  const { outcome, merchantOrderRef, reportedAt } = order as Record<
    string,
    unknown
  >;
  if (
    typeof reportedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      reportedAt,
    ) ||
    !Number.isFinite(Date.parse(reportedAt))
  ) {
    throw new TypeError("Order report returned an invalid response");
  }
  if (
    outcome === "placed" &&
    typeof merchantOrderRef === "string" &&
    merchantOrderRef.trim() !== ""
  ) {
    return { outcome, merchantOrderRef, reportedAt };
  }
  if (
    outcome === "not_placed" &&
    (typeof merchantOrderRef === "string" || merchantOrderRef === null)
  ) {
    return { outcome, merchantOrderRef, reportedAt };
  }
  throw new TypeError("Order report returned an invalid response");
}
