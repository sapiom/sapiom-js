import type { RelayRequest, RelayResponse } from "./contract.js";
import type { PaymentRelay } from "./relay.js";
import { RelayTransfers } from "./relay-transfers.js";

const request: RelayRequest = {
  injectionRef: "injection",
  pageOrigin: "https://store.example",
  request: {
    method: "POST",
    url: "https://store.example/pay",
    headers: {},
    body: "{}",
  },
  idempotencyKey: "same-pause",
};

it("keeps a shared send alive until its last distinct waiter leaves", async () => {
  let signal: AbortSignal | undefined;
  const relay: PaymentRelay["relay"] = jest.fn((_request, options) => {
    signal = options?.signal;
    return new Promise<RelayResponse>((_, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  });
  const transfers = new RelayTransfers({ relay: { relay } }, 1000);
  const first = transfers.acquire(request, 1);
  const second = transfers.acquire(request, 2);
  if (!first || !second) throw new Error("unexpected flight conflict");
  expect(second.requestOrdinal).toBe(1);
  first.release();
  first.release();
  expect(signal?.aborted).toBe(false);
  second.release();
  expect(signal?.aborted).toBe(true);
  await expect(second.promise).rejects.toThrow("aborted");
  expect(relay).toHaveBeenCalledTimes(1);
});

it("keeps an unknown key fenced after its last waiter leaves", async () => {
  const relay = jest.fn(
    async (): Promise<RelayResponse> => ({ outcome: "unknown" }),
  );
  const transfers = new RelayTransfers({ relay: { relay } }, 1000);
  for (const ordinal of [1, 2]) {
    const flight = transfers.acquire(request, ordinal);
    if (!flight) throw new Error("unexpected flight conflict");
    expect(await flight.promise).toEqual({ outcome: "unknown" });
    flight.release();
  }
  expect(relay).toHaveBeenCalledTimes(1);
});
