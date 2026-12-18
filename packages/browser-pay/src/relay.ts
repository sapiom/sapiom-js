import { isRecord } from "./guards.js";
import {
  prepareOrderScreenshot,
  MAX_SCREENSHOT_BYTES,
  type OrderScreenshot,
} from "./order-screenshot.js";
import {
  assertCredentialMayTravel,
  credentialFetch,
  resolveCredentialPolicy,
  type CredentialPolicy,
} from "@sapiom/analytics-core/credential";

import {
  adyenResultRefusal,
  parseAdyenResultResponse,
  parseHandoverReportResponse,
  parseRelayResponse,
  type AdyenResultRequest,
  type AdyenResultResponse,
  type HandoverReport,
  type RelayRequest,
  type RelayResponse,
} from "./contract.js";

export interface RelayCallOptions {
  /** SDK-local correlation only; httpPaymentRelay never puts this in the wire request. */
  requestOrdinal?: number;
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
  /**
   * Tells the backend the placeholder number was typed and no request carried
   * it, with the hosts that identify the checkout's processor. A relay
   * without this method reports nothing.
   */
  handoverReport?(
    report: HandoverReport,
    options?: RelayCallOptions,
  ): Promise<{ recorded: boolean }>;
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
  readonly retryable?: boolean;
  constructor(status: number, code?: string, retryable?: boolean) {
    super(`Payment relay failed (HTTP ${status})`);
    this.name = "RelayHttpError";
    this.status = status;
    if (code !== undefined) this.code = code;
    if (retryable !== undefined) this.retryable = retryable;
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
    async handoverReport(report, call) {
      const { text } = await postTransaction(
        config,
        "payment/handover-report",
        {
          injectionRef: report.injectionRef,
          reason: report.reason,
          typedFrameHost: report.typedFrameHost,
          frameHosts: report.frameHosts,
          scriptHosts: report.scriptHosts,
          sdkVersion: report.sdkVersion,
        },
        call?.signal,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // The thrown error must not include the response text.
      }
      return parseHandoverReportResponse(parsed);
    },
  };
}

export interface OrderCharged {
  amount: string;
  currency: string;
}

export interface ReportOrderResult {
  status: "placed" | "not_placed";
  orderNumber: string | null;
  charged:
    | (OrderCharged & {
        matchesPaymentCurrency: boolean;
        exceedsAuthorized: boolean | null;
      })
    | null;
  screenshot: {
    contentType: "image/png" | "image/jpeg";
    bytes: number;
    sha256: string;
  } | null;
  reportedAt: string;
}

export type ReportOrderOptions = HttpRelayOptions &
  RelayCallOptions & {
    screenshot?: OrderScreenshot;
  } & (
    | { status: "placed"; orderNumber: string; charged?: OrderCharged }
    | { status: "not_placed"; orderNumber?: string; charged?: never }
  );

function validOrderNumber(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length <= 128 &&
    !/\0|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
      value,
    )
  );
}

function validCharged(value: unknown): value is OrderCharged {
  return (
    isRecord(value) &&
    typeof value.amount === "string" &&
    /^\d{1,12}(\.\d{1,4})?$/.test(value.amount) &&
    Number(value.amount) > 0 &&
    typeof value.currency === "string" &&
    /^[A-Z]{3}$/.test(value.currency)
  );
}

function parseOrderResult(value: unknown): ReportOrderResult {
  const invalid = () =>
    new TypeError("Order report returned an invalid response");
  if (!isRecord(value) || !isRecord(value.order)) throw invalid();
  const { status, orderNumber, charged, screenshot, reportedAt } = value.order;
  if (
    (status !== "placed" && status !== "not_placed") ||
    !(orderNumber === null || validOrderNumber(orderNumber)) ||
    (status === "placed" &&
      (orderNumber === null || orderNumber.trim() === "")) ||
    typeof reportedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      reportedAt,
    ) ||
    !Number.isFinite(Date.parse(reportedAt))
  )
    throw invalid();
  let parsedCharged: ReportOrderResult["charged"] = null;
  if (charged !== null) {
    if (
      !validCharged(charged) ||
      !isRecord(charged) ||
      status !== "placed" ||
      typeof charged.matchesPaymentCurrency !== "boolean" ||
      (charged.matchesPaymentCurrency
        ? typeof charged.exceedsAuthorized !== "boolean"
        : charged.exceedsAuthorized !== null)
    )
      throw invalid();
    parsedCharged = {
      amount: charged.amount,
      currency: charged.currency,
      matchesPaymentCurrency: charged.matchesPaymentCurrency,
      exceedsAuthorized: charged.exceedsAuthorized as boolean | null,
    };
  }
  let parsedScreenshot: ReportOrderResult["screenshot"] = null;
  if (screenshot !== null) {
    if (
      !isRecord(screenshot) ||
      (screenshot.contentType !== "image/png" &&
        screenshot.contentType !== "image/jpeg") ||
      typeof screenshot.bytes !== "number" ||
      !Number.isInteger(screenshot.bytes) ||
      screenshot.bytes <= 0 ||
      screenshot.bytes > MAX_SCREENSHOT_BYTES ||
      typeof screenshot.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(screenshot.sha256)
    )
      throw invalid();
    parsedScreenshot = {
      contentType: screenshot.contentType,
      bytes: screenshot.bytes,
      sha256: screenshot.sha256,
    };
  }
  return {
    status,
    orderNumber,
    charged: parsedCharged,
    screenshot: parsedScreenshot,
    reportedAt,
  };
}

/** Reports a known merchant order status. Pass a signal to bound the HTTP call. */
export async function reportOrder(
  options: ReportOrderOptions,
): Promise<ReportOrderResult> {
  if (!isRecord(options)) throw new TypeError("Invalid order report");
  const {
    status: orderStatus,
    orderNumber,
    charged: chargedInput,
    screenshot: screenshotInput,
    transactionId,
    baseUrl,
    apiKey,
    fetchImpl,
    signal,
  } = options;
  const charged = chargedInput && {
    amount: chargedInput.amount,
    currency: chargedInput.currency,
  };
  const screenshotOptions = isRecord(screenshotInput)
    ? "page" in screenshotInput
      ? { page: screenshotInput.page, sessionId: screenshotInput.sessionId }
      : { contentType: screenshotInput.contentType, data: screenshotInput.data }
    : screenshotInput;
  if (
    (orderStatus !== "placed" && orderStatus !== "not_placed") ||
    (orderNumber !== undefined && !validOrderNumber(orderNumber)) ||
    (orderStatus === "placed" &&
      (!validOrderNumber(orderNumber) || !orderNumber.trim())) ||
    (charged !== undefined &&
      (orderStatus !== "placed" || !validCharged(charged)))
  )
    throw new TypeError("Invalid order report");
  const config = requireHttpOptions({
    baseUrl,
    apiKey,
    transactionId,
    fetchImpl,
  });
  const screenshot =
    screenshotOptions === undefined
      ? undefined
      : await prepareOrderScreenshot(screenshotOptions);
  const { status, text } = await postTransaction(
    config,
    "order",
    {
      status: orderStatus,
      ...(orderNumber !== undefined ? { orderNumber: orderNumber.trim() } : {}),
      ...(charged !== undefined
        ? {
            charged: {
              amount: charged.amount,
              currency: charged.currency,
            },
          }
        : {}),
      ...(screenshot !== undefined ? { screenshot } : {}),
    },
    signal,
    true,
    (status) => new RelayHttpError(status, "unrecognized"),
  );
  return parseOrderResult(reportResponse(status, text));
}

function reportResponse(status: number, text: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Response text can contain credentials and must not reach errors.
  }
  if (status !== 200) {
    const code = isRecord(parsed) ? parsed.code : undefined;
    throw new RelayHttpError(
      status,
      typeof code === "string" &&
        code.length <= 48 &&
        (/^[a-z]+(_[a-z]+)*$/.test(code) || /^[A-Z]+(_[A-Z]+)*$/.test(code))
        ? code.toLowerCase()
        : "unrecognized",
      isRecord(parsed) && typeof parsed.retryable === "boolean"
        ? parsed.retryable
        : undefined,
    );
  }
  return parsed;
}

const stages = [
  "cart",
  "details",
  "payment",
  "submitted",
  "confirmed",
] as const;
const blockers = [
  "captcha",
  "bot_wall",
  "login_required",
  "page_not_loading",
  "step_limit",
  "gave_up",
  "item_unavailable",
  "not_shippable",
  "needs_info",
  "buyer_canceled",
  "other",
] as const;
type Stage = (typeof stages)[number];
type Blocker = (typeof blockers)[number];

export type ReportOutcomeOptions = HttpRelayOptions &
  RelayCallOptions & {
    /** Copy purchase.paymentTransactionId from the original checkout, including on retries. */
    paymentTransactionId: string;
    stage?: Stage;
    /** Sanitized summary only. Omit page contents, personal data and credentials. */
    details?: string;
    runId?: string;
    requestId?: string;
    sdkReason?: string;
  } & (
    | {
        status: "placed";
        orderNumber: string;
        charged?: OrderCharged;
        finalize?: never;
        blocker?: never;
      }
    | {
        status: "not_placed";
        blocker?: Blocker;
        finalize?: boolean;
        orderNumber?: never;
        charged?: never;
      }
    | {
        status: "unknown";
        blocker?: Blocker;
        finalize?: never;
        orderNumber?: never;
        charged?: never;
      }
  );

export interface ReportOutcomeResult {
  version: string;
  reportedOutcome: {
    status: ReportOutcomeOptions["status"];
    source: "agent";
    reportedAt: string;
    stage?: Stage;
    blocker?: Blocker;
  };
  nextAction: {
    type:
      | "reconcile_checkout"
      | "none"
      | "wait"
      | "closed"
      | "payment_submitted";
    actor: "human" | "none" | "system";
    reason?: string;
    message?: string;
    retryAfterSeconds?: number;
  };
}

/** Report a checkout observation once. A lost response never authorizes another payment. */
export async function reportOutcome(
  options: ReportOutcomeOptions,
): Promise<ReportOutcomeResult> {
  if (!isRecord(options)) throw new TypeError("Invalid checkout outcome");
  const {
    paymentTransactionId,
    status,
    stage,
    blocker,
    details,
    runId,
    requestId,
    sdkReason,
    finalize,
    orderNumber,
    charged,
  } = options;
  if (
    typeof paymentTransactionId !== "string" ||
    !paymentTransactionId.trim() ||
    !["placed", "not_placed", "unknown"].includes(status) ||
    (status === "placed" &&
      (!validOrderNumber(orderNumber) ||
        !orderNumber.trim() ||
        blocker !== undefined)) ||
    (status !== "placed" &&
      (orderNumber !== undefined || charged !== undefined)) ||
    (charged !== undefined && !validCharged(charged)) ||
    (stage !== undefined && !stages.includes(stage)) ||
    (blocker !== undefined && !blockers.includes(blocker)) ||
    (details !== undefined &&
      (typeof details !== "string" || details.length > 4000)) ||
    (finalize !== undefined &&
      (status !== "not_placed" || typeof finalize !== "boolean"))
  )
    throw new TypeError("Invalid checkout outcome");
  const response = await postTransaction(
    requireHttpOptions(options),
    "order",
    {
      paymentTransactionId,
      status,
      stage,
      blocker,
      details,
      runId,
      requestId,
      sdkReason,
      finalize,
      orderNumber: orderNumber?.trim(),
      charged: charged && {
        amount: charged.amount,
        currency: charged.currency,
      },
    },
    options.signal,
    true,
    (code) => new RelayHttpError(code, "unrecognized"),
  );
  const result = reportResponse(response.status, response.text);
  const invalid = () =>
    new TypeError(
      "Invalid checkout outcome response. Check the existing purchase. Do not pay again.",
    );
  if (
    !isRecord(result) ||
    !isRecord(result.reportedOutcome) ||
    !isRecord(result.nextAction)
  )
    throw invalid();
  const { version, reportedOutcome, nextAction } = result;
  const { reportedAt } = reportedOutcome;
  const { type, actor, reason, message, retryAfterSeconds } = nextAction;
  if (
    typeof version !== "string" ||
    !version ||
    reportedOutcome.status !== status ||
    reportedOutcome.source !== "agent" ||
    typeof reportedAt !== "string" ||
    !Number.isFinite(Date.parse(reportedAt)) ||
    !(
      (type === "reconcile_checkout" && actor === "human") ||
      (type === "wait" && actor === "system") ||
      ((type === "closed" || type === "none" || type === "payment_submitted") &&
        actor === "none")
    ) ||
    (status === "unknown" && type === "none") ||
    (reason !== undefined && typeof reason !== "string") ||
    (message !== undefined && typeof message !== "string") ||
    (retryAfterSeconds !== undefined && typeof retryAfterSeconds !== "number")
  )
    throw invalid();
  const reportedStage = stages.find((value) => value === reportedOutcome.stage);
  const reportedBlocker = blockers.find(
    (value) => value === reportedOutcome.blocker,
  );
  return {
    version,
    reportedOutcome: {
      status,
      source: "agent",
      reportedAt,
      ...(reportedStage && { stage: reportedStage }),
      ...(reportedBlocker && { blocker: reportedBlocker }),
    },
    nextAction: {
      type,
      actor,
      ...(reason !== undefined && { reason }),
      ...(message !== undefined && { message }),
      ...(retryAfterSeconds !== undefined && { retryAfterSeconds }),
    },
  };
}
