import fixture from "../../test/capture/capture-plan.v2.fixture.json";
import {
  attachInterceptor,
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
  { rules: [{ ...clover, headers: ["cookie"] }] },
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
  { rules: [{ ...card, query: "any" }] },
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
  { extra: true },
  { source: { ...clover.source, kind: "future" } },
  { fields: { "card.first6": { kind: "first6", prefix: 4 } } },
  ...[
    "cookie",
    "authorization",
    "connection",
    "proxy-authenticate",
    "host",
    "origin",
    "__proto__",
    "constructor",
    "prototype",
    "sec-fetch-site",
    "sec-ch-ua",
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
  "disabled",
  "oversize",
  "wrong echo",
  "empty list",
  "opposite mode",
  "invalid JSON",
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
      new Response(text, { status: reason === "disabled" ? 404 : 200 }),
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
  ).rejects.toThrow(unavailable);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
it("aborts a stalled lookup after one second even if transport ignores cancellation", async () => {
  jest.useFakeTimers();
  try {
    let signal: AbortSignal | null | undefined;
    const result = expect(
      attach(async (_, init) => {
        signal = init?.signal;
        return new Promise<Response>(() => {});
      }),
    ).rejects.toThrow(unavailable);
    await jest.advanceTimersByTimeAsync(999);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await result;
    expect(signal?.aborted).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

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
