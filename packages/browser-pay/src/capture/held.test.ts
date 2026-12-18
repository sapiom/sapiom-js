import fixture from "../../test/capture/capture-plan.fixture.json";
import { heldRule } from "./held";

const origin = fixture.merchantOrigin;
const plan = {
  ...fixture,
  expiresAt: Date.now() + 60000,
  rules: [{ ...fixture.rules[0], origin }],
};
const scope = {
  plan,
  checkoutId: fixture.checkoutId,
  merchantOrigin: origin,
  mode: "test" as const,
};
const held = {
  pageOrigin: origin,
  injectionRef: plan.revision,
  frameId: "owned",
  resourceType: "Fetch",
  method: "POST",
  url: origin + plan.rules[0].path,
  contentType: "application/json; charset=utf-8",
  body: '{"test":true}',
};
const ports = {
  frameInSession: async (id: string) => id === "owned",
  placeholderOrigin: async () => origin,
};
it("requires the child that holds the placeholder", async () => {
  expect(await heldRule(scope, held, ports)).toBe(plan.rules[0].id);
  expect(
    await heldRule(scope, held, {
      ...ports,
      placeholderOrigin: async () => undefined,
    }),
  ).toBeUndefined();
  expect(
    await heldRule(scope, held, {
      ...ports,
      placeholderOrigin: async () => "https://other.example",
    }),
  ).toBeUndefined();
  expect(
    await heldRule(scope, held, {
      ...ports,
      frameInSession: async () => {
        throw Error();
      },
    }),
  ).toBeUndefined();
});
it.each([
  { pageOrigin: "https://other.example" },
  { frameId: "top" },
  { resourceType: "Document" },
  { injectionRef: "expired" },
  { contentType: "text/plain" },
  { url: held.url + "?" },
  { body: "[" },
  { body: "[]" },
])("denies a held mismatch %j", async (change) => {
  expect(await heldRule(scope, { ...held, ...change }, ports)).toBeUndefined();
});
it("does not extend the destination even when the plan names a different vault", async () => {
  expect(
    await heldRule(
      { ...scope, plan: fixture },
      { ...held, url: fixture.rules[0].origin + fixture.rules[0].path },
      ports,
    ),
  ).toBeUndefined();
});
