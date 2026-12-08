import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { hmBody } from "../test/adyen-bodies";
import { startCdpStub, waitFor, type CdpStub } from "../test/cdp-stub";
import { ADYEN_BLOB_BINDING, ADYEN_WATCH_WORLD } from "./adyen-blobs";
import type { RelayRequest } from "./contract";
import {
  attachInterceptor,
  type FailureReason,
  type InterceptorEvent,
} from "./interceptor";

const pageOrigin = "https://shop.example";
const key = "test_FIXTUREKEY";
const sessions =
  "https://checkoutshopper-test.adyen.com/checkoutshopper/v1/sessions/fixture";
const placeholder = { number: "4242424242424242", injectionRef: "inj_fixture" };
// Structurally recognisable compact fixtures, not encrypted card data.
const fixtureJwe = (label: string) =>
  `${Buffer.from('{"alg":"RSA-OAEP","enc":"A256GCM"}').toString("base64url")}.${label}.aXY.Y2lwaGVy.dGFn`;
const blobs = {
  encryptedCardNumber: fixtureJwe("FixtureNumber"),
  encryptedExpiryMonth: fixtureJwe("FixtureMonth"),
  encryptedExpiryYear: fixtureJwe("FixtureYear"),
  encryptedSecurityCode: fixtureJwe("FixtureCode"),
};
const hashes = Object.fromEntries(
  Object.entries(blobs).map(([field, blob]) => [
    field,
    createHash("sha256").update(blob).digest("hex"),
  ]),
);
const json = "application/json";
const form = "application/x-www-form-urlencoded";
const nested = JSON.stringify({ checkout: { paymentMethod: blobs } });
const merchantNested = hmBody(blobs);
const multipart = `--fixture\r\nContent-Disposition: form-data; name="state"\r\n\r\n${merchantNested}\r\n--fixture\r\nContent-Disposition: form-data; name="note"\r\n\r\ncafé 💳\r\n--fixture--\r\n`;
const merchantPay = `${pageOrigin}/api/payments`;
const sessionPay = `${sessions}/payments?clientKey=${key}`;
const details = `${sessions}/paymentDetails?clientKey=${key}`;
const detailsBody = ' { "details": { "threeDSResult": "fixture-result" } }\n';

type Route = "unnamed" | "profile" | "pay" | "details";
interface Pause {
  url: string;
  body: string | Buffer;
  contentType: string;
  route?: Route;
  failure?: FailureReason;
  otherTab?: boolean;
  challenge?: boolean;
}
interface Story {
  name: string;
  keys?: string[];
  adyenWithoutKey?: boolean;
  seen?: Partial<typeof blobs>;
  profileId?: string;
  pauses: Pause[];
}
const cash = ` { "number" : "${placeholder.number}", "note" : "café", "order" : 9007199254740993 }\n`;
const cases: Story[] = [
  {
    name: "ordinary JSON is unnamed",
    pauses: [
      { url: merchantPay, body: cash, contentType: json, route: "unnamed" },
    ],
  },
  {
    name: "duplicate-name form stays unnamed",
    pauses: [
      {
        url: merchantPay,
        body: `number=${placeholder.number}&tag=a+b&tag=a%2Bb`,
        contentType: form,
        route: "unnamed",
      },
    ],
  },
  {
    name: "ordinary configured profile is unchanged",
    profileId: "shopify-card-vault",
    pauses: [
      { url: merchantPay, body: cash, contentType: json, route: "profile" },
    ],
  },
  {
    name: "merchant nested Adyen Pay overrides the ordinary profile",
    keys: [key],
    seen: blobs,
    profileId: "shopify-card-vault",
    pauses: [
      {
        url: merchantPay,
        body: merchantNested,
        contentType: json,
        route: "pay",
      },
    ],
  },
  {
    name: "multipart Adyen Pay preserves UTF-8 bytes",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: Buffer.from(multipart),
        contentType: "multipart/form-data; boundary=fixture",
        route: "pay",
      },
    ],
  },
  {
    name: "same-host near miss simply continues",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: '{"message":"encryptedCardNumber is required"}',
        contentType: json,
      },
    ],
  },
  {
    name: "pending sessions Details relays once without a second Pay",
    keys: [key],
    seen: blobs,
    pauses: [
      { url: details, body: detailsBody, contentType: json },
      {
        url: sessionPay,
        body: nested,
        contentType: json,
        route: "pay",
        challenge: true,
      },
      { url: details, body: detailsBody, contentType: json, route: "details" },
      { url: details, body: detailsBody, contentType: json },
    ],
  },
  {
    name: "pending Details rejects a conflicting explicit key",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: sessionPay,
        body: nested,
        contentType: json,
        route: "pay",
        challenge: true,
      },
      {
        url: `${details}&clientKey=test_OTHER`,
        body: detailsBody,
        contentType: json,
        failure: "adyen_client_key",
      },
      { url: details, body: detailsBody, contentType: json, route: "details" },
    ],
  },
  {
    name: "unswappable ciphertext fails before relay",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: nested.replace(
          blobs.encryptedCardNumber,
          blobs.encryptedCardNumber.replace(".", "\\u002e"),
        ),
        contentType: json,
        failure: "adyen_placeholder_unobserved",
      },
    ],
  },
  {
    name: "invalid UTF-8 fails before relay",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: Buffer.concat([Buffer.from(nested), Buffer.from([0xff])]),
        contentType: json,
        failure: "unreadable_body",
      },
    ],
  },
  {
    name: "missing key fails before relay",
    adyenWithoutKey: true,
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: nested,
        contentType: json,
        failure: "adyen_client_key",
      },
    ],
  },
  {
    name: "conflicting observed keys fail before relay",
    keys: [key, "test_OTHER"],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: nested,
        contentType: json,
        failure: "adyen_client_key",
      },
    ],
  },
  {
    name: "missing blob fails before relay",
    keys: [key],
    seen: { encryptedCardNumber: blobs.encryptedCardNumber },
    pauses: [
      {
        url: merchantPay,
        body: nested,
        contentType: json,
        failure: "adyen_placeholder_unobserved",
      },
    ],
  },
  {
    name: "blobs observed in a different tab do not authorize relay",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: merchantPay,
        body: nested,
        contentType: json,
        otherTab: true,
        failure: "adyen_placeholder_unobserved",
      },
    ],
  },
  {
    name: "wrong destination fails without downgrade",
    keys: [key],
    seen: blobs,
    pauses: [
      {
        url: "https://other.example/api/payments",
        body: nested,
        contentType: json,
        failure: "destination_not_allowed",
      },
    ],
  },
];

function attachTarget(
  stub: CdpStub,
  sessionId: string,
  url: string,
  parent?: string,
) {
  stub.emit({
    method: "Target.attachedToTarget",
    ...(parent ? { sessionId: parent } : {}),
    params: {
      sessionId,
      waitingForDebugger: true,
      targetInfo: {
        targetId: `target-${sessionId}`,
        type: parent ? "iframe" : "page",
        url,
      },
    },
  });
}

function seededBody(body: Pause["body"]) {
  if (typeof body === "string") return { postData: body };
  // Split the multipart body inside a multibyte sequence, as CDP entries can do.
  const multibyte = body.indexOf(Buffer.from("é"));
  const split = multibyte >= 0 ? multibyte + 1 : Math.floor(body.length / 2);
  return {
    postData: "inline text must not override entries",
    postDataEntries: [body.subarray(0, split), body.subarray(split)].map(
      (part) => ({ bytes: part.toString("base64") }),
    ),
  };
}

const settlements = new Set([
  "Fetch.fulfillRequest",
  "Fetch.failRequest",
  "Fetch.continueRequest",
]);
const evidence: unknown[] = [];

it.each(
  cases.flatMap((story) =>
    [false, true].map((siblings) => ({ ...story, siblings })),
  ),
)(
  "$name",
  async ({
    name,
    siblings,
    keys = [],
    adyenWithoutKey = false,
    seen = {},
    profileId,
    pauses,
  }) => {
    const stub = await startCdpStub(({ method, params }) => {
      if (method !== "Runtime.evaluate") return undefined;
      if (params.expression === "location.origin")
        return { result: { value: pageOrigin } };
      if (String(params.expression).includes("location.pathname"))
        return { result: { value: `${pageOrigin}/checkout` } };
      return undefined;
    });
    const calls: RelayRequest[] = [];
    const events: InterceptorEvent[] = [];
    const warnings: unknown[] = [];
    let handle: Awaited<ReturnType<typeof attachInterceptor>> | undefined;
    try {
      handle = await attachInterceptor(stub.url, {
        placeholder,
        ...(siblings
          ? {
              cardConnectMode: "test" as const,
              bolt: { environment: "sandbox" as const, cvc: "123" },
              flowersContinuation: true,
            }
          : {}),
        ...(profileId ? { profileId } : {}),
        logger: {
          warn: (message, fields) => warnings.push({ message, fields }),
        },
        relay: {
          async relay(request) {
            calls.push(request);
            const matching = pauses.find(
              (pause) => pause.route && pause.url === request.request.url,
            );
            return {
              outcome: "relayed",
              response: {
                status: 200,
                headers: { "content-type": json },
                body: JSON.stringify(
                  matching?.challenge
                    ? {
                        resultCode: "ChallengeShopper",
                        action: { type: "threeDS2", token: "fixture-action" },
                      }
                    : { resultCode: "Authorised" },
                ),
              },
            };
          },
        },
      });
      handle.on((event) => events.push(event));
      attachTarget(stub, "page", `${pageOrigin}/checkout`);
      const extraTab = pauses.some((p) => p.otherTab);
      if (extraTab) attachTarget(stub, "other", `${pageOrigin}/checkout`);
      if (adyenWithoutKey)
        attachTarget(
          stub,
          "no-key",
          "https://checkoutshopper-test.adyen.com/checkoutshopper",
          "page",
        );
      keys.forEach((clientKey, i) =>
        attachTarget(
          stub,
          `key-${i}`,
          `https://checkoutshopper-test.adyen.com/checkoutshopper/securedfields/${clientKey}/6.4.1/securedFields.html?type=card&d=encryptedCardNumber`,
          "page",
        ),
      );
      await waitFor(
        () =>
          stub.commands.filter(
            ({ method }) => method === "Runtime.runIfWaitingForDebugger",
          ).length ===
          1 + keys.length + Number(extraTab) + Number(adyenWithoutKey),
        "fixtures armed",
      );
      stub.emit({
        method: "Runtime.executionContextCreated",
        sessionId: "page",
        params: {
          context: {
            id: 1,
            name: ADYEN_WATCH_WORLD,
            auxData: { isDefault: false },
          },
        },
      });
      for (const [field, blob] of Object.entries(seen)) {
        stub.emit({
          method: "Runtime.bindingCalled",
          sessionId: "page",
          params: {
            name: ADYEN_BLOB_BINDING,
            executionContextId: 1,
            payload: JSON.stringify({ field, blob }),
          },
        });
      }

      const steps = [];
      for (const [i, pause] of pauses.entries()) {
        const requestId = `pause-${i}`;
        const sessionId = pause.otherTab ? "other" : "page";
        const headers = {
          "Content-Type": pause.contentType,
          Accept: json,
          Cookie: "cart=fixture",
          "X-CSRF-Token": "fixture",
          "Sec-Fetch-Mode": "cors",
        };
        const before = calls.length;
        const eventStart = events.length;
        const warnStart = warnings.length;
        const request = {
          method: "POST",
          url: pause.url,
          headers,
          hasPostData: true,
          ...seededBody(pause.body),
        };
        stub.emit({
          method: "Fetch.requestPaused",
          sessionId,
          params: { requestId, request },
        });
        const commands = () =>
          stub.commands.filter(
            (command) =>
              settlements.has(command.method) &&
              command.params.requestId === requestId,
          );
        await waitFor(() => commands().length !== 0, requestId);
        const method = pause.failure
          ? "Fetch.failRequest"
          : pause.route
            ? "Fetch.fulfillRequest"
            : "Fetch.continueRequest";
        expect(commands().map((command) => command.method)).toEqual([method]);
        if (pause.failure || pause.route) {
          const type = pause.failure ? "failed" : "relayed";
          await waitFor(
            () => events.slice(eventStart).some((event) => event.type === type),
            `${requestId}: ${type}`,
          );
        }
        if (pause.failure)
          expect(events.slice(eventStart)).toContainEqual(
            expect.objectContaining({ type: "failed", reason: pause.failure }),
          );
        const sent = calls.slice(before);
        expect(sent).toHaveLength(pause.route ? 1 : 0);
        if (pause.route) {
          const relay = sent[0];
          const isAdyen = pause.route === "pay" || pause.route === "details";
          const isMerchant = new URL(pause.url).origin === pageOrigin;
          expect(relay.request).toEqual({
            method: request.method,
            url: request.url,
            body: Buffer.from(pause.body).toString("utf8"),
            headers: {
              "content-type": pause.contentType,
              accept: json,
              ...((isAdyen && isMerchant) || pause.route === "unnamed"
                ? {
                    cookie: headers.Cookie,
                    "x-csrf-token": headers["X-CSRF-Token"],
                  }
                : {}),
              ...(isAdyen ? { origin: pageOrigin } : {}),
            },
          });

          expect(relay.profileId).toBe(isAdyen ? "adyen-checkout" : profileId);
          expect(relay.adyen).toEqual(
            isAdyen
              ? {
                  clientKey: key,
                  ...(pause.route === "pay"
                    ? { placeholderBlobHashes: hashes }
                    : {}),
                }
              : undefined,
          );
          expect(Object.keys(relay).sort()).toEqual(
            [
              "injectionRef",
              "pageOrigin",
              "pageUrl",
              "request",
              "idempotencyKey",
              ...(pause.route !== "unnamed" ? ["profileId"] : []),
              ...(isAdyen ? ["adyen"] : []),
            ].sort(),
          );
        }
        steps.push({
          sessionId,
          request,
          originalBytes: Buffer.from(pause.body).toString("base64"),
          sent: sent.map((relay) => ({
            relay,
            bytes: Buffer.from(relay.request.body).toString("base64"),
          })),
          commands: commands().map(({ method, params }) => ({
            method,
            params,
          })),
          events: events.slice(eventStart),
          warnings: warnings.slice(warnStart),
        });
      }
      expect(calls).toHaveLength(pauses.filter((p) => p.route).length);
      evidence.push({
        name,
        inputs: { keys, adyenWithoutKey, seen, profileId },
        relayCount: calls.length,
        steps,
      });
    } finally {
      try {
        await handle?.detach();
      } finally {
        await stub.close();
      }
    }
  },
);

afterAll(() => {
  const path = process.env.BROWSER_PAY_PARITY_CAPTURE;
  if (path)
    writeFileSync(
      path,
      evidence.map((story) => JSON.stringify(story)).join("\n") + "\n",
      { flag: "wx" },
    );
});
