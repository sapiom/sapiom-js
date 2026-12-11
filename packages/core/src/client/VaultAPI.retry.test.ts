import { CredentialChannelError } from "@sapiom/analytics-core/credential";
import { readVault } from "./vault-read-retry";
import { HttpClient, HttpResponseError, HttpTimeoutError } from "./HttpClient";
import { SapiomClient } from "./SapiomClient";
import { initializeSapiomClient } from "../types/config";

const ok = () =>
  new Response(JSON.stringify({ A: "value" }), {
    headers: { "content-type": "application/json" },
  });
const failure = (status = 503) => new Response("unavailable", { status });

describe("Vault read retry budget", () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, "random").mockReturnValue(0.5);
    fetchMock = jest.fn();
    global.fetch = fetchMock;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  function client(budgetMs = 120_000) {
    return new SapiomClient({
      apiKey: "sk_test",
      vaultReadRetry: { budgetMs },
    });
  }

  it("recovers from a 100-second outage within the default budget with capped backoff", async () => {
    const times: number[] = [];
    fetchMock.mockImplementation(async () => {
      times.push(performance.now());
      return performance.now() < 100_000 ? failure() : ok();
    });
    const pending = new SapiomClient({ apiKey: "sk_test" }).vault.getAll("ref");
    await jest.advanceTimersByTimeAsync(105_000);
    await expect(pending).resolves.toEqual({ A: "value" });
    expect(times.at(-1)).toBeGreaterThanOrEqual(100_000);
    expect(times.at(-1)).toBeLessThan(120_000);
    expect(times.length).toBeGreaterThan(3);
    expect(times.slice(1).every((t, i) => t - times[i] <= 5_000)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([250, 180_000])(
    "bounds all attempts and delays to %i ms",
    async (budgetMs) => {
      fetchMock.mockImplementation(async () => failure());
      const pending = client(budgetMs)
        .vault.getAll("ref")
        .catch((e) => e);
      await jest.advanceTimersByTimeAsync(budgetMs);
      expect(await pending).toBeInstanceOf(Error);
      const count = fetchMock.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);
      expect(fetchMock).toHaveBeenCalledTimes(count);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it.each([new HttpResponseError(503, {}), new TypeError("fetch failed")])(
    "preserves the last error when a backoff wakes 1ms before the deadline: %p",
    async (lastError) => {
      const now = jest.spyOn(performance, "now");
      now
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(1999)
        .mockReturnValueOnce(1999)
        .mockReturnValue(2000);
      const request = jest
        .fn()
        .mockRejectedValueOnce(lastError)
        .mockRejectedValue(new HttpTimeoutError(1));
      const http = {
        request,
        getDefaults: () => ({ timeout: 30_000 }),
      } as unknown as HttpClient;
      const pending = readVault(http, { budgetMs: 2000 }, undefined, {
        method: "GET",
        url: "/ref",
      }).catch((e) => e);
      await jest.advanceTimersByTimeAsync(10);
      expect(await pending).toBe(lastError);
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([401, 403, 404, 422, 429])(
    "does not retry HTTP %i",
    async (status) => {
      fetchMock.mockResolvedValue(failure(status));
      await expect(client().vault.getAll("ref")).rejects.toThrow(
        `status ${status}`,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves null for a missing individual secret", async () => {
    fetchMock.mockResolvedValue(failure(404));
    await expect(client().vault.get("ref", "key")).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries network failures, without multiplying global retry attempts", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(ok());
    const pending = new SapiomClient({
      apiKey: "sk_test",
      retry: { maxAttempts: 20, baseDelayMs: 1 },
    }).vault.getMany("ref", ["A"]);
    await jest.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toEqual({ A: "value" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("propagates opt-out through integration configuration as one attempt", async () => {
    fetchMock.mockResolvedValue(failure());
    const sdk = initializeSapiomClient({
      apiKey: "sk_test",
      vaultReadRetry: false,
    });
    await expect(sdk.vault.getAll("ref")).rejects.toThrow("503");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a refused credential channel", async () => {
    const sdk = new SapiomClient({
      apiKey: "sk_test",
      servicesDomain: "http://example.com",
      allowInsecureHttp: false,
    });
    await expect(sdk.vault.getAll("ref")).rejects.toBeInstanceOf(
      CredentialChannelError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels during backoff and removes the timer", async () => {
    fetchMock.mockResolvedValue(failure());
    const controller = new AbortController();
    const pending = client()
      .vault.getAll("ref", { signal: controller.signal })
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(50);
    controller.abort(new Error("caller canceled"));
    expect(await pending).toMatchObject({ message: "caller canceled" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  function hungFetch() {
    fetchMock.mockImplementation(
      (_url, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        }),
    );
  }

  it("cancels in-flight reads without retrying", async () => {
    hungFetch();
    const controller = new AbortController();
    const pending = client()
      .vault.getAll("ref", { signal: controller.signal })
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(1);
    controller.abort(new Error("stop"));
    expect(await pending).toMatchObject({ message: "stop" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("preserves a cancellation reason that resembles a 404", async () => {
    const controller = new AbortController();
    const reason = new Error("Request failed with status 404: caller canceled");
    controller.abort(reason);
    await expect(
      client().vault.get("ref", "key", { signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("cancels a generic HTTP retry delay and clears the timer", async () => {
    fetchMock.mockResolvedValue(failure());
    const controller = new AbortController();
    const reason = new Error("stop waiting");
    const pending = client()
      .request({ url: "/test", signal: controller.signal })
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(10);
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("does not start a canceled read", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      client().vault.getAll("ref", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retries read timeouts but bounds the last attempt to the remaining budget", async () => {
    hungFetch();
    const pending = client(65_000)
      .vault.getAll("ref")
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(65_000);
    expect(await pending).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([401, 200, 503])(
    "bounds stalled %i response bodies without retrying terminal statuses",
    async (status) => {
      fetchMock.mockImplementation(async (_url, init: RequestInit) => ({
        ok: status === 200,
        status,
        headers: new Headers({ "content-type": "application/json" }),
        json: () =>
          new Promise((_resolve, reject) =>
            init.signal!.addEventListener(
              "abort",
              () => reject(new DOMException("aborted", "AbortError")),
              { once: true },
            ),
          ),
      }));
      const pending = new SapiomClient({
        apiKey: "sk_test",
        timeout: 100,
        vaultReadRetry: { budgetMs: 500 },
      }).vault
        .getAll("ref")
        .catch((e) => e);
      await jest.advanceTimersByTimeAsync(500);
      expect(await pending).toBeInstanceOf(Error);
      expect(fetchMock.mock.calls.length).toBe(status === 401 ? 1 : 2);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it("keeps configured write and non-Vault retry counts unchanged", async () => {
    fetchMock.mockImplementation(async () => failure());
    const sdk = new SapiomClient({
      apiKey: "sk_test",
      retry: { maxAttempts: 2, baseDelayMs: 20 },
    });
    const write = sdk.vault.set("ref", "key", { value: "v" }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(100);
    expect(await write).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockClear();
    const other = sdk.request({ url: "/other" }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(100);
    expect(await other).toBeInstanceOf(Error);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([0, -1, NaN, Infinity, 0.5, 2_147_483_648])(
    "rejects invalid budget %s",
    (budgetMs) => {
      expect(() => client(budgetMs)).toThrow("vaultReadRetry.budgetMs");
    },
  );
});
