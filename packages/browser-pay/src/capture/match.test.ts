import plan from "../../test/capture/capture-plan.fixture.json";
import { observeCapture } from "./match";

const scope = {
  checkoutId: "checkout-7",
  merchantOrigin: "https://store.example",
  revision: "r1",
  mode: "test",
  boundFrameId: "owned-child",
} as const;
const req = {
  url: "https://vault.example/v1/tokens",
  method: "POST",
  frameId: "owned-child",
  mediaType: "application/json",
};
const now = plan.expiresAt - 1;
const [rule] = plan.rules;
it("observes the exact test flow without asking for headers or body bytes", () => {
  expect(observeCapture(plan, scope, req, now)).toStrictEqual({
    kind: "candidate",
    ruleId: "example-vault/hosted/test/token",
  });
});
it.each([
  null,
  {},
  { ...plan, mode: "live" },
  { ...plan, version: 2 },
  { ...plan, checkoutId: "other" },
  { ...plan, merchantOrigin: "https://other.example" },
  { ...plan, revision: "old" },
  { ...plan, expiresAt: now },
  { ...plan, expiresAt: NaN },
  { ...plan, rules: [] },
  { ...plan, rules: [rule, rule] },
  { ...plan, extra: "unsupported" },
])("rejects an inapplicable plan %j", (value) => {
  expect(observeCapture(value, scope, req, now).kind).toBe("invalid");
});
it.each([
  { id: "example-vault/hosted/live/token" },
  { origin: "http://vault.example" },
  { origin: "https://vault.example:443" },
  { origin: "https://vault.example:9443" },
  { origin: "https://vault.example-" },
  { origin: "https://vault-.example" },
  { origin: "https://" + "a".repeat(64) + ".example" },
  { path: "/../tokens" },
  { path: "/*" },
  { path: "/v1/tokens?x" },
  { method: "GET" },
  { capability: "unsupported" },
  { frame: "any" },
  // Managed v1 has no header selection, even for names permitted by public v2.
  { headers: ["user-agent"] },
])("rejects unsafe rule %j", (patch) => {
  expect(
    observeCapture({ ...plan, rules: [{ ...rule, ...patch }] }, scope, req, now)
      .kind,
  ).toBe("invalid");
});
it.each([
  { url: req.url + "?" },
  { url: req.url + "#x" },
  { url: req.url + "/" },
  { url: "https://vault.example/v1/../v1/tokens" },
  { url: "https://vault.example.other.example/v1/tokens" },
  { method: "GET" },
  { frameId: "sibling" },
  { frameId: undefined },
  { mediaType: "text/plain" },
])("does not match %j", (patch) => {
  expect(observeCapture(plan, scope, { ...req, ...patch }, now).kind).toBe(
    "miss",
  );
});
it("cannot reuse a valid plan after a scope change", () => {
  expect(observeCapture(plan, { ...scope, mode: "live" }, req, now).kind).toBe(
    "invalid",
  );
  expect(observeCapture(plan, scope, req, plan.expiresAt).kind).toBe("invalid");
});
