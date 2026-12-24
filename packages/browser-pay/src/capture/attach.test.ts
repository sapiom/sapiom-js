import fixture from "../../test/capture/capture-plan.v2.fixture.json";
import {
  attachInterceptor,
  CaptureRulesError,
  httpPaymentRelay,
  type AttachOptions,
} from "../index";
import { loadRules } from "./attach";
import { parsePurchaseRules } from "./match";

// The public attach design binds both injection echoes to the purchase, not the hint.
const [card, clover] = fixture.rules;
const scope = {
  checkoutId: fixture.checkoutId,
  merchantOrigin: fixture.merchantOrigin,
  revision: fixture.revision,
  mode: "test" as const,
};
const now = fixture.expiresAt - 60_000;
const envelope = (plan: unknown, savedPsp = "clover") => ({
  data: { injectionRef: fixture.revision, plan, savedPsp },
});

it("orders the published selectors by hint without removing the other candidate", () => {
  const scan = (hint: string) =>
    parsePurchaseRules(envelope(fixture, hint), scope, now)?.rules.map(
      (rule) => rule.profileId,
    );
  expect(scan("clover")).toEqual(["clover", "cardconnect"]);
  expect(scan("old")).toEqual(["cardconnect", "clover"]);
});

it("caps the local lifetime at five minutes without rejecting a fast server clock", () => {
  const ahead = envelope({ ...fixture, expiresAt: now + 300_001 });
  expect(parsePurchaseRules(ahead, scope, now)?.expiresAt).toBe(now + 300_000);
  expect(parsePurchaseRules(envelope(fixture), scope, now)?.expiresAt).toBe(
    fixture.expiresAt,
  );
});

it.each([
  { version: 1 },
  { checkoutId: fixture.revision },
  { revision: fixture.checkoutId },
  { merchantOrigin: "https://other.example" },
  { mode: "live" },
  { expiresAt: now },
  { rules: [] },
  { rules: [card, card] },
  { rules: [card, { ...clover, origin: card.origin, path: card.path }] },
  { rules: [{ ...card, code: "evaluate" }] },
  { rules: [{ ...card, origin: "https://*.example" }] },
  { rules: [{ ...card, path: "/*" }] },
  {
    rules: [
      { ...card, path: "/order/:id" },
      { ...card, id: "other/pay/test/token", path: "/order/123" },
    ],
  },
  {
    rules: [
      { ...card, path: "/order/:id" },
      { ...card, id: "other/pay/test/token", path: "/order/:number" },
    ],
  },
  { rules: [{ ...card, path: "/../token" }] },
  { rules: [{ ...card, method: "DELETE" }] },
  { rules: [{ ...card, method: "GET", query: "fields" }] },
  { rules: [{ ...clover, headers: ["authorization"] }] },
  {
    rules: [
      card,
      { ...clover, source: { kind: "widget", origin: "https://*.example" } },
    ],
  },
  { rules: [{ ...clover, source: undefined }] },
  { rules: [{ ...clover, source: { ...clover.source, kind: "unwatched" } }] },
  { rules: [{ ...clover, fields: {} }] },
  { rules: [{ ...clover, fields: { "card..key": { kind: "filled" } } }] },
  {
    rules: [{ ...card, fields: { account: { kind: "base64", minBytes: 0 } } }],
  },
  { rules: [{ ...card, fields: { unique: { kind: "exact", value: 0 } } }] },
  {
    rules: [
      { ...card, fields: { account: { kind: "filled", script: "execute" } } },
    ],
  },
  {
    rules: [
      {
        ...card,
        fields: Object.fromEntries(
          Array.from({ length: 9 }, (_, i) => [String(i), { kind: "digits" }]),
        ),
      },
    ],
  },
  { rules: [{ ...card, id: "wix/widget/test/token" }] },
  {
    rules: [
      card,
      {
        ...card,
        id: "other/widget/test/token",
        frame: "future-proof",
        capability: "future-proof",
      },
    ],
  },
  { rules: [{ ...clover, capability: "json-fields-v1" }] },
  { rules: [{ ...clover, frame: "bound-child" }] },
  { rules: [clover, { ...card, source: { kind: "after", rule: clover.id } }] },
  { rules: [{ ...card, source: { kind: "after", rule: card.id } }] },
  { rules: [{ ...card, id: "cardconnect/live-tokenizer/live/token" }] },
  {
    rules: Array.from({ length: 33 }, (_, i) => ({
      ...card,
      id: `cardconnect/flow-${i}/test/token`,
      path: `/token/${i}`,
    })),
  },
])("rejects incompatible purchase plan %#", (change) => {
  expect(
    parsePurchaseRules(envelope({ ...fixture, ...change }), scope, now),
  ).toBeUndefined();
});

// A future request shape may not authorize a send or disable a known sibling.
it.each([
  { method: "PATCH" },
  { method: "REPORT-STATUS" },
  { source: { kind: "future" } },
  { mediaType: "application/xml" },
  { query: "future" },
  { query: {} },
  { query: { "": null } },
  { query: { ["n".repeat(129)]: null } },
  { query: { n: "v".repeat(513) } },
  { query: { n: false } },
  {
    query: Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [String(i), null]),
    ),
  },
  { extra: true },
  { source: { ...clover.source, kind: "future" } },
  { fields: { "card.first6": { kind: "first6", prefix: 4 } } },
  ...[
    "bt-route",
    "authorization",
    "connection",
    "proxy-authenticate",
    "host",
    "origin",
    "__proto__",
    "constructor",
    "prototype",
    "sec-fetch-site",
    "sec-ch-ua-model",
    "sec-ch-ua-platform-version",
    "sec-ch-device-memory",
    "X-Upper",
    "*",
    "x*",
    "",
    "x".repeat(129),
  ].map((name) => ({ headers: [name] })),
  { headers: ["token", "token"] },
  { headers: Array.from({ length: 32 }, (_, i) => `x-${i}`) },
])(
  "reserves unsupported rule %# without losing the known sibling",
  (change) => {
    const other = { ...clover, ...change };
    const plan = parsePurchaseRules(
      envelope({ ...fixture, rules: [card, other] }),
      scope,
      now,
    );
    expect(plan?.rules.map((r) => r.profileId)).toEqual(["cardconnect"]);
    expect(plan?.unsupportedDestinations).toEqual([
      { origin: other.origin, path: other.path, method: other.method },
    ]);
  },
);

it("reserves an unsupported save and its dependent order without disabling Clover", () => {
  const save = { ...card, fields: { account: { kind: "future" } } };
  const order = {
    ...card,
    id: "cardconnect/order/test/token",
    path: "/order",
    source: { kind: "after", rule: save.id },
  };
  const plan = parsePurchaseRules(
    envelope({ ...fixture, rules: [save, order, clover] }),
    scope,
    now,
  );
  expect(plan?.rules.map((rule) => rule.id)).toEqual([clover.id]);
  expect(plan?.unsupportedDestinations.map((route) => route.path)).toEqual([
    save.path,
    order.path,
  ]);
});

it("accepts 16 query names with bounded exact or changing values", () => {
  const query = Object.fromEntries(
    Array.from({ length: 16 }, (_, i) => [
      String(i).padStart(128, "n"),
      i === 0 ? "a".repeat(512) : null,
    ]),
  );
  expect(
    parsePurchaseRules(
      envelope({ ...fixture, rules: [{ ...clover, query }] }),
      scope,
      now,
    )?.rules[0].profileId,
  ).toBe("clover");
});

it("accepts 32 general rules with 31 exact header names, leaving one slot for origin", () => {
  const headers = [
    "x".repeat(128),
    ...Array.from({ length: 30 }, (_, i) => `x-${i}`),
  ];
  const rules = Array.from({ length: 32 }, (_, i) => ({
    ...card,
    id: `cardconnect/flow-${i}/test/token`,
    path: `/token/${i}`,
    headers,
  }));
  expect(
    parsePurchaseRules(envelope({ ...fixture, rules }), scope, now)?.rules,
  ).toHaveLength(32);
});

it("accepts a live-shaped plan only with the live purchase mode", () => {
  const response = envelope({
    ...fixture,
    mode: "live",
    rules: [
      {
        ...card,
        id: "cardconnect/live-tokenizer/live/token",
        origin: "https://fts.cardconnect.com",
      },
    ],
  });
  expect(
    parsePurchaseRules(response, { ...scope, mode: "live" }, now)?.rules[0]
      .environment,
  ).toBe("live");
  expect(parsePurchaseRules(response, scope, now)).toBeUndefined();
});

function attach(
  fetchImpl: typeof fetch,
  processorProfiles?: AttachOptions["processorProfiles"],
) {
  return attachInterceptor("ws://127.0.0.1:1", {
    placeholder: { number: "4242424242424242", injectionRef: fixture.revision },
    rules: { pageOrigin: fixture.merchantOrigin, mode: "test" },
    processorProfiles,
    relay: httpPaymentRelay({
      baseUrl: "https://api.sapiom.test",
      transactionId: fixture.checkoutId,
      apiKey: "sk_test_fixture",
      fetchImpl,
    }),
  });
}
const unavailable = "Browser Pay capture rules unavailable";
it.each([
  "404 on fresh attach",
  "oversize",
  "wrong echo",
  "empty list",
  "opposite mode",
  "invalid JSON",
  "invalid UTF-8",
])("stops before connecting to CDP: %s", async (reason) => {
  const response = envelope({ ...fixture, expiresAt: Date.now() + 60_000 });
  if (reason === "wrong echo") response.data.injectionRef = fixture.checkoutId;
  const text =
    reason === "invalid JSON"
      ? "private diagnostics"
      : JSON.stringify(response) +
        (reason === "oversize" ? " ".repeat(65536) : "");
  const fetchImpl = jest.fn(
    async () =>
      new Response(reason === "invalid UTF-8" ? Uint8Array.of(255) : text, {
        status: reason === "404 on fresh attach" ? 404 : 200,
      }),
  );
  await expect(
    attach(
      fetchImpl,
      reason === "empty list"
        ? []
        : reason === "opposite mode"
          ? [{ profileId: "clover", environment: "live" }]
          : undefined,
    ),
  ).rejects.toMatchObject({
    name: "CaptureRulesError",
    retryable: false,
    message: unavailable,
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it("preserves a custom relay’s retryable rule lookup failure", async () => {
  const failure = new CaptureRulesError(true);
  await expect(
    attachInterceptor("ws://127.0.0.1:1", {
      placeholder: {
        number: "4242424242424242",
        injectionRef: fixture.revision,
      },
      rules: { pageOrigin: fixture.merchantOrigin, mode: "test" },
      relay: {
        captureRules: async () => {
          throw failure;
        },
        relay: async () => {
          throw new Error("unexpected payment");
        },
      },
    }),
  ).rejects.toBe(failure);
});

// A new attach is the caller’s decision; a failed fetch must never submit a payment.
it.each(["timeout", "network", 500, 503] as const)(
  "reports a retryable %s lookup failure without retrying",
  async (failure) => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | null | undefined;
      const fetchImpl = jest.fn(
        async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          signal = init?.signal;
          if (failure === "timeout") return new Promise<Response>(() => {});
          if (failure === "network") throw new TypeError("network unavailable");
          return new Response(null, { status: failure });
        },
      );
      const result = attach(fetchImpl).catch((error: unknown) => error);
      if (failure === "timeout") {
        await jest.advanceTimersByTimeAsync(999);
        expect(signal?.aborted).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
      }
      const error = await result;
      expect(error).toBeInstanceOf(CaptureRulesError);
      expect(error).toMatchObject({
        retryable: true,
        message:
          "Could not fetch payment rules. No card was sent. Retry connecting before entering the card.",
      });
      expect(signal?.aborted).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(String(fetchImpl.mock.calls[0][0])).toMatch(
        /\/payment\/relay\/rules$/,
      );
    } finally {
      jest.useRealTimers();
    }
  },
);

it.each([
  ["origin", "rules.pageOrigin must be an exact HTTPS origin"],
  ["mode", "rules.mode must be test or live"],
  ["managed", "rules and capture cannot be combined"],
  ["relay", "rules require a relay with captureRules"],
] as const)(
  "reports a rules %s configuration error before any lookup",
  async (failure, message) => {
    const fetchImpl = jest.fn(async () => new Response(null, { status: 404 }));
    const relay = httpPaymentRelay({
      baseUrl: "https://api.sapiom.test",
      transactionId: fixture.checkoutId,
      apiKey: "sk_test_fixture",
      fetchImpl,
    });
    const rules = { pageOrigin: fixture.merchantOrigin, mode: "test" as const };
    if (failure === "origin") rules.pageOrigin += "/";
    if (failure === "mode") Object.assign(rules, { mode: "unknown" });
    await expect(
      attachInterceptor("ws://127.0.0.1:1", {
        placeholder: {
          number: "4242424242424242",
          injectionRef: fixture.revision,
        },
        relay: failure === "relay" ? { relay: relay.relay } : relay,
        rules,
        capture:
          failure === "managed"
            ? { ...scope, mode: "test", plan: fixture }
            : undefined,
      }),
    ).rejects.toThrow(message);
    expect(fetchImpl).not.toHaveBeenCalled();
  },
);

// The negotiated limit includes the response envelope, not just its plan.
it("accepts exactly 64 KiB on the wire and rejects one more byte", async () => {
  const text = JSON.stringify(
    envelope({ ...fixture, expiresAt: Date.now() + 60_000 }),
  ).padEnd(65536);
  const load = (response: string) =>
    loadRules({
      placeholder: {
        number: "4242424242424242",
        injectionRef: fixture.revision,
      },
      rules: { pageOrigin: fixture.merchantOrigin, mode: "test" },
      relay: httpPaymentRelay({
        baseUrl: "https://api.sapiom.test",
        transactionId: fixture.checkoutId,
        apiKey: "sk_test_fixture",
        fetchImpl: async () => new Response(response),
      }),
    });
  await expect(load(text)).resolves.toMatchObject({
    merchantOrigin: fixture.merchantOrigin,
  });
  await expect(load(text + " ")).rejects.toThrow(unavailable);
});
