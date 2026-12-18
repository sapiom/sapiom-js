import {
  httpPaymentRelay,
  reportOrder,
  reportOutcome,
  RelayHttpError,
  type ReportOrderOptions,
  type ReportOutcomeOptions,
} from "./index";

const OPTIONS = {
  baseUrl: "https://api.example/prefix/",
  apiKey: "test-order-key",
  transactionId: "tx/order",
  status: "placed",
  orderNumber: "ORDER-123",
} as const;

const REPORTED_AT = "2026-12-04T07:07:35.099Z";
const PLACED = {
  status: "placed",
  orderNumber: "ORDER-123",
  charged: null,
  screenshot: null,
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
          status: "placed",
          orderNumber: "ORDER-123",
        }),
      }),
    );
  });

  it.each([undefined, "", " \t\n", 42, null])(
    "rejects invalid placed reference %p before fetch",
    async (orderNumber) => {
      const fetchImpl = answering({});
      await expect(
        reportOrder({
          ...OPTIONS,
          orderNumber,
          fetchImpl,
        } as unknown as ReportOrderOptions),
      ).rejects.toBeInstanceOf(TypeError);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it("allows not_placed without a reference", async () => {
    const result = {
      status: "not_placed",
      orderNumber: null,
      charged: null,
      screenshot: null,
      reportedAt: REPORTED_AT,
    };
    const fetchImpl = answering({ order: result });
    await expect(
      reportOrder({
        ...OPTIONS,
        status: "not_placed",
        orderNumber: undefined,
        fetchImpl,
      }),
    ).resolves.toEqual(result);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      status: "not_placed",
    });
  });

  it("allows an optional reference for not_placed", async () => {
    const result = {
      status: "not_placed",
      orderNumber: "ORDER-123",
      charged: null,
      screenshot: null,
      reportedAt: REPORTED_AT,
    };
    const fetchImpl = answering({ order: result });
    await expect(
      reportOrder({ ...OPTIONS, status: "not_placed", fetchImpl }),
    ).resolves.toEqual(result);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      status: "not_placed",
      orderNumber: "ORDER-123",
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

  it("rejects an unsupported status before fetch", async () => {
    const fetchImpl = answering({});
    await expect(
      reportOrder({
        ...OPTIONS,
        status: "unknown",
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
    const previous = process.env.SAPIOM_ALLOW_INSECURE_HTTP;
    delete process.env.SAPIOM_ALLOW_INSECURE_HTTP;
    try {
      const fetchImpl = answering({});
      await expect(
        reportOrder({ ...OPTIONS, baseUrl, fetchImpl }),
      ).rejects.toThrow();
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.SAPIOM_ALLOW_INSECURE_HTTP;
      else process.env.SAPIOM_ALLOW_INSECURE_HTTP = previous;
    }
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
      ).resolves.toMatchObject({ status: "placed" });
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
      ).resolves.toMatchObject({ status: "placed" });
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
    { status: "placed" },
    { status: "placed", orderNumber: " " },
    { status: OPTIONS.apiKey },
    PLACED,
    { order: null },
    { order: [] },
    { order: { ...PLACED, status: "unknown" } },
    { order: { ...PLACED, orderNumber: null } },
    { order: { ...PLACED, orderNumber: " " } },
    { order: { ...PLACED, orderNumber: 42 } },
    { order: { ...PLACED, reportedAt: undefined } },
    { order: { ...PLACED, reportedAt: null } },
    { order: { ...PLACED, reportedAt: 42 } },
    { order: { ...PLACED, reportedAt: "not-a-date" } },
    { order: { ...PLACED, reportedAt: "2026-12-04" } },
    { order: { status: "not_placed", reportedAt: REPORTED_AT } },
    {
      order: {
        status: "not_placed",
        orderNumber: 42,
        charged: null,
        screenshot: null,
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

const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120,
  156, 99, 96, 96, 96, 0, 0, 0, 4, 0, 1, 246, 23, 56, 85, 0, 0, 0, 0, 73, 69,
  78, 68, 174, 66, 96, 130,
]);
const JPEG = Uint8Array.from([
  255,
  216,
  255,
  219,
  0,
  67,
  0,
  ...Array<number>(64).fill(1),
  255,
  192,
  0,
  11,
  8,
  0,
  1,
  0,
  1,
  1,
  1,
  17,
  0,
  255,
  196,
  0,
  20,
  0,
  1,
  ...Array<number>(15).fill(0),
  0,
  255,
  196,
  0,
  20,
  16,
  1,
  ...Array<number>(15).fill(0),
  0,
  255,
  218,
  0,
  8,
  1,
  1,
  0,
  0,
  63,
  0,
  63,
  255,
  217,
]);
const PNG_BASE64 = Buffer.from(PNG).toString("base64");

function requestBody(fetchImpl: ReturnType<typeof answering>) {
  return JSON.parse(fetchImpl.mock.calls[0][1]!.body as string);
}

async function rejectsWithoutRequest(extra: Record<string, unknown>) {
  const fetchImpl = answering({ order: PLACED });
  await expect(
    reportOrder({ ...OPTIONS, ...extra, fetchImpl } as ReportOrderOptions),
  ).rejects.toBeInstanceOf(TypeError);
  expect(fetchImpl).not.toHaveBeenCalled();
}

describe("locked order contract", () => {
  it("trims the order number and serializes charged and screenshot without extras", async () => {
    const charged = {
      amount: "12.3456",
      currency: "EUR",
      matchesPaymentCurrency: false,
      exceedsAuthorized: null,
    };
    const screenshot = {
      contentType: "image/png",
      bytes: PNG.length,
      sha256: "a".repeat(64),
    };
    const fetchImpl = answering({
      order: {
        ...PLACED,
        charged,
        screenshot: { ...screenshot, objectKey: "private" },
      },
    });
    await expect(
      reportOrder({
        ...OPTIONS,
        orderNumber: " ORDER-123 ",
        charged,
        screenshot: { contentType: "image/png", data: PNG },
        fetchImpl,
      }),
    ).resolves.toEqual({ ...PLACED, charged, screenshot });
    expect(requestBody(fetchImpl)).toEqual({
      status: "placed",
      orderNumber: "ORDER-123",
      charged: { amount: "12.3456", currency: "EUR" },
      screenshot: { contentType: "image/png", data: PNG_BASE64 },
    });
  });

  it.each([true, false])(
    "parses same-currency exceedsAuthorized %p",
    async (exceedsAuthorized) => {
      const charged = {
        amount: "1",
        currency: "USD",
        matchesPaymentCurrency: true,
        exceedsAuthorized,
      };
      await expect(
        reportOrder({
          ...OPTIONS,
          fetchImpl: answering({ order: { ...PLACED, charged } }),
        }),
      ).resolves.toEqual({ ...PLACED, charged });
    },
  );

  it.each([
    ["image/png", PNG],
    ["image/jpeg", JPEG],
    ["image/png", Buffer.from(PNG)],
    ["image/png", PNG_BASE64],
  ] as const)("accepts %s bytes or base64", async (contentType, data) => {
    const fetchImpl = answering({ order: PLACED });
    await reportOrder({
      ...OPTIONS,
      screenshot: { contentType, data },
      fetchImpl,
    });
    expect(requestBody(fetchImpl).screenshot).toEqual({
      contentType,
      data: Buffer.from(
        typeof data === "string" ? Buffer.from(data, "base64") : data,
      ).toString("base64"),
    });
  });

  it("accepts a screenshot with not_placed", async () => {
    const fetchImpl = answering({
      order: { ...PLACED, status: "not_placed", orderNumber: null },
    });
    await reportOrder({
      ...OPTIONS,
      status: "not_placed",
      orderNumber: undefined,
      screenshot: { contentType: "image/png", data: PNG },
      fetchImpl,
    });
    expect(requestBody(fetchImpl)).toEqual({
      status: "not_placed",
      screenshot: { contentType: "image/png", data: PNG_BASE64 },
    });
  });

  it("snapshots report fields before awaiting page capture", async () => {
    let finish!: (data: Uint8Array) => void;
    const capture = new Promise<Uint8Array>((resolve) => {
      finish = resolve;
    });
    const page = { screenshot: jest.fn().mockReturnValue(capture) };
    const fetchImpl = answering({ order: PLACED });
    const options: ReportOrderOptions = {
      ...OPTIONS,
      charged: { amount: "1", currency: "USD" },
      screenshot: { page },
      fetchImpl,
    };
    const pending = reportOrder(options);
    expect(page.screenshot).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    Object.assign(options, {
      status: "not_placed",
      orderNumber: " ",
      baseUrl: "https://changed.example",
      apiKey: "changed-key",
      transactionId: "changed-transaction",
      screenshot: { contentType: "image/jpeg", data: "invalid" },
    });
    options.charged!.amount = "0";
    options.charged!.currency = "eur";
    finish(PNG);
    await pending;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(
      "https://api.example/prefix/v1/transactions/tx%2Forder/order",
    );
    expect(fetchImpl.mock.calls[0][1]!.headers).toHaveProperty(
      "x-api-key",
      OPTIONS.apiKey,
    );
    expect(requestBody(fetchImpl)).toEqual({
      status: "placed",
      orderNumber: "ORDER-123",
      charged: { amount: "1", currency: "USD" },
      screenshot: { contentType: "image/png", data: PNG_BASE64 },
    });
  });

  it("captures only the visible Playwright viewport as PNG", async () => {
    const page = { screenshot: jest.fn().mockResolvedValue(Buffer.from(PNG)) };
    const fetchImpl = answering({ order: PLACED });
    await reportOrder({ ...OPTIONS, screenshot: { page }, fetchImpl });
    expect(page.screenshot).toHaveBeenCalledWith({
      type: "png",
      fullPage: false,
    });
    expect(requestBody(fetchImpl).screenshot).toEqual({
      contentType: "image/png",
      data: PNG_BASE64,
    });
  });

  it.each([undefined, "session-fixture"])(
    "captures CDP with session %p",
    async (sessionId) => {
      const page = { send: jest.fn().mockResolvedValue({ data: PNG_BASE64 }) };
      const fetchImpl = answering({ order: PLACED });
      await reportOrder({
        ...OPTIONS,
        screenshot: { page, sessionId },
        fetchImpl,
      });
      expect(page.send.mock.calls).toEqual([
        [
          "Page.captureScreenshot",
          { format: "png" },
          ...(sessionId === undefined ? [] : [sessionId]),
        ],
      ]);
      expect(requestBody(fetchImpl).screenshot.data).toBe(PNG_BASE64);
    },
  );

  it("sanitizes page capture errors before any request", async () => {
    const page = {
      screenshot: jest.fn().mockRejectedValue(new Error(OPTIONS.apiKey)),
    };
    const fetchImpl = answering({});
    const error = await reportOrder({
      ...OPTIONS,
      screenshot: { page },
      fetchImpl,
    }).catch((error: unknown) => error);
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).not.toContain(OPTIONS.apiKey);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["x".repeat(129), "a\0b", "\ud800", "\udc00"])(
    "rejects invalid order number %p",
    async (orderNumber) => {
      await rejectsWithoutRequest({ orderNumber });
    },
  );

  it("accepts the 128 character order number boundary and paired surrogates", async () => {
    for (const orderNumber of ["x".repeat(128), "order-\ud83d\ude00"]) {
      const fetchImpl = answering({ order: { ...PLACED, orderNumber } });
      await expect(
        reportOrder({ ...OPTIONS, orderNumber, fetchImpl }),
      ).resolves.toMatchObject({ orderNumber });
    }
  });

  it.each([
    "0",
    "0.0000",
    "-1",
    "1e2",
    "1.",
    ".1",
    "1.00000",
    "1234567890123",
    " 1",
    1,
    null,
  ])("rejects invalid charged amount %p", async (amount) => {
    await rejectsWithoutRequest({ charged: { amount, currency: "USD" } });
  });

  it.each(["usd", "US", "USDD", "US1", null, 123])(
    "rejects invalid currency %p",
    async (currency) => {
      await rejectsWithoutRequest({ charged: { amount: "1", currency } });
    },
  );

  it.each(["USD", "EUR", "JPY", "BHD"])(
    "accepts supported currency %s",
    async (currency) => {
      const charged = {
        amount: "1",
        currency,
        matchesPaymentCurrency: true,
        exceedsAuthorized: false,
      };
      const fetchImpl = answering({ order: { ...PLACED, charged } });
      await expect(
        reportOrder({ ...OPTIONS, charged, fetchImpl }),
      ).resolves.toMatchObject({ charged });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(requestBody(fetchImpl).charged).toEqual({ amount: "1", currency });
    },
  );

  it.each(["USQ", "ZWG"])(
    "leaves currency membership to the backend for %s",
    async (currency) => {
      // The host's Intl currency list differs between Node versions, so only the shape is checked here.
      const fetchImpl = answering(
        { code: "INVALID_REPORT", retryable: false },
        400,
      );
      await expect(
        reportOrder({
          ...OPTIONS,
          charged: { amount: "1", currency },
          fetchImpl,
        }),
      ).rejects.toMatchObject({ status: 400, code: "invalid_report" });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(requestBody(fetchImpl).charged.currency).toBe(currency);
    },
  );

  it.each(["0.0001", "999999999999.9999", "0001"])(
    "accepts amount boundary %s",
    async (amount) => {
      const fetchImpl = answering({ order: PLACED });
      await reportOrder({
        ...OPTIONS,
        charged: { amount, currency: "USD" },
        fetchImpl,
      });
      expect(requestBody(fetchImpl).charged.amount).toBe(amount);
    },
  );

  it("rejects charged for not_placed", async () => {
    await rejectsWithoutRequest({
      status: "not_placed",
      charged: { amount: "1", currency: "USD" },
    });
  });

  it.each([
    { contentType: "image/png", data: JPEG },
    { contentType: "image/jpeg", data: PNG },
    { contentType: "image/gif", data: PNG },
    { contentType: "image/png", data: Uint8Array.from([0, 1, 2]) },
    { contentType: "image/png", data: "not base64!" },
    { contentType: "image/png", data: PNG_BASE64 + "\n" },
    { contentType: "image/png", data: "AB==" },
    { contentType: "image/png", data: "" },
    { contentType: "image/png", data: null },
    { page: {} },
    { page: { send: async () => ({}) } },
    null,
  ])("rejects invalid screenshot %p", async (screenshot) => {
    await rejectsWithoutRequest({ screenshot });
  });

  it("sends a signature-only PNG and surfaces backend invalid_screenshot", async () => {
    const data = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const fetchImpl = answering({ code: "invalid_screenshot" }, 400);
    const result = reportOrder({
      ...OPTIONS,
      screenshot: { contentType: "image/png", data },
      fetchImpl,
    });
    await expect(result).rejects.toBeInstanceOf(RelayHttpError);
    await expect(result).rejects.toMatchObject({
      status: 400,
      code: "invalid_screenshot",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(requestBody(fetchImpl).screenshot).toEqual({
      contentType: "image/png",
      data: Buffer.from(data).toString("base64"),
    });
  });

  it.each([false, true])("accepts exactly 2 MiB, base64 %p", async (base64) => {
    const bytes = Buffer.alloc(2 * 1024 * 1024);
    bytes.set(PNG);
    const fetchImpl = answering({ order: PLACED });
    await reportOrder({
      ...OPTIONS,
      screenshot: {
        contentType: "image/png",
        data: base64 ? bytes.toString("base64") : bytes,
      },
      fetchImpl,
    });
    expect(
      Buffer.from(requestBody(fetchImpl).screenshot.data, "base64").length,
    ).toBe(bytes.length);
  });

  it.each([false, true])(
    "rejects 2 MiB plus one byte, base64 %p",
    async (base64) => {
      const bytes = Buffer.alloc(2 * 1024 * 1024 + 1);
      bytes.set(PNG);
      await rejectsWithoutRequest({
        screenshot: {
          contentType: "image/png",
          data: base64 ? bytes.toString("base64") : bytes,
        },
      });
    },
  );

  it.each([
    [400, "INVALID_SCREENSHOT", false],
    [503, "SCREENSHOT_STORAGE_UNAVAILABLE", true],
    [409, "NOT_AWAITING_ORDER", false],
    [409, "PURCHASE_ENDED", false],
  ])("maps %i %s and retryability", async (status, code, retryable) => {
    await expect(
      reportOrder({
        ...OPTIONS,
        fetchImpl: answering({ code, retryable }, status),
      }),
    ).rejects.toMatchObject({ status, code: code.toLowerCase(), retryable });
  });

  it.each([
    { charged: undefined },
    { screenshot: undefined },
    {
      charged: {
        amount: "0",
        currency: "USD",
        matchesPaymentCurrency: true,
        exceedsAuthorized: false,
      },
    },
    {
      charged: {
        amount: "1",
        currency: "USD",
        matchesPaymentCurrency: false,
        exceedsAuthorized: false,
      },
    },
    {
      charged: {
        amount: "1",
        currency: "USD",
        matchesPaymentCurrency: true,
        exceedsAuthorized: null,
      },
    },
    { screenshot: { contentType: "image/png", bytes: 1, sha256: "bad" } },
    {
      screenshot: {
        contentType: "image/png",
        bytes: 2 * 1024 * 1024 + 1,
        sha256: "a".repeat(64),
      },
    },
    {
      screenshot: {
        contentType: "image/png",
        bytes: 1.5,
        sha256: "a".repeat(64),
      },
    },
    {
      screenshot: {
        contentType: "image/gif",
        bytes: 1,
        sha256: "a".repeat(64),
      },
    },
  ])("rejects invalid stored charged or screenshot %p", async (extra) => {
    await expect(
      reportOrder({
        ...OPTIONS,
        fetchImpl: answering({ order: { ...PLACED, ...extra } }),
      }),
    ).rejects.toThrow("Order report returned an invalid response");
  });
});

it("rejects the unreleased legacy report names without a request", async () => {
  await rejectsWithoutRequest({
    status: undefined,
    orderNumber: undefined,
    outcome: "placed",
    merchantOrderRef: "ORDER-123",
  });
});

it.each([undefined, "true", 1, null])(
  "does not invent retryability from %p",
  async (retryable) => {
    const error = await reportOrder({
      ...OPTIONS,
      fetchImpl: answering({ code: "INVALID_REPORT", retryable }, 400),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RelayHttpError);
    expect(error).not.toHaveProperty("retryable");
  },
);

describe("reportOutcome", () => {
  const options = {
    baseUrl: OPTIONS.baseUrl,
    apiKey: OPTIONS.apiKey,
    transactionId: OPTIONS.transactionId,
  };
  const paymentTransactionId = "00000000-0000-4000-8000-000000000001";
  const injectionRef = "00000000-0000-4000-8000-000000000002";
  const reportId = "00000000-0000-4000-8000-000000000003";
  const receipt = (status: ReportOutcomeOptions["status"]) => ({
    order: { ...PLACED, status, orderNumber: null },
    version: "v2",
    reportedOutcome: { status, source: "agent", reportedAt: REPORTED_AT },
    nextAction:
      status === "unknown"
        ? { type: "reconcile_checkout", actor: "human" }
        : { type: "none", actor: "none" },
  });

  it.each([
    { status: "placed" },
    {
      status: "placed",
      orderNumber: "ORD-1",
      charged: { amount: "12", currency: "USD" },
    },
    { status: "not_placed", blocker: "captcha", finalize: true },
    { status: "unknown", stage: "submitted" },
  ] as const)(
    "reports $status on the original payment attempt",
    async (input) => {
      const result = receipt(input.status);
      const fetchImpl = answering(result);
      await expect(
        reportOutcome({
          ...options,
          paymentTransactionId,
          ...input,
          fetchImpl,
        }),
      ).resolves.toEqual(result);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(fetchImpl.mock.calls[0][0]).toBe(
        "https://api.example/prefix/v1/transactions/tx%2Forder/order",
      );
      expect(requestBody(fetchImpl)).toEqual({
        paymentTransactionId,
        ...input,
      });
    },
  );

  it("normalizes nullable optional fields when the caller omitted the report ID", async () => {
    const expected = receipt("not_placed");
    const fetchImpl = answering({
      ...expected,
      reportId: null,
      reportedOutcome: {
        ...expected.reportedOutcome,
        orderNumber: null,
        charged: null,
        stage: null,
        blocker: null,
      },
      nextAction: {
        ...expected.nextAction,
        reason: null,
        message: null,
        retryAfterSeconds: null,
      },
    });
    await expect(
      reportOutcome({
        ...options,
        paymentTransactionId,
        status: "not_placed",
        fetchImpl,
      }),
    ).resolves.toEqual(expected);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("preserves the original report ID when the server normalizes UUID case", async () => {
    const original = "ABCD1234-0000-4000-8000-00000000000F";
    const fetchImpl = answering({
      ...receipt("unknown"),
      reportId: original.toLowerCase(),
    });
    const result = await reportOutcome({
      ...options,
      injectionRef,
      reportId: original,
      status: "unknown",
      fetchImpl,
    });
    expect(result.reportId).toBe(original);
    expect(requestBody(fetchImpl)).toMatchObject({ reportId: original });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    { type: "update_checkout", actor: "system" },
    { type: "wait", actor: "agent" },
    { type: "wait", actor: "system", stage: "pending_review" },
    { type: "wait", actor: "system", blocker: "new_blocker" },
  ])(
    "preserves the receipt and asks for human review on unfamiliar vocabulary (%#)",
    async ({ type, actor, ...extra }) => {
      const result = receipt("unknown");
      const fetchImpl = answering({
        ...result,
        reportedOutcome: { ...result.reportedOutcome, ...extra },
        nextAction: {
          type,
          actor,
          message: "unrecognized",
          retryAfterSeconds: 1,
        },
      });
      await expect(
        reportOutcome({
          ...options,
          injectionRef,
          status: "unknown",
          fetchImpl,
        }),
      ).resolves.toStrictEqual(result);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the strongest result when an uncertain report is replayed after confirmation", async () => {
    const result = { ...receipt("placed"), reportId, order: PLACED };
    const fetchImpl = answering({
      ...result,
      order: { ...PLACED, private: "ignore" },
    });
    await expect(
      reportOutcome({
        ...options,
        injectionRef,
        reportId,
        status: "unknown",
        fetchImpl,
      }),
    ).resolves.toEqual(result);
    expect(requestBody(fetchImpl)).toEqual({
      injectionRef,
      reportId,
      status: "unknown",
    });
  });

  it("recovers the placed order and reported total without exposing extra fields", async () => {
    const placed = receipt("placed");
    const charged = { amount: "12.50", currency: "USD" };
    const order = {
      ...PLACED,
      charged: {
        ...charged,
        matchesPaymentCurrency: true,
        exceedsAuthorized: false,
      },
    };
    const reportedOutcome = {
      ...placed.reportedOutcome,
      orderNumber: order.orderNumber,
      charged,
    };
    const fetchImpl = answering({
      ...placed,
      order,
      reportedOutcome: {
        ...reportedOutcome,
        charged: { ...charged, private: "ignore" },
      },
    });
    await expect(
      reportOutcome({
        ...options,
        injectionRef,
        status: "unknown",
        fetchImpl,
      }),
    ).resolves.toStrictEqual({ ...placed, order, reportedOutcome });
  });

  it.each([
    { status: "unknown", extra: { orderNumber: PLACED.orderNumber } },
    {
      status: "not_placed",
      extra: { charged: { amount: "12", currency: "USD" } },
    },
    { status: "placed", extra: { orderNumber: "different" } },
    { status: "placed", extra: { charged: { amount: "12", currency: "USD" } } },
  ] as const)(
    "rejects conflicting receipt details for $status",
    async ({ status, extra }) => {
      const result = receipt(status);
      const fetchImpl = answering({
        ...result,
        order: status === "placed" ? PLACED : result.order,
        reportedOutcome: { ...result.reportedOutcome, ...extra },
      });
      await expect(
        reportOutcome({
          ...options,
          injectionRef,
          status: "unknown",
          fetchImpl,
        }),
      ).rejects.toThrow("Do not pay again");
    },
  );

  it("sends only the named evidence with the screenshot and accepts a stopped checkout", async () => {
    const result = {
      ...receipt("not_placed"),
      reportId,
      nextAction: {
        type: "blocked",
        actor: "none",
        reason: "checkout_stopped",
        message: "Checkout stopped",
      },
    };
    const fetchImpl = answering(result);
    const evidence = {
      injectionRef,
      reportId,
      status: "not_placed",
      stage: "payment",
      blocker: "other",
      runId: "00000000-0000-4000-8000-000000000004",
      requestId: "00000000-0000-4000-8000-000000000005",
      observedAt: REPORTED_AT,
      details: "Card entry blocked",
      sdkReason: "placeholder_not_sent",
      provenance: "processor_response",
      processorCode: "invalid",
      processorReference: "test-reference",
      processorReason: "Missing field",
      processorEvidenceSource: "merchant_response",
      screenshotSha256: "a".repeat(64),
      evidenceReference: "00000000-0000-4000-8000-000000000006",
    } as const;
    const input = {
      ...options,
      ...evidence,
      fetchImpl,
      extra: "private",
      screenshot: { contentType: "image/png" as const, data: PNG },
    };
    await expect(reportOutcome(input)).resolves.toEqual(result);
    expect(requestBody(fetchImpl)).toEqual({
      ...evidence,
      screenshot: { contentType: "image/png", data: PNG_BASE64 },
    });
  });

  it.each([
    { injectionRef: undefined },
    { paymentTransactionId },
    { injectionRef: "bad" },
    { reportId: "bad" },
    { requestId: "bad" },
    { runId: "bad" },
    { finalize: true },
    { status: "not_placed", finalize: false },
    { blocker: "unsupported" },
    { stage: "done" },
    { details: "a\0b" },
    { observedAt: "yesterday" },
    { sdkReason: "raw message" },
    { processorCode: "invalid code" },
    { processorReason: "a".repeat(257) },
    { screenshotSha256: "invalid" },
    { evidenceReference: "invalid" },
    { observedAt: "2026-12-04T07:07:35.123456789012345678901Z" },
    { screenshot: { contentType: "image/png", data: PNG } },
  ])("refuses invalid outcome fields before fetch (%#)", async (extra) => {
    const fetchImpl = answering({});
    const input = {
      ...options,
      injectionRef,
      status: "unknown",
      ...extra,
      fetchImpl,
    };
    await expect(
      reportOutcome(input as ReportOutcomeOptions),
    ).rejects.toBeInstanceOf(TypeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    { nextAction: { type: "payment_ready", actor: "agent" } },
    { nextAction: { type: "wait" } },
    { nextAction: { type: null, actor: "human" } },
    { reportedOutcome: { ...receipt("unknown").reportedOutcome, stage: 123 } },
    { reportedOutcome: { ...receipt("unknown").reportedOutcome, blocker: "" } },
    { nextAction: { type: "none", actor: "none" } },
    { nextAction: { type: "wait", actor: "system", retryAfterSeconds: -1 } },
    { reportId: injectionRef },
    { reportId: undefined },
    { reportId: null },
    { order: PLACED },
  ])(
    "rejects inconsistent responses without resubmitting (%#)",
    async (extra) => {
      const fetchImpl = answering({
        ...receipt("unknown"),
        reportId,
        ...extra,
      });
      await expect(
        reportOutcome({
          ...options,
          injectionRef,
          reportId,
          status: "unknown",
          fetchImpl,
        }),
      ).rejects.toThrow("Do not pay again");
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the old wire format even if an existing caller has extra fields", async () => {
    const fetchImpl = answering({ ...receipt("placed"), order: PLACED });
    const input = {
      ...OPTIONS,
      fetchImpl,
      injectionRef,
      reportId,
      stage: "confirmed",
      finalize: true,
    };
    await expect(reportOrder(input)).resolves.toStrictEqual(PLACED);
    expect(requestBody(fetchImpl)).toEqual({
      status: "placed",
      orderNumber: OPTIONS.orderNumber,
    });
  });
});
