import { captureHandlers } from "./capture-plan";
import { recogniseCapture } from "./handler-registry";
import type { HeldRequest } from "./psp-handler";

const rule = {
  profileId: "sample",
  environment: "test",
  origin: "https://widget.example",
  url: "https://token.example/tokens",
  headers: ["accept", "content-type"],
  proof: "number_parts",
  encryptedField: "ciphertext",
  container: "card",
  firstSix: "prefix",
  lastFour: "suffix",
  absent: "alternate",
};
const placeholder = { injectionRef: "ref", number: "4111111111111111" };
const plan = { version: 1, injectionRef: "ref", rules: [rule] };
const handlers = captureHandlers({ ...placeholder, capturePlan: plan });
const ports = {
  frameInSession: async () => true,
  placeholderOrigin: async () => undefined,
};
const card = { prefix: "411111", suffix: "1111", ciphertext: "opaque" };
const request: HeldRequest = {
  method: "POST",
  url: rule.url,
  resourceType: "Fetch",
  frameId: "f",
  observedHashes: [],
  placeholderDigits: placeholder.number,
  body: JSON.stringify({ card }),
};

it("matches the intermediate frame only with the right placeholder fragments", async () => {
  expect(await recogniseCapture(request, ports, handlers)).toEqual({
    kind: "matched",
    planned: true,
    profileId: rule.profileId,
    recognised: {
      origin: rule.origin,
      environment: "test",
      forwardHeaders: rule.headers,
    },
  });
  expect(
    await recogniseCapture(
      request,
      { ...ports, frameInSession: async () => false },
      handlers,
    ),
  ).toEqual({ kind: "none" });
});

it.each([
  { method: "GET" },
  { url: rule.url + "?tracking" },
  { resourceType: "Document" },
  { body: "{}" },
  { body: "{" },
  { body: " ".repeat(16384) + request.body },
  ...[
    { alternate: "x" },
    { prefix: "123456" },
    { suffix: "0000" },
    { ciphertext: null },
  ].map((patch) => ({ body: JSON.stringify({ card: { ...card, ...patch } }) })),
])("ignores an unrelated request %#", async (patch) => {
  expect(
    await recogniseCapture({ ...request, ...patch }, ports, handlers),
  ).toEqual({ kind: "none" });
});

it.each([
  { injectionRef: "wrong" },
  { version: 2 },
  { rules: [] },
  { rules: [rule, rule] },
  { rules: Array(9).fill(rule) },
  ...[
    { url: "http://token.example/test" },
    { url: "https://*.example/test" },
    { url: rule.url + "?secret" },
    { headers: ["cookie"] },
    { headers: ["authorization"] },
    { headers: ["referer"] },
    { proof: "unsupported" },
    { script: "ignored" },
    { firstSix: "body.name" },
  ].map((patch) => ({ rules: [{ ...rule, ...patch }] })),
])(
  "rejects an incompatible or overbroad plan %# before attachment",
  (patch) => {
    expect(() =>
      captureHandlers({ ...placeholder, capturePlan: { ...plan, ...patch } }),
    ).toThrow("Invalid Browser Pay capture plan");
  },
);
