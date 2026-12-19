import type {
  CheckoutBudget,
  CheckoutResponse,
  CreateCheckoutRequest,
} from "../types/checkout.js";
import {
  HttpBodyError,
  HttpResponseError,
  type HttpClient,
  type HttpRequestConfig,
} from "./HttpClient.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The public checkout refusal. A transport failure has no such decision. */
export class CheckoutHttpError extends Error {
  readonly code?: string;
  readonly field?: string;
  readonly requestId?: string;
  readonly cardReason?: string;
  readonly budget?: CheckoutBudget;

  constructor(
    public readonly status: number,
    body: unknown,
  ) {
    const details = isRecord(body) ? body : {};
    super(
      typeof details.message === "string"
        ? details.message
        : `Checkout request failed with status ${status}`,
    );
    this.name = "CheckoutHttpError";
    if (typeof details.code === "string") this.code = details.code;
    if (typeof details.field === "string") this.field = details.field;
    if (typeof details.requestId === "string")
      this.requestId = details.requestId;
    if (typeof details.cardReason === "string")
      this.cardReason = details.cardReason;
    const { budget } = details;
    if (
      isRecord(budget) &&
      isRecord(budget.available) &&
      typeof budget.available.value === "string" &&
      typeof budget.available.currency === "string" &&
      (typeof budget.expiresAt === "string" || budget.expiresAt === null)
    ) {
      const { value, currency } = budget.available;
      this.budget = {
        available: { value, currency },
        expiresAt: budget.expiresAt,
      };
    }
  }
}

function isCheckoutId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
  );
}

function checkoutPath(checkoutId: string): string {
  if (!isCheckoutId(checkoutId)) throw new Error("checkoutId must be a UUID");
  return `/checkouts/${checkoutId}`;
}

export class CheckoutAPI {
  constructor(private readonly httpClient: HttpClient) {}

  /**
   * Start one managed checkout. Save the key and exact request before sending.
   * A replay can return the same checkout at a later stage, including an ending.
   */
  async create(input: CreateCheckoutRequest): Promise<CheckoutResponse> {
    const { idempotencyKey, ...body } = input;
    const key = typeof idempotencyKey === "string" ? idempotencyKey.trim() : "";
    // Reject invalid HTTP field values before fetch can echo a key in an error.
    if (
      !key ||
      key.length > 255 ||
      !/^[\t\x20-\x7e\x80-\xff]+$/.test(idempotencyKey)
    ) {
      throw new Error(
        "idempotencyKey must be a valid HTTP header value of 1 to 255 characters",
      );
    }
    return this.request({
      method: "POST",
      url: "/checkouts",
      headers: { "Idempotency-Key": key },
      body,
      retry: false,
      expectedStatus: 202,
    });
  }

  /** Read the same checkout by its ID. Follow nextAction, including any wait interval. */
  async get(checkoutId: string): Promise<CheckoutResponse> {
    return this.request(
      {
        method: "GET",
        url: checkoutPath(checkoutId),
        expectedStatus: 200,
      },
      checkoutId,
    );
  }

  /**
   * Cancel before payment starts. A repeated cancel returns the canceled checkout.
   * A 409 payment_started or checkout_ended requires reading the original checkout.
   */
  async cancel(checkoutId: string): Promise<CheckoutResponse> {
    const checkout = await this.request(
      {
        method: "POST",
        url: `${checkoutPath(checkoutId)}/cancel`,
        retry: false,
        expectedStatus: 200,
      },
      checkoutId,
    );
    if (
      checkout.status !== "closed" ||
      checkout.nextAction.type !== "closed" ||
      checkout.nextAction.actor !== "none" ||
      checkout.nextAction.reason !== "purchase_canceled" ||
      checkout.order !== null
    ) {
      throw new Error("Checkout cancellation was not confirmed");
    }
    return checkout;
  }

  private async request(
    config: HttpRequestConfig,
    checkoutId?: string,
  ): Promise<CheckoutResponse> {
    let response: { data: CheckoutResponse };
    try {
      response = await this.httpClient.request({
        ...config,
        autoIdempotencyKey: false,
        redirect: "manual",
        responseType: "json",
      });
    } catch (error) {
      if (error instanceof HttpResponseError) {
        throw new CheckoutHttpError(error.status, error.body);
      }
      // A lost 2xx response body can follow a committed write.
      if (error instanceof HttpBodyError && error.status >= 300) {
        throw new CheckoutHttpError(error.status, {});
      }
      // Native JSON parse errors can include a snippet of a private response.
      if (isRecord(error) && error.name === "SyntaxError")
        throw new Error("Invalid checkout response");
      throw error;
    }

    const checkout = response?.data;
    if (
      !isCheckoutId(checkout?.id) ||
      (checkoutId && checkout.id.toLowerCase() !== checkoutId.toLowerCase()) ||
      typeof checkout.status !== "string" ||
      typeof checkout.nextAction?.type !== "string" ||
      typeof checkout.nextAction.actor !== "string" ||
      (checkout.nextAction.type === "closed" &&
        typeof checkout.nextAction.message !== "string") ||
      typeof checkout.merchant?.origin !== "string" ||
      !Array.isArray(checkout.lineItems) ||
      typeof checkout.limits?.maxTotal?.amount !== "string" ||
      typeof checkout.limits.maxTotal.currency !== "string" ||
      typeof checkout.createdAt !== "string" ||
      typeof checkout.updatedAt !== "string" ||
      (checkout.transactionId !== null &&
        typeof checkout.transactionId !== "string") ||
      (checkout.order !== null && typeof checkout.order?.outcome !== "string")
    ) {
      throw new Error("Invalid checkout response");
    }
    return checkout;
  }
}
