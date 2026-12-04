import { reportOrder, RelayHttpError, type ReportOrderOptions } from "./index";

const OPTIONS = {
  baseUrl: "https://api.example/prefix/",
  apiKey: "test-order-key",
  transactionId: "tx/order",
  outcome: "placed",
  merchantOrderRef: "ORDER-123",
} as const;

function answering(body: unknown, status = 200) {
  return jest
    .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

describe("reportOrder public API", () => {
  it("POSTs only the report with authentication and returns the accepted fields", async () => {
    const result = { outcome: "placed", merchantOrderRef: "ORDER-123" };
    const fetchImpl = answering({ ...result, extra: "ignored" });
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
        body: JSON.stringify(result),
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
    const fetchImpl = answering({ outcome: "not_placed" });
    await expect(
      reportOrder({
        ...OPTIONS,
        outcome: "not_placed",
        merchantOrderRef: undefined,
        fetchImpl,
      }),
    ).resolves.toEqual({ outcome: "not_placed" });
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual({
      outcome: "not_placed",
    });
  });

  it("allows an optional reference for not_placed", async () => {
    const result = { outcome: "not_placed", merchantOrderRef: "ORDER-123" };
    const fetchImpl = answering(result);
    await expect(
      reportOrder({ ...OPTIONS, outcome: "not_placed", fetchImpl }),
    ).resolves.toEqual(result);
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toEqual(
      result,
    );
  });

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
  ])("sanitizes server code %p", async (code) => {
    await expect(
      reportOrder({ ...OPTIONS, fetchImpl: answering({ code }, 409) }),
    ).rejects.toMatchObject({ code: "unrecognized" });
  });

  it("preserves a code at the 48 character limit", async () => {
    const code = "a".repeat(48);
    await expect(
      reportOrder({ ...OPTIONS, fetchImpl: answering({ code }, 404) }),
    ).rejects.toMatchObject({ code });
  });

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
        reportOrder({ ...OPTIONS, baseUrl, fetchImpl: answering(OPTIONS) }),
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
          fetchImpl: answering(OPTIONS),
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
    const fetchImpl = answering(OPTIONS);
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

  it.each([301, 302, 303, 307, 308])(
    "refuses redirect %i without following it",
    async (status) => {
      const fetchImpl = answering({}, status);
      await expect(reportOrder({ ...OPTIONS, fetchImpl })).rejects.toThrow(
        "refused a redirect",
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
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
  ])("rejects malformed success %p without echoing its body", async (body) => {
    const error = await reportOrder({
      ...OPTIONS,
      fetchImpl: answering(body),
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(OPTIONS.apiKey);
  });
});
