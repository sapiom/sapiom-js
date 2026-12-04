import {
  httpPaymentRelay,
  reportOrder,
  RelayHttpError,
  type ReportOrderOptions,
} from "./index";

const OPTIONS = {
  baseUrl: "https://api.example/prefix/",
  apiKey: "test-order-key",
  transactionId: "tx/order",
  outcome: "placed",
  merchantOrderRef: "ORDER-123",
} as const;

const REPORTED_AT = "2026-12-04T07:07:35.099Z";
const PLACED = {
  outcome: "placed",
  merchantOrderRef: "ORDER-123",
  reportedAt: REPORTED_AT,
} as const;

function answering(body: unknown, status = 200) {
  return jest
    .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

describe("reportOrder public API", () => {
  it("POSTs only the report with authentication and returns the accepted fields", async () => {
    const result = PLACED;
    const fetchImpl = answering({ order: { ...result, extra: "ignored" } });
    await expect(reportOrder({ ...OPTIONS, fetchImpl })).resolves.toEqual(
      result,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example/prefix/v1/transactions/tx%2Forder/order",
      expect.objectContaining({
        method: "POST",
        redirect: "manual",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-api-key": OPTIONS.apiKey,
        },
        body: JSON.stringify({
          outcome: "placed",
          merchantOrderRef: "ORDER-123",
        }),
      }),
    );
  });

  it.each([undefined, "", " \t\n", 42, null])(
    "rejects invalid placed reference %p before fetch",
    async (merchantOrderRef) => {
      const fetchImpl = answering({});
      await expect(
        reportOrder({
          ...OPTIONS,
          merchantOrderRef,
          fetchImpl,
        } as unknown as ReportOrderOptions),
      ).rejects.toBeInstanceOf(TypeError);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("allows not_placed without a reference", async () => {
    const result = {
      outcome: "not_placed",
      merchantOrderRef: null,
      reportedAt: REPORTED_AT,
    };
    const fetchImpl = answering({ order: result });
    await expect(
      reportOrder({
        ...OPTIONS,
        outcome: "not_placed",
        merchantOrderRef: undefined,
        fetchImpl,
      }),
    ).resolves.toEqual(result);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      outcome: "not_placed",
    });
  });

  it("allows an optional reference for not_placed", async () => {
    const result = {
      outcome: "not_placed",
      merchantOrderRef: "ORDER-123",
      reportedAt: REPORTED_AT,
    };
    const fetchImpl = answering({ order: result });
    await expect(
      reportOrder({ ...OPTIONS, outcome: "not_placed", fetchImpl }),
    ).resolves.toEqual(result);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      outcome: "not_placed",
      merchantOrderRef: "ORDER-123",
    });
  });

  it("returns the same stored order and timestamp on replay", async () => {
    const fetchImpl = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockImplementation(
        async () => new Response(JSON.stringify({ order: PLACED })),
      );
    const first = await reportOrder({ ...OPTIONS, fetchImpl });
    const replay = await reportOrder({ ...OPTIONS, fetchImpl });
    expect(first).toStrictEqual(PLACED);
    expect(replay).toStrictEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    [409, "REPORT_CONFLICT", "report_conflict"],
    [409, "PURCHASE_TYPE_UNSUPPORTED", "purchase_type_unsupported"],
    [404, "UNKNOWN_TRANSACTION", "unknown_transaction"],
    [400, "INVALID_REPORT", "invalid_report"],
    [403, "PERMISSION_DENIED", "permission_denied"],
  ])("normalizes HTTP %i code %s", async (status, code, normalized) => {
    await expect(
      reportOrder({
        ...OPTIONS,
        fetchImpl: answering({ code, retryable: false }, status),
      }),
    ).rejects.toMatchObject({
      name: "RelayHttpError",
      status,
      code: normalized,
    });
  });

  it.each(["relay", "adyenResult"] as const)(
    "preserves uppercase error handling for %s",
    async (method) => {
      const fetchImpl = answering(
        { code: "REPORT_CONFLICT", retryable: false },
        409,
      );
      const relay = httpPaymentRelay({ ...OPTIONS, fetchImpl });
      if (method === "relay") {
        const error = await relay
          .relay({
            injectionRef: "inj_fixture",
            profileId: "shopify-card-vault",
            pageOrigin: "https://shop.example",
            request: {
              method: "POST",
              url: "https://shop.example/card",
              headers: {},
              body: "{}",
            },
            idempotencyKey: "a".repeat(64),
          })
          .catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(RelayHttpError);
        expect(error).toMatchObject({ status: 409 });
        expect(error).not.toHaveProperty("code");
      } else {
        await expect(
          relay.adyenResult!({
            injectionRef: "inj_fixture",
            resultCode: "Authorised",
          }),
        ).resolves.toStrictEqual({
          outcome: "refused",
          status: 409,
          code: "REPORT_CONFLICT",
          retryable: false,
        });
      }
    },
  );

  it("rejects an unsupported outcome before fetch", async () => {
    const fetchImpl = answering({});
    await expect(
      reportOrder({
        ...OPTIONS,
        outcome: "unknown",
        fetchImpl,
      } as unknown as ReportOrderOptions),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([404, 409])("maps HTTP %i with the server code", async (status) => {
    const fetchImpl = answering(
      { code: "order_conflict", message: OPTIONS.apiKey },
      status,
    );
    const error = await reportOrder({ ...OPTIONS, fetchImpl }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RelayHttpError);
    expect(error).toMatchObject({ status, code: "order_conflict" });
    expect(String(error)).not.toContain(OPTIONS.apiKey);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    null,
    42,
    "",
    "Order_conflict",
    "bad-code",
    "a".repeat(49),
    "A".repeat(49),
    "REPORT_conflict",
    "REPORT__CONFLICT",
    "_REPORT",
    "REPORT_",
    "REPORT_2",
  ])("sanitizes server code %p", async (code) => {
    await expect(
      reportOrder({ ...OPTIONS, fetchImpl: answering({ code }, 409) }),
    ).rejects.toMatchObject({ code: "unrecognized" });
  });

  it.each(["a".repeat(48), "A".repeat(48)])(
    "accepts 48 character code %s",
    async (code) => {
      await expect(
        reportOrder({ ...OPTIONS, fetchImpl: answering({ code }, 404) }),
      ).rejects.toMatchObject({ code: code.toLowerCase() });
    },
  );

  it.each([
    "http://example.com",
    "ftp://example.com",
    "https://api.example?x=1",
    "https://api.example/#",
  ])("refuses unsafe base URL %s before fetch", async (baseUrl) => {
    const fetchImpl = answering({});
    await expect(
      reportOrder({ ...OPTIONS, baseUrl, fetchImpl }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["http://localhost", "http://127.0.0.1", "http://[::1]"])(
    "accepts loopback %s",
    async (baseUrl) => {
      await expect(
        reportOrder({
          ...OPTIONS,
          baseUrl,
          fetchImpl: answering({ order: PLACED }),
        }),
      ).resolves.toMatchObject({ outcome: "placed" });
    },
  );

  it("honors the shared insecure HTTP opt-in", async () => {
    const previous = process.env.SAPIOM_ALLOW_INSECURE_HTTP;
    process.env.SAPIOM_ALLOW_INSECURE_HTTP = "1";
    try {
      await expect(
        reportOrder({
          ...OPTIONS,
          baseUrl: "http://example.com",
          fetchImpl: answering({ order: PLACED }),
        }),
      ).resolves.toMatchObject({ outcome: "placed" });
    } finally {
      if (previous === undefined) delete process.env.SAPIOM_ALLOW_INSECURE_HTTP;
      else process.env.SAPIOM_ALLOW_INSECURE_HTTP = previous;
    }
  });

  it("uses the same environment API key fallback as the relay", async () => {
    const previous = process.env.SAPIOM_API_KEY;
    process.env.SAPIOM_API_KEY = "test-env-key";
    const fetchImpl = answering({ order: PLACED });
    try {
      await reportOrder({ ...OPTIONS, apiKey: undefined, fetchImpl });
      expect(fetchImpl.mock.calls[0][1]!.headers).toMatchObject({
        "x-api-key": "test-env-key",
      });
    } finally {
      if (previous === undefined) delete process.env.SAPIOM_API_KEY;
      else process.env.SAPIOM_API_KEY = previous;
    }
  });

  it.each([300, 301, 302, 303, 304, 307, 308, 399])(
    "rejects redirect %i with status and no trusted code, without following it",
    async (status) => {
      const response = new Response(
        status === 304 ? null : JSON.stringify({ code: "order_conflict" }),
        { status, headers: { location: "https://redirect.example/order" } },
      );
      const read = jest.spyOn(response, "text");
      const cancel = response.body
        ? jest.spyOn(response.body, "cancel")
        : undefined;
      const fetchImpl = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(response);
      const error = await reportOrder({ ...OPTIONS, fetchImpl }).catch(
        (caught: unknown) => caught,
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0][1]!.redirect).toBe("manual");
      expect(read).not.toHaveBeenCalled();
      if (cancel) expect(cancel).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(RelayHttpError);
      expect(error).toMatchObject({ status, code: "unrecognized" });
    },
  );

  it.each(["relay", "adyenResult"] as const)(
    "preserves the plain redirect error for %s",
    async (method) => {
      const fetchImpl = answering({ code: "order_conflict" }, 302);
      const relay = httpPaymentRelay({ ...OPTIONS, fetchImpl });
      const pending =
        method === "relay"
          ? relay.relay({
              injectionRef: "inj_fixture",
              profileId: "shopify-card-vault",
              pageOrigin: "https://shop.example",
              request: {
                method: "POST",
                url: "https://shop.example/card",
                headers: {},
                body: "{}",
              },
              idempotencyKey: "a".repeat(64),
            })
          : relay.adyenResult!({
              injectionRef: "inj_fixture",
              resultCode: "Authorised",
            });
      const error = await pending.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).constructor).toBe(Error);
      expect(error).toMatchObject({
        message: "Payment relay refused a redirect",
      });
      expect(error).not.toHaveProperty("status");
      expect(error).not.toHaveProperty("code");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0][1]!.redirect).toBe("manual");
    },
  );

  it("aborts a pending request at the caller deadline", async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const fetchImpl = jest.fn<
      ReturnType<typeof fetch>,
      Parameters<typeof fetch>
    >(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException(OPTIONS.apiKey, "TimeoutError")),
            { once: true },
          );
        }),
    );
    try {
      const pending = reportOrder({
        ...OPTIONS,
        fetchImpl,
        signal: controller.signal,
      });
      const expectation = expect(pending).rejects.toThrow(
        "Payment relay timed out",
      );
      setTimeout(() => controller.abort(), 25);
      await jest.advanceTimersByTimeAsync(25);
      await expectation;
      expect(fetchImpl.mock.calls[0][1]!.signal?.aborted).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("aborts while reading the response body", async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = async (_input, init) =>
      new Response(
        new ReadableStream({
          start(stream) {
            init?.signal?.addEventListener(
              "abort",
              () =>
                stream.error(new DOMException(OPTIONS.apiKey, "AbortError")),
              { once: true },
            );
          },
        }),
      );
    const pending = reportOrder({
      ...OPTIONS,
      fetchImpl,
      signal: controller.signal,
    });
    const expectation = expect(pending).rejects.toThrow(
      "Payment relay timed out",
    );
    controller.abort();
    await expectation;
  });

  it("rejects network failure without retrying or exposing transport secrets", async () => {
    const fetchImpl = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockRejectedValue(new Error(OPTIONS.apiKey));
    const error = await reportOrder({ ...OPTIONS, fetchImpl }).catch(
      (caught: unknown) => caught,
    );
    expect(String(error)).toBe("RelayTransportError: Payment relay failed");
    expect(
      JSON.stringify(error, Object.getOwnPropertyNames(error)),
    ).not.toContain(OPTIONS.apiKey);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([200, 409])(
    "handles invalid JSON at HTTP %i without echoing it",
    async (status) => {
      const fetchImpl: typeof fetch = async () =>
        new Response(OPTIONS.apiKey, { status });
      const error = await reportOrder({ ...OPTIONS, fetchImpl }).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(OPTIONS.apiKey);
      if (status === 409) {
        expect(error).toBeInstanceOf(RelayHttpError);
        expect(error).toMatchObject({ status, code: "unrecognized" });
      }
    },
  );

  it.each([
    null,
    {},
    { outcome: "placed" },
    { outcome: "placed", merchantOrderRef: " " },
    { outcome: OPTIONS.apiKey },
    PLACED,
    { order: null },
    { order: [] },
    { order: { ...PLACED, outcome: "unknown" } },
    { order: { ...PLACED, merchantOrderRef: null } },
    { order: { ...PLACED, merchantOrderRef: " " } },
    { order: { ...PLACED, merchantOrderRef: 42 } },
    { order: { ...PLACED, reportedAt: undefined } },
    { order: { ...PLACED, reportedAt: null } },
    { order: { ...PLACED, reportedAt: 42 } },
    { order: { ...PLACED, reportedAt: "not-a-date" } },
    { order: { ...PLACED, reportedAt: "2026-12-04" } },
    { order: { outcome: "not_placed", reportedAt: REPORTED_AT } },
    {
      order: {
        outcome: "not_placed",
        merchantOrderRef: 42,
        reportedAt: REPORTED_AT,
      },
    },
  ])("rejects malformed success %p without echoing its body", async (body) => {
    const error = await reportOrder({
      ...OPTIONS,
      fetchImpl: answering(body),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TypeError);
    expect(error).toMatchObject({
      message: "Order report returned an invalid response",
    });
    expect(String(error)).not.toContain(OPTIONS.apiKey);
  });
});
