import { CredentialChannelError } from "@sapiom/analytics-core/credential";
import {
  CheckoutAPI,
  CheckoutHttpError,
  SapiomClient,
  type CheckoutResponse,
  type CreateCheckoutRequest,
} from "../index.js";

const checkoutId = "0190c0de-0000-7000-8000-000000000001";
const transactionId = "0190c0de-0000-7000-8000-000000000002";
const url = "https://api.example/prefix/v1/checkouts";
const terms = {
  merchant: { origin: "https://shop.example" },
  lineItems: [
    { url: "https://shop.example/p/tee", options: { size: "M" }, quantity: 2 },
    { merchantItemId: "variant-1", quantity: 1 },
  ],
  limits: { maxTotal: { amount: "80.00", currency: "USD" } },
  metadata: { ref: "order-1", gift: false },
} satisfies Pick<
  CheckoutResponse,
  "merchant" | "lineItems" | "limits" | "metadata"
>;
const body = {
  ...terms,
  buyer: {
    first_name: "Test",
    last_name: "Buyer",
    email: "buyer@example.com",
    phone_number: "+12025550123",
  },
  fulfillment: {
    address: {
      street_address: "1 Example St",
      address_locality: "San Francisco",
      address_region: "CA",
      postal_code: "94105",
      address_country: "US",
    },
    preference: "cheapest_standard",
  },
  funding: { source: "external_card", credentialRoute: "real_card_number" },
  agentName: "shopper",
  traceId: "0190c0de-0000-7000-8000-000000000003",
  returnUrl: "https://app.example/return",
} as const;
const input: CreateCheckoutRequest = { idempotencyKey: "purchase-1", ...body };
const building: CheckoutResponse = {
  ...terms,
  id: checkoutId,
  status: "building",
  nextAction: {
    type: "wait",
    actor: "system",
    reason: "building",
    retryAfterSeconds: 5,
  },
  order: null,
  transactionId,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:01.000Z",
};
const canceled = {
  ...building,
  status: "closed",
  nextAction: {
    type: "closed",
    actor: "none",
    reason: "purchase_canceled",
    message: "Canceled before payment.",
  },
} satisfies CheckoutResponse;

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

function setup() {
  const send = jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("Unexpected request"));
  const client = new SapiomClient({
    baseURL: "https://api.example/prefix/",
    apiKey: "fixture",
    headers: {
      "X-Idempotency-Key": "legacy",
      "idempotency-key": "default",
      "X-Test": "custom",
    },
    retry: { maxAttempts: 3, baseDelayMs: 0 },
  });
  return { client, send, checkouts: client.checkouts };
}

afterEach(() => jest.restoreAllMocks());

describe("managed checkouts", () => {
  it("sends just the caller key in the header and unwraps the current checkout on explicit replay", async () => {
    const { checkouts, send } = setup();
    expect(checkouts).toBeInstanceOf(CheckoutAPI);
    send
      .mockResolvedValueOnce(json({ data: building }, 202))
      .mockResolvedValueOnce(json({ data: canceled }, 202));

    await expect(checkouts.create(input)).resolves.toEqual(building);
    await expect(checkouts.create(input)).resolves.toEqual(canceled);
    expect(send).toHaveBeenCalledTimes(2);
    for (const [target, init] of send.mock.calls) {
      expect(target).toBe(url);
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual(body);
      const headers = new Headers(init?.headers);
      expect(headers.get("Idempotency-Key")).toBe("purchase-1");
      expect(headers.has("x-idempotency-key")).toBe(false);
      expect(headers.get("content-type")).toBe("application/json");
      expect(headers.get("x-api-key")).toBe("fixture");
      expect(headers.get("x-test")).toBe("custom");
    }
  });

  it("accepts a saved method, trims a bounded key and preserves omitted defaults", async () => {
    const { checkouts, send } = setup();
    send.mockResolvedValueOnce(json({ data: building }, 202));
    const key = "k".repeat(255);
    const request = {
      ...terms,
      buyer: body.buyer,
      agentId: "0190c0de-0000-7000-8000-000000000004",
      fulfillment: { address: body.fulfillment.address },
      funding: { paymentMethodId: "0190c0de-0000-7000-8000-000000000005" },
    };
    await checkouts.create({ ...request, idempotencyKey: ` ${key} ` });
    const init = send.mock.calls[0][1];
    expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(key);
    expect(JSON.parse(String(init?.body))).toEqual(request);
  });

  it("requires a valid caller key even with configured default headers", async () => {
    const { checkouts, send } = setup();
    // @ts-expect-error JavaScript callers can omit the required key.
    await expect(checkouts.create(body)).rejects.toThrow("idempotencyKey");
    for (const idempotencyKey of [
      "",
      "  ",
      "a".repeat(256),
      "a\r\nb",
      "a\0b",
      "☃",
    ]) {
      await expect(
        checkouts.create({ ...input, idempotencyKey }),
      ).rejects.toThrow("idempotencyKey");
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the current API credential for a bodyless read and a repeated cancel", async () => {
    const { client, checkouts, send } = setup();
    client.setApiKey("rotated");
    send
      .mockResolvedValueOnce(json({ data: building }))
      .mockResolvedValueOnce(json({ data: canceled }))
      .mockResolvedValueOnce(json({ data: canceled }));
    await expect(checkouts.get(checkoutId)).resolves.toEqual(building);
    await expect(checkouts.cancel(checkoutId)).resolves.toEqual(canceled);
    await expect(checkouts.cancel(checkoutId)).resolves.toEqual(canceled);
    expect(
      send.mock.calls.map(([target, init]) => [target, init?.method]),
    ).toEqual([
      [`${url}/${checkoutId}`, "GET"],
      [`${url}/${checkoutId}/cancel`, "POST"],
      [`${url}/${checkoutId}/cancel`, "POST"],
    ]);
    for (const [, init] of send.mock.calls) {
      expect(init?.body).toBeUndefined();
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("rotated");
      expect(headers.has("Sapiom-Scope")).toBe(false);
      expect(headers.has("x-sapiom-api-key")).toBe(false);
      expect(headers.has("Idempotency-Key")).toBe(false);
      expect(headers.has("X-Idempotency-Key")).toBe(false);
    }
  });

  it("preserves a configured Sapiom-Scope on reads", async () => {
    const { send } = setup();
    const scope = "tenant:0190c0de-0000-7000-8000-000000000003";
    const client = new SapiomClient({
      apiKey: "fixture",
      baseURL: "https://api.example",
      headers: { "Sapiom-Scope": scope },
    });
    send.mockResolvedValueOnce(json({ data: building }));
    await client.checkouts.get(checkoutId);
    const headers = new Headers(send.mock.calls[0][1]?.headers);
    expect(headers.get("Sapiom-Scope")).toBe(scope);
    expect(headers.get("x-api-key")).toBe("fixture");
  });

  it.each([
    "",
    "..",
    "../transactions",
    checkoutId + "/cancel",
    checkoutId + "?a",
    checkoutId + "#x",
  ])(
    "rejects an invalid checkout ID %p before sending credentials",
    async (id) => {
      const { checkouts, send } = setup();
      await expect(checkouts.get(id)).rejects.toThrow("checkoutId");
      await expect(checkouts.cancel(id)).rejects.toThrow("checkoutId");
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("retains the shared credential channel policy", async () => {
    const { send } = setup();
    const client = new SapiomClient({
      apiKey: "fixture",
      baseURL: "http://api.example",
      allowInsecureHttp: false,
    });
    await expect(client.checkouts.create(input)).rejects.toBeInstanceOf(
      CredentialChannelError,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["create", "cancel"] as const)(
    "never follows a %s redirect or automatically repeats an ambiguous write",
    async (method) => {
      const { checkouts, send } = setup();
      const write = () =>
        method === "create"
          ? checkouts.create(input)
          : checkouts.cancel(checkoutId);
      send
        .mockResolvedValueOnce(
          new Response(null, {
            status: 307,
            headers: { location: "https://other.example" },
          }),
        )
        .mockResolvedValueOnce(
          json({ code: "internal_error", requestId: "lookup" }, 500),
        )
        .mockRejectedValueOnce(new TypeError("connection lost"));
      await expect(write()).rejects.toMatchObject({ status: 307 });
      await expect(write()).rejects.toMatchObject({
        status: 500,
        code: "internal_error",
        requestId: "lookup",
      });
      await expect(write()).rejects.toThrow("connection lost");
      expect(send).toHaveBeenCalledTimes(3);
    },
  );

  it("retains the configured transient retry policy for reads", async () => {
    const { checkouts, send } = setup();
    send
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ data: building }));
    await expect(checkouts.get(checkoutId)).resolves.toEqual(building);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each([307, 409, 503])(
    "preserves HTTP %i when the refusal body cannot be read",
    async (status) => {
      const { checkouts, send } = setup();
      const response = json({}, status);
      jest
        .spyOn(response, "json")
        .mockRejectedValue(new TypeError("lost body"));
      send.mockResolvedValueOnce(response);
      const result = checkouts.cancel(checkoutId);
      await expect(result).rejects.toBeInstanceOf(CheckoutHttpError);
      await expect(result).rejects.toMatchObject({
        status,
        message: `Checkout request failed with status ${status}`,
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a truncated 202 as a read failure without repeating create", async () => {
    const { checkouts, send } = setup();
    const response = json({}, 202);
    jest.spyOn(response, "json").mockRejectedValue(new TypeError("lost body"));
    send.mockResolvedValueOnce(response);
    const result = checkouts.create(input);
    await expect(result).rejects.toBeInstanceOf(TypeError);
    await expect(result).rejects.toMatchObject({ status: 202 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      status: "quoted",
      nextAction: {
        type: "wait",
        actor: "system",
        reason: "governing",
        retryAfterSeconds: 2,
      },
    },
    {
      status: "authorizing",
      nextAction: {
        type: "approval",
        actor: "approver",
        url: null,
        expiresAt: null,
      },
    },
    {
      status: "building",
      nextAction: {
        type: "buyer_security_code",
        actor: "buyer",
        url: "https://app.example/step",
        expiresAt: building.updatedAt,
      },
    },
    {
      status: "denied",
      nextAction: {
        type: "closed",
        actor: "none",
        reason: "over_max_total",
        message: "Over the limit",
        ruleMessages: ["Above maxTotal"],
      },
    },
    {
      status: "closed",
      order: { outcome: "unknown" },
      nextAction: {
        type: "closed",
        actor: "none",
        reason: "payment_result_missing",
        message: "Unconfirmed",
      },
    },
  ] satisfies Partial<CheckoutResponse>[])(
    "returns $nextAction.type on $status without polling or acting",
    async (fields) => {
      const { checkouts, send } = setup();
      const view = { ...building, ...fields, transactionId: null };
      send.mockResolvedValueOnce(json({ data: view }));
      await expect(checkouts.get(checkoutId)).resolves.toEqual(view);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    {
      outcome: "confirmed",
      id: "order-1",
      label: "#1001",
      permalinkUrl: "https://shop.example/orders/1",
      links: [],
    },
    {
      outcome: "confirmed",
      id: null,
      label: null,
      permalinkUrl: null,
      links: [],
    },
    { outcome: "unknown" },
  ] satisfies CheckoutResponse["order"][])(
    "keeps the actual order on completion ($outcome, case $#)",
    async (order) => {
      const { checkouts, send } = setup();
      const view: CheckoutResponse = {
        ...building,
        status: "completed",
        nextAction: { type: "none", actor: "none" },
        order,
      };
      send.mockResolvedValueOnce(json({ data: view }));
      await expect(checkouts.get(checkoutId)).resolves.toEqual(view);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["payment_started", "checkout_ended"])(
    "preserves 409 %s without trying a transaction cancellation",
    async (code) => {
      const { checkouts, send } = setup();
      send.mockResolvedValueOnce(
        json(
          {
            statusCode: 409,
            code,
            message: "Read the original checkout",
            requestId: "lookup",
          },
          409,
        ),
      );
      const result = checkouts.cancel(checkoutId);
      await expect(result).rejects.toBeInstanceOf(CheckoutHttpError);
      await expect(result).rejects.toMatchObject({
        status: 409,
        code,
        message: "Read the original checkout",
        requestId: "lookup",
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [400, "invalid_checkout", "lineItems.0.url"],
    [401, "unauthorized", undefined],
    [403, "forbidden", undefined],
    [404, "not_found", undefined],
    [409, "idempotency_conflict", undefined],
    [429, "rate_limited", undefined],
  ] as const)(
    "preserves a %i %s refusal without a fallback",
    async (status, code, field) => {
      const { checkouts, send } = setup();
      const details = { code, message: "Refused", ...(field && { field }) };
      send.mockResolvedValueOnce(
        json({ statusCode: status, ...details }, status),
      );
      await expect(checkouts.create(input)).rejects.toMatchObject({
        status,
        ...details,
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("exposes only public funding details", async () => {
    const { checkouts, send } = setup();
    const budget = {
      available: { value: "10.00", currency: "USD" },
      expiresAt: null,
    };
    const details = { code: "budget_insufficient", field: "funding", budget };
    send.mockResolvedValueOnce(
      json(
        {
          ...details,
          debug: "private",
          budget: { ...budget, debug: "private" },
        },
        400,
      ),
    );
    const error = await checkouts.create(input).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 400, ...details });
    expect(JSON.stringify(error)).not.toContain("private");
    const card = {
      code: "card_unavailable",
      field: "funding",
      cardReason: "removed",
    };
    send.mockResolvedValueOnce(json(card, 400));
    await expect(checkouts.create(input)).rejects.toMatchObject({
      status: 400,
      ...card,
    });
  });

  it.each(["payment_refused", "checkout_expired"])(
    "returns %s on reads and never treats it as cancellation",
    async (reason) => {
      const { checkouts, send } = setup();
      const view: CheckoutResponse = {
        ...canceled,
        nextAction: { ...canceled.nextAction, reason, message: "Closed." },
      };
      send
        .mockResolvedValueOnce(json({ data: view }))
        .mockResolvedValueOnce(json({ data: view }));
      await expect(checkouts.get(checkoutId)).resolves.toEqual(view);
      await expect(checkouts.cancel(checkoutId)).rejects.toThrow(
        "Checkout cancellation was not confirmed",
      );
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { data: { ...canceled, id: transactionId } },
    { data: { ...canceled, status: "denied" } },
    { data: { ...canceled, order: { outcome: "unknown" } } },
    {
      data: {
        ...canceled,
        nextAction: { ...canceled.nextAction, message: null },
      },
    },
    {
      data: {
        ...canceled,
        nextAction: { ...canceled.nextAction, actor: "buyer" },
      },
    },
    { data: building },
    canceled,
    {},
  ])(
    "rejects a 200 that does not confirm cancellation of this checkout (%#)",
    async (response) => {
      const { checkouts, send } = setup();
      send.mockResolvedValueOnce(json(response));
      await expect(checkouts.cancel(checkoutId)).rejects.toThrow();
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects acceptance without cancellation and invalid JSON without replay", async () => {
    const { checkouts, send } = setup();
    send
      .mockResolvedValueOnce(json({ data: canceled }, 202))
      .mockResolvedValueOnce(new Response("private response", { status: 202 }));
    await expect(checkouts.cancel(checkoutId)).rejects.toMatchObject({
      status: 202,
    });
    await expect(checkouts.create(input)).rejects.toThrow(
      /^Invalid checkout response$/,
    );
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("rejects a malformed resource or a read for another ID", async () => {
    const { checkouts, send } = setup();
    send
      .mockResolvedValueOnce(json({ data: { ...building, limits: null } }))
      .mockResolvedValueOnce(
        json({ data: { ...building, id: transactionId } }),
      );
    await expect(checkouts.get(checkoutId)).rejects.toThrow(
      "Invalid checkout response",
    );
    await expect(checkouts.get(checkoutId)).rejects.toThrow(
      "Invalid checkout response",
    );
    expect(send).toHaveBeenCalledTimes(2);
  });
});
