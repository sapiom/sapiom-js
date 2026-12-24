import { startCdpStub, waitFor } from "../test/cdp-stub";
import fixture from "../test/capture/capture-plan.v2.fixture.json";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { RelayTransfers } from "./relay-transfers";
import { HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import { attachInterceptor, httpPaymentRelay } from "./index";

// Replay the two released tokenizer shapes against the backend v2 fixture.
const [releasedCard, releasedWidget] = fixture.rules;
const cloverWidget = releasedWidget.source.origin;
const placeholder = {
  number: "4242424242424242",
  injectionRef: fixture.revision,
};
const ciphertext = Buffer.alloc(256, 1).toString("base64");
const account = JSON.stringify({
  account: ciphertext,
  encryptionhandler: "RSA_OAEP",
  source: "iToke",
  unique: false,
});
const tokens = JSON.stringify({
  card: { encrypted_pan: ciphertext, first6: "424242", last4: "4242" },
});
const endpoint = `https://api.sapiom.test/v1/transactions/${fixture.checkoutId}/payment/relay`;

// A backend can change the checks at the next attach without changing this SDK.
const vault = {
  ...releasedWidget,
  id: "example-vault/hosted/test/token",
  origin: "https://vault.example",
  source: { kind: "widget", origin: "https://checkout.vault.example" },
  headers: undefined,
};
const required = {
  ...vault.fields,
  "card.keyId": { kind: "filled" },
  "card.sequence": { kind: "digits" },
};
const newLayout = {
  "payment.sealed": { kind: "base64", minBytes: 256 },
  "payment.suffix": { kind: "last4" },
};

// The public rule contract changes transport independently of the card checks.
const compact = (kid?: string) =>
  [
    Buffer.from(JSON.stringify({ alg: "dir", enc: "A256GCM", kid })).toString(
      "base64url",
    ),
    "",
    Buffer.alloc(12, 1).toString("base64url"),
    "YWJj",
    Buffer.alloc(16, 2).toString("base64url"),
  ].join(".");
const queryPath = "/save?action=save&timestamp=1770000000&nonce=&appId=%2A";
const longQuery =
  "/batch?a=" +
  "a".repeat(512) +
  "&b=" +
  "b".repeat(512) +
  "&c=" +
  "c".repeat(512) +
  "&d=";
const maxTarget = longQuery.padEnd(2048 - releasedCard.origin.length, "d");
const symbol = "\u{1F512}";
const unicodeName = symbol.repeat(128);
// The relay body budget is measured here in UTF-8 bytes, not JS string units.
const asciiLimit = tokens.padEnd(65_536, " ");
const multibyte = tokens.replace('"card":', '"city":"Montréal","card":');
const shapes = [
  // A field name alone is not evidence that a served destination belongs to Adyen.
  {
    rule: {
      method: "POST",
      path: "/encrypted",
      mediaType: "application/json",
      query: "none",
      fields: { encryptedCardNumber: { kind: "base64", minBytes: 256 } },
    },
    target: "/encrypted",
    body: JSON.stringify({ encryptedCardNumber: ciphertext }),
    invalid: [{ body: JSON.stringify({ encryptedCardNumber: "YQ==" }) }],
  },
  {
    rule: {
      method: "POST",
      path: "/large",
      mediaType: "application/json",
      query: "none",
      fields: { "card.first6": { kind: "first6" } },
    },
    target: "/large",
    body: asciiLimit,
    invalid: [
      { body: asciiLimit + " " },
      { body: multibyte.padEnd(65_536, " ") },
    ],
  },
  {
    rule: {
      method: "POST",
      path: "/unicode",
      mediaType: "application/json",
      query: { [unicodeName]: "ok" },
      fields: { "card.first6": { kind: "first6" } },
    },
    target: `/unicode?${encodeURIComponent(unicodeName)}=ok`,
    body: tokens,
    invalid: [{ target: `/unicode?${unicodeName}=ok` }],
  },
  {
    rule: {
      method: "POST",
      path: "/save",
      mediaType: "application/json",
      query: { action: "save", timestamp: null, nonce: null, appId: "*" },
      fields: { "card.first6": { kind: "first6" } },
    },
    target: queryPath,
    body: tokens,
    invalid: [
      { target: queryPath.replace("nonce=&", "") },
      { target: queryPath.replace("nonce=", "other=") },
      { target: queryPath + "&extra=" },
      { target: queryPath + "&%6Eonce=2" },
      { target: "/save?action=save&timestamp=1770000000&nonce=&appId=abc" },
      { target: queryPath.replace("nonce=", "nonce=%zz") },
      { target: queryPath.replace("nonce=", "nonce=" + "x".repeat(513)) },
    ],
  },
  {
    rule: {
      method: "POST",
      path: "/batch",
      mediaType: "application/json",
      query: { a: null, b: null, c: null, d: null },
      fields: { "card.first6": { kind: "first6" } },
    },
    target: maxTarget,
    body: tokens,
    invalid: [{ target: maxTarget + "d" }],
  },
  {
    rule: {
      method: "PUT",
      path: "/orders/:id/card",
      mediaType: "application/json",
      query: "none",
      fields: { "payment.sealed": { kind: "encrypted" } },
    },
    target: "/orders/cart-23/card",
    body: JSON.stringify({ payment: { sealed: ciphertext } }),
    invalid: [
      { target: "/orders/cart%2F23/card" },
      { target: "/orders/" + "a".repeat(129) + "/card" },
    ],
  },
  {
    rule: {
      method: "POST",
      path: "/submit",
      mediaType: "application/x-www-form-urlencoded",
      query: { channel: "web checkout" },
      fields: { "payment.key": { kind: "filled" } },
    },
    target: "/submit?channel=web+checkout",
    body: "payment.key=k-7",
    invalid: [
      { body: "payment.key=k-7&payment%2Ekey=other" },
      { body: "payment.key=%GG" },
      { target: "/submit?channel=web+checkout&other=1" },
    ],
  },
  {
    rule: {
      method: "GET",
      path: "/lookup",
      mediaType: undefined,
      query: "fields",
      fields: { sealed: { kind: "base64", minBytes: 256 } },
    },
    target: "/lookup?sealed=" + encodeURIComponent(ciphertext),
    body: "",
    invalid: [
      { target: "/lookup?sealed=%XX" },
      { target: "/lookup?sealed=YQ%3D%3D" },
      { body: "unexpected" },
    ],
  },
  {
    rule: {
      method: "POST",
      path: "/sealed",
      mediaType: "application/jose",
      query: "none",
      fields: { kid: { kind: "filled" }, alg: { kind: "exact", value: "dir" } },
    },
    target: "/sealed",
    body: compact("k-7"),
    invalid: [{ body: compact() }, { body: compact("k-7") + ".extra" }],
  },
];

it.each([
  { format: "published", restricted: false },
  { format: "transport", restricted: false },
  { format: "order", restricted: false },
  { format: "order other tab", restricted: false },
  { format: "order overlapping saves", restricted: false },
  { format: "order pending", restricted: false },
  { format: "order unknown", restricted: false },
  { format: "order lost response", restricted: false },
  { format: "order relay error", restricted: false },
  { format: "order relay 404", restricted: false },
  { format: "order retry refused", restricted: false },
  ...[201, 302, 502].map((status) => ({
    format: `order processor ${status}`,
    restricted: false,
  })),
  { format: "order unsafe response", restricted: false },
  { format: "order closed tab", restricted: false },
  { format: "store page", restricted: false },
  { format: "published", restricted: true },
  { format: "new layout", restricted: false },
  { format: "example-vault", restricted: false },
  { format: "keyed-widget", restricted: false },
  { format: "new field", restricted: false },
  { format: "mixed", restricted: false },
  { format: "mixed", restricted: true },
])(
  "recognizes served formats independently of the hint ($format, restricted: $restricted)",
  async ({ format, restricted }) => {
    const transport = format === "transport";
    const storePage = format === "store page";
    const watchedFrame = storePage ? "page" : "number";
    const mixed = format === "mixed";
    const keyed = format === "keyed-widget";
    const usesVault = format !== "published";
    const changed = format === "new field" || mixed;
    const layout = format === "new layout";
    const accountProfile = mixed ? "acquirer-east" : "cardconnect";
    const widgetProfile = usesVault ? "example-vault" : "clover";
    const widget = usesVault ? vault.source.origin : cloverWidget;
    const card = mixed
      ? {
          ...releasedCard,
          id: `${accountProfile}/tokenizer/test/token`,
          origin: "https://secure.east.example",
          source: {
            kind: "placeholder",
            origin: "https://secure.east.example",
          },
        }
      : storePage
        ? {
            ...releasedCard,
            source: { kind: "placeholder", origin: fixture.merchantOrigin },
          }
        : releasedCard;
    const widgetRule = !usesVault
      ? releasedWidget
      : {
          ...vault,
          headers: keyed
            ? [
                "apikey",
                "x-widget-id",
                "x-timestamp",
                "cookie",
                "user-agent",
                "sec-ch-ua",
                "sec-ch-ua-mobile",
                "sec-ch-ua-platform",
              ]
            : undefined,
          fields: layout ? newLayout : changed ? required : vault.fields,
        };
    const widgetBody = layout
      ? JSON.stringify({ payment: { sealed: ciphertext, suffix: "4242" } })
      : changed
        ? JSON.stringify({
            card: { ...JSON.parse(tokens).card, keyId: "k-7", sequence: "007" },
          })
        : tokens;
    const unsupported = {
      ...vault,
      id: "other/new/test/token",
      origin: "https://other.example",
      fields: { ...required, "card.keyId": { kind: "future-proof" } },
    };
    const futureFormat = {
      ...releasedCard,
      id: "future/new/test/token",
      origin: "https://future.example",
      frame: "future-proof",
      capability: "future-proof",
      mediaType: "application/x-www-form-urlencoded",
      query: "fixed",
      fieldNames: ["encrypted_account"],
    };
    const order = format.startsWith("order");
    const saveRule = { ...vault, query: "any", headers: "page" };
    const orderRule = {
      ...saveRule,
      id: `${widgetProfile}/order/test/token`,
      origin: fixture.merchantOrigin,
      path: "/order",
      source: { kind: "after", rule: saveRule.id },
      fields: { cvv: { kind: "digits" } },
    };
    let outcome: unknown;
    let pendingSave: Promise<void> | undefined;
    const unsupportedOrder = {
      ...orderRule,
      id: "other/order/test/token",
      source: { kind: "after", rule: unsupported.id },
    };
    let pageOrigin = fixture.merchantOrigin;
    let pagePath = "/checkout";
    let widgetOrigin = widget;
    const stub = await startCdpStub(({ method, params, sessionId }) => {
      if (method === "Target.getTargets") return { targetInfos: [] };
      if (
        order &&
        method === "Runtime.evaluate" &&
        params.expression === "location.origin + location.pathname"
      )
        return { result: { value: pageOrigin + pagePath } };
      if (method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: { id: sessionId === "other" ? "other-page" : "page" },
            childFrames: [
              { frame: { id: "number", securityOrigin: card.origin } },
              { frame: { id: "widget", securityOrigin: widgetOrigin } },
            ],
          },
        };
      if (
        method === "Runtime.evaluate" &&
        params.expression === HELD_PLACEHOLDER_ORIGIN
      )
        return { result: { value: card.source.origin } };
      if (
        method === "Runtime.evaluate" &&
        params.expression === "location.origin"
      )
        return { result: { value: pageOrigin } };
    });
    const posts: { url: string; key: string | null; body: unknown }[] = [];
    const plan = {
      ...fixture,
      rules: order
        ? [
            saveRule,
            orderRule,
            {
              ...saveRule,
              id: `${widgetProfile}/other/test/token`,
              path: "/other",
            },
          ]
        : transport
          ? [
              ...shapes.map(({ rule }, i) => ({
                ...card,
                ...rule,
                id: `checkout/flow-${i}/test/token`,
              })),
              {
                ...card,
                id: "unsupported/query/test/token",
                path: "/disabled/:id",
                method: "GET",
                mediaType: undefined,
                query: "fields",
                fields: { sealed: { kind: "future-proof" } },
              },
            ]
          : mixed
            ? [unsupported, unsupportedOrder, futureFormat, card, widgetRule]
            : [
                card,
                widgetRule,
                {
                  ...widgetRule,
                  id: "other/unsupported/test/token",
                  headers: ["bt-route"],
                  origin: "https://other.example",
                },
              ],
      expiresAt: Date.now() + 60_000,
    };
    const relay = httpPaymentRelay({
      baseUrl: "https://api.sapiom.test",
      transactionId: fixture.checkoutId,
      apiKey: "sk_test_fixture",
      fetchImpl: async (input, init) => {
        posts.push({
          url: String(input),
          key: new Headers(init?.headers).get("x-api-key"),
          body: JSON.parse(String(init?.body)),
        });
        if (pendingSave) await pendingSave;
        if (outcome === "lost then refused") {
          outcome = { outcome: "refused", reason: "injection_expired" };
          throw new TypeError("connection lost");
        }
        if (outcome === "relay 404") return new Response(null, { status: 404 });
        if (outcome === "lost") throw new TypeError("connection lost");
        if (outcome === "relay error")
          return new Response(null, { status: 500 });
        return new Response(
          JSON.stringify(
            String(input) === endpoint + "/rules"
              ? {
                  data: {
                    injectionRef: fixture.revision,
                    plan,
                    savedPsp: widgetProfile,
                  },
                }
              : (outcome ?? {
                  outcome: "relayed",
                  response: { status: 200, headers: {}, body: "{}" },
                }),
          ),
        );
      },
    });
    const profiles = [
      { profileId: widgetProfile, environment: "test" as const },
    ];
    const warnings = jest.fn();
    const pending = attachInterceptor(stub.url, {
      logger: { warn: warnings },
      ...(format === "order lost response" ? { timeoutMs: 100 } : {}),
      placeholder,
      rules: { pageOrigin, mode: "test" },
      relay,
      processorProfiles: restricted ? profiles : undefined,
    });
    profiles.push({ profileId: accountProfile, environment: "test" });
    const handle = await pending.catch(async (error) => {
      await stub.close();
      throw error;
    });
    try {
      expect(posts).toEqual([
        {
          url: endpoint + "/rules",
          key: "sk_test_fixture",
          body: {
            injectionRef: fixture.revision,
            pageOrigin,
            versions: [2],
            capabilities: ["json-fields-v2", "request-rule-v1"],
          },
        },
      ]);
      stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "tab",
          waitingForDebugger: true,
          targetInfo: { targetId: "page", type: "page", url: pageOrigin },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) => c.method === "Runtime.runIfWaitingForDebugger",
          ),
        "tab ready",
      );
      stub.emit({
        method: "Runtime.executionContextCreated",
        sessionId: "tab",
        params: {
          context: {
            id: 7,
            name: ADYEN_WATCH_WORLD,
            auxData: { isDefault: false, frameId: watchedFrame },
          },
        },
      });
      const pause = async (
        id: string,
        frameId: string,
        url: string,
        postData: string,
        expected = "Fetch.failRequest",
        method = "POST",
        mediaType: string | null = "application/json",
        resourceType = "XHR",
        changes: Record<string, string | undefined> = {},
        sessionId = "tab",
      ) => {
        stub.emit({
          method: "Fetch.requestPaused",
          sessionId,
          params: {
            requestId: id,
            frameId,
            resourceType,
            request: {
              url,
              method,
              headers: {
                ...(mediaType ? { "Content-Type": mediaType } : {}),
                apikey: "widget-key",
                "X-Widget-Id": "shop",
                "X-Timestamp": "1798071264731",
                "X-Hop": "private",
                Connection: "keep-alive, X-Hop",
                Cookie: "cart=checkout-example",
                "User-Agent": "Browser Pay example",
                "Sec-CH-UA": "Chromium",
                "Sec-CH-UA-Mobile": "?0",
                "Sec-CH-UA-Platform": "macOS",
                "Sec-CH-UA-Model": "unlisted",
                ...changes,
              },
              ...(postData ? { postData } : {}),
            },
          },
        });
        await waitFor(
          () =>
            stub.commands.some(
              (c) => c.params.requestId === id && c.method.startsWith("Fetch."),
            ),
          id,
        );
        expect(
          stub.commands.find((c) => c.params.requestId === id)?.method,
        ).toBe(expected);
      };
      // A save routes subsequent orders to the backend; it never grants permission to send.
      if (order) {
        const save = saveRule.origin + saveRule.path;
        const url = orderRule.origin + orderRule.path;
        const body = JSON.stringify({ cvv: "123" });
        const direct = "Fetch.continueRequest",
          ok = "Fetch.fulfillRequest";
        const refused = {
          outcome: "refused",
          reason: "destination_not_allowed",
        };
        const events: unknown[] = [];
        handle.on((event) => {
          if (event.type === "failed") events.push(event);
        });
        if (format === "order pending") {
          let release!: () => void;
          pendingSave = new Promise<void>((resolve) => {
            release = resolve;
          });
          const first = pause("pending save", "widget", save, tokens);
          try {
            await waitFor(() => posts.length === 2, "save dispatched");
            pendingSave = undefined;
            outcome = refused;
            await pause(
              "parallel refusal",
              "widget",
              save + "?attempt=2",
              tokens,
            );
            await pause("pending order", "page", url, body);
            expect(events).toContainEqual(
              expect.objectContaining({
                reason: "save_pending",
                retryable: true,
              }),
            );
            expect(posts).toHaveLength(3);
          } finally {
            outcome = refused;
            release();
            await first;
          }
          await pause("definitive refusal", "page", url, body, direct);
          return;
        }
        const processor = (status: number, text = "{}") => ({
          outcome: "relayed",
          response: { status, headers: {}, body: text },
        });
        const uncertain = new Map<string, unknown>([
          ["order unknown", { outcome: "unknown" }],
          ["order lost response", "lost"],
          ["order relay error", "relay error"],
          ["order relay 404", "relay 404"],
          ["order retry refused", "lost then refused"],
        ]);
        const status = format.startsWith("order processor ")
          ? Number(format.split(" ")[2])
          : undefined;
        if (uncertain.has(format) || status) {
          outcome = status ? processor(status) : uncertain.get(format);
          await pause(
            "uncertain save",
            "widget",
            save,
            tokens,
            status ? ok : "Fetch.failRequest",
          );
          const sent = format === "order retry refused" ? 3 : 2;
          await pause("uncertain order", "page", url, body);
          expect(events).toContainEqual(
            expect.objectContaining({ reason: "save_unknown" }),
          );
          outcome = refused;
          await pause("later refusal", "widget", save + "?attempt=2", tokens);
          await pause("order after refusal", "page", url, body);
          outcome = processor(422);
          await pause("later 4xx", "widget", save + "?attempt=3", tokens, ok);
          await pause("order after 4xx", "page", url, body);
          expect(posts).toHaveLength(sent + 2);
          return;
        }
        if (format === "order unsafe response") {
          outcome = processor(200, placeholder.number);
          await pause("unsafe answer", "widget", save, tokens);
          outcome = undefined;
          await pause("order after withheld 200", "page", url, body, ok);
          expect(posts[2].body).toMatchObject({ profileId: widgetProfile });
          return;
        }
        if (format !== "order") {
          stub.emit({
            method: "Target.attachedToTarget",
            params: {
              sessionId: "other",
              waitingForDebugger: true,
              targetInfo: {
                targetId: "other-page",
                type: "page",
                url: pageOrigin,
              },
            },
          });
          await waitFor(
            () =>
              stub.commands.some(
                (c) =>
                  c.sessionId === "other" &&
                  c.method === "Runtime.runIfWaitingForDebugger",
              ),
            "other tab ready",
          );
          if (format === "order overlapping saves") {
            let release!: () => void;
            pendingSave = new Promise<void>((resolve) => {
              release = resolve;
            });
            const acquisitions = jest.spyOn(
              RelayTransfers.prototype,
              "acquire",
            );
            const first = pause("first save", "widget", save, tokens, ok);
            await waitFor(
              () => posts.length === 2,
              "first save reaches the relay",
            );
            const same = pause("same page", "widget", save, tokens, ok);
            const saveFrom = (
              id: string,
              session: string,
              expected: string,
              changes: Record<string, string> = {},
            ) =>
              pause(
                id,
                "widget",
                save,
                tokens,
                expected,
                "POST",
                "application/json",
                "XHR",
                changes,
                session,
              );
            const other = saveFrom("overlap", "other", "Fetch.failRequest");
            const changed = saveFrom("changed", "tab", "Fetch.failRequest", {
              Cookie: "cart=other",
            });
            let pathChange: Promise<void> | undefined;
            try {
              await waitFor(
                () => acquisitions.mock.calls.length === 4,
                "all four saves reach transfer selection",
              );
              pagePath = "/another-checkout";
              pathChange = saveFrom(
                "different path",
                "tab",
                "Fetch.failRequest",
              );
              await waitFor(
                () => acquisitions.mock.calls.length === 5,
                "changed path reaches transfer selection",
              );
            } finally {
              acquisitions.mockRestore();
              release();
              await Promise.all([first, same, other, changed, pathChange]);
            }
            expect(posts).toHaveLength(2);
            await pause(
              "unarmed other tab",
              "other-page",
              url,
              body,
              "Fetch.failRequest",
              "POST",
              "application/json",
              "XHR",
              {},
              "other",
            );
            await saveFrom("later", "other", ok);
            expect(posts).toHaveLength(3);
            return;
          }
          await pause("first save", "widget", save, tokens, ok);
          if (format === "order closed tab")
            stub.emit({
              method: "Target.detachedFromTarget",
              params: { sessionId: "tab" },
            });
          await pause(
            "other tab order",
            "other-page",
            url,
            body,
            "Fetch.failRequest",
            "POST",
            "application/json",
            "XHR",
            {},
            "other",
          );
          expect(posts).toHaveLength(2);
          return;
        }
        await pause("before", "page", url, body, direct);
        await pause(
          "number",
          "page",
          url,
          JSON.stringify({ number: placeholder.number }),
        );
        await pause(
          "other save",
          "widget",
          saveRule.origin + "/other",
          tokens,
          ok,
        );
        await pause("wrong save", "page", url, body, direct);
        outcome = processor(422);
        await pause("processor 4xx", "widget", save, tokens, ok);
        await pause("still unarmed", "page", url, body, direct);
        outcome = undefined;
        for (const suffix of [
          "?n=%ff",
          "?n=%7B%7Bcard%7D%7D",
          "?n=4111111111111111",
          "?n=" + "x".repeat(2048),
        ])
          await pause(
            `unsafe-${suffix.length}`,
            "widget",
            save + suffix,
            tokens,
          );
        const saveUrl = save + "?time=1798071264731&new&n=1&n=2";
        await pause(
          "save",
          "widget",
          saveUrl,
          tokens,
          ok,
          "POST",
          "application/json",
          "XHR",
          { authorization: "private", "bt-route": "private", "x-new": "" },
        );
        expect(posts).toHaveLength(4);
        const sent = posts[3].body as {
          request: { headers: Record<string, string>; url: string };
        };
        expect(sent.request.url).toBe(saveUrl);
        expect(sent.request.headers).toMatchObject({
          origin: widget,
          "x-new": "",
          cookie: "cart=checkout-example",
        });
        for (const name of [
          "authorization",
          "bt-route",
          "x-hop",
          "sec-ch-ua-model",
        ])
          expect(sent.request.headers).not.toHaveProperty(name);
        pageOrigin = "https://another-store.example";
        await pause("different store", "page", url, body);
        pageOrigin = fixture.merchantOrigin;
        await pause("wrong frame", "widget", url, body);
        await pause("missing proof", "page", url, "{}");
        await pause(
          "held number",
          "page",
          url,
          JSON.stringify({ cvv: "123", number: placeholder.number }),
        );
        await pause(
          "long cookie",
          "page",
          url,
          body,
          "Fetch.failRequest",
          "POST",
          "application/json",
          "XHR",
          { Cookie: "a".repeat(8193) },
        );
        // The order already has nine eligible page headers, plus the verified origin.
        const extraHeaders = Object.fromEntries(
          Array.from({ length: 22 }, (_, i) => [`x-shop-${i}`, "yes"]),
        );
        await pause(
          "too many headers",
          "page",
          url,
          body,
          "Fetch.failRequest",
          "POST",
          "application/json",
          "XHR",
          { ...extraHeaders, "x-extra": "more" },
        );
        expect(posts).toHaveLength(4);
        outcome = { outcome: "refused", reason: "destination_not_allowed" };
        await pause(
          "refused",
          "page",
          url,
          body,
          "Fetch.failRequest",
          "POST",
          "application/json",
          "XHR",
          extraHeaders,
        );
        expect(
          Object.keys(
            (posts[4].body as { request: { headers: object } }).request.headers,
          ),
        ).toHaveLength(32);
        outcome = undefined;
        pagePath = "/review";
        stub.emit({
          method: "Page.frameNavigated",
          sessionId: "tab",
          params: {
            frame: {
              id: "page",
              url: pageOrigin + pagePath,
              loaderId: "review",
            },
          },
        });
        outcome = refused;
        await pause(
          "refused save after success",
          "widget",
          save + "?attempt=3",
          tokens,
        );
        outcome = undefined;
        await pause("after refusal on review page", "page", url, body, ok);
        expect(posts[6].body).toMatchObject({
          pageUrl: pageOrigin + "/review",
        });
        expect(posts).toHaveLength(7);
        outcome = { outcome: "unknown" };
        await pause("unknown", "page", url + "?n=1", body);
        await pause("unknown repeat", "page", url + "?n=1", body);
        expect(posts).toHaveLength(8);
        for (const post of [posts[4], posts[6], posts[7]])
          expect(post.body).toMatchObject({
            profileId: widgetProfile,
            request: { headers: { origin: pageOrigin } },
          });
        return;
      }
      if (transport) {
        await pause(
          "unsupported GET",
          "number",
          card.origin + "/disabled/123?sealed=secret",
          "",
          "Fetch.failRequest",
          "GET",
          null,
        );
        for (const [i, { rule, body, target, invalid }] of shapes.entries()) {
          const media = rule.mediaType ?? null;
          for (const [n, change] of invalid.entries()) {
            await pause(
              `refuse-${i}-${n}`,
              "number",
              card.origin +
                ("target" in change ? (change.target ?? target) : target),
              "body" in change ? (change.body ?? body) : body,
              "Fetch.failRequest",
              rule.method,
              media,
            );
          }
          expect(posts).toHaveLength(i + 1);
          await pause(
            `accept-${i}`,
            "number",
            card.origin + target,
            body,
            "Fetch.fulfillRequest",
            rule.method,
            media,
          );
          expect(posts[i + 1].body).toMatchObject({
            profileId: "checkout",
            request: {
              url: card.origin + target,
              body,
              method: rule.method,
              headers: { origin: card.origin },
            },
          });
        }
        const query = shapes.find(({ rule }) => rule.method === "GET")!;
        await pause(
          "script wrong frame",
          "page",
          card.origin + query.target,
          "",
          "Fetch.failRequest",
          "GET",
          null,
          "Script",
        );
        await pause(
          "navigation",
          "number",
          card.origin + query.target,
          "",
          "Fetch.failRequest",
          "GET",
          null,
          "Document",
        );
        await pause(
          "query script",
          "number",
          card.origin + query.target,
          "",
          "Fetch.fulfillRequest",
          "GET",
          null,
          "Script",
        );
        expect(posts).toHaveLength(shapes.length + 2);
        return;
      }
      const failures: unknown[] = [];
      const refusals: string[] = [];
      handle.on((event) => {
        if (event.type === "failed") {
          refusals.push(event.reason);
          failures.push(event);
        }
      });
      const url = widgetRule.origin + widgetRule.path;
      // Every header requested by a backend tokenizer is mandatory, including browser hints.
      const missingHeader = async (
        name: string,
        changes: Record<string, string | undefined>,
      ) => {
        const before = posts.length;
        await pause(
          `header-${failures.length}`,
          "widget",
          url,
          widgetBody,
          "Fetch.failRequest",
          "POST",
          "application/json",
          "XHR",
          changes,
        );
        expect(posts).toHaveLength(before);
        expect(failures[failures.length - 1]).toMatchObject({
          reason: "headers_unrelayable",
          headerName: name,
        });
      };
      if (!usesVault) await missingHeader("apikey", { apikey: undefined });
      if (keyed) {
        await missingHeader("x-widget-id", { "X-Widget-Id": "" });
        await missingHeader("sec-ch-ua", { "Sec-CH-UA": undefined });
        await missingHeader("x-widget-id", { Connection: "X-Widget-Id" });
        await missingHeader("user-agent", { "User-Agent": "u".repeat(8193) });
        await missingHeader("cookie", { Connection: "keep-alive, Cookie" });
        for (const Cookie of [
          undefined,
          "",
          "cart=checkout-example\r\n",
          "cart={{private}}",
          "x=" + "a".repeat(8191),
        ])
          await missingHeader("cookie", { Cookie });
      }
      if (mixed) {
        await pause(
          "unsupported kind",
          "widget",
          unsupported.origin + unsupported.path,
          widgetBody,
        );
        await pause(
          "unsupported order",
          "page",
          unsupportedOrder.origin + unsupportedOrder.path,
          JSON.stringify({ cvv: "123" }),
        );
        await pause(
          "unknown format",
          "number",
          futureFormat.origin + futureFormat.path,
          account,
        );
        widgetOrigin = cloverWidget;
        await pause("cannot inherit Clover origin", "widget", url, widgetBody);
        widgetOrigin = widget;
      }
      if (changed) {
        await pause(
          "missing key",
          "widget",
          url,
          widgetBody.replace(',"keyId":"k-7"', ""),
        );
        await pause(
          "empty key",
          "widget",
          url,
          widgetBody.replace('"k-7"', '""'),
        );
        await pause(
          "non-digits",
          "widget",
          url,
          widgetBody.replace('"007"', '"7a"'),
        );
      }
      if (layout) await pause("old layout", "widget", url, tokens);
      if (!usesVault) {
        await pause(
          "unsupported header beside Clover",
          "widget",
          "https://other.example" + widgetRule.path,
          widgetBody,
        );
        await pause(
          "wrong first six",
          "widget",
          url,
          tokens.replace('"424242"', '"411111"'),
        );
        await pause(
          "unexpected key hash",
          "widget",
          url,
          tokens.replace('"card":{', '"card":{"public_key_hash":null,'),
        );
        await pause(
          "empty encrypted value",
          "widget",
          url,
          tokens.replace(ciphertext, ""),
        );
        for (const [id, body] of [
          ["wrong handler", account.replace("RSA_OAEP", "other")],
          ["wrong source", account.replace("iToke", "other")],
          ["not boolean", account.replace("false", '"false"')],
          ["short cipher", account.replace(ciphertext, "YQ==")],
          ["unpadded", account.replace(/==/, "")],
        ])
          await pause(id, "number", card.origin + card.path, body);
      }
      await pause(
        "ordinary",
        "widget",
        pageOrigin + "/analytics",
        "{}",
        "Fetch.continueRequest",
      );
      await pause(
        "wrong digits",
        "widget",
        url,
        widgetBody.replace('"4242"', '"1111"'),
      );
      await pause("query", "widget", url + "?extra", widgetBody);
      // Missing token proof is a destination refusal, not competing handler claims.
      expect(refusals[refusals.length - 1]).toBe("destination_not_allowed");
      await pause(
        "wrong frame",
        storePage ? "number" : "page",
        card.origin + card.path,
        account,
      );
      widgetOrigin = "https://other.example";
      await pause("unrelated widget", "widget", url, widgetBody);
      widgetOrigin = widget;
      pageOrigin = "https://sibling.example";
      await pause("wrong store", "widget", url, widgetBody);
      pageOrigin = fixture.merchantOrigin;
      expect(posts).toHaveLength(1);
      await pause(
        "number",
        watchedFrame,
        card.origin + card.path,
        account,
        restricted ? "Fetch.failRequest" : "Fetch.fulfillRequest",
      );
      await pause("widget", "widget", url, widgetBody, "Fetch.fulfillRequest");
      const sent = (
        profileId: string,
        body: string,
        url: string,
        origin: string,
      ) => ({
        url: endpoint,
        key: "sk_test_fixture",
        body: {
          profileId,
          injectionRef: fixture.revision,
          pageOrigin,
          pageUrl: pageOrigin + "/",
          idempotencyKey: expect.any(String),
          request: {
            method: "POST",
            url,
            body,
            headers: {
              origin,
              ...(profileId === widgetProfile && keyed
                ? {
                    "x-widget-id": "shop",
                    "x-timestamp": "1798071264731",
                    cookie: "cart=checkout-example",
                    "user-agent": "Browser Pay example",
                    "sec-ch-ua": "Chromium",
                    "sec-ch-ua-mobile": "?0",
                    "sec-ch-ua-platform": "macOS",
                  }
                : {}),
              ...(profileId === widgetProfile && (!usesVault || keyed)
                ? { apikey: "widget-key" }
                : {}),
            },
          },
        },
      });
      expect(posts.slice(1)).toEqual([
        ...(restricted
          ? []
          : [
              sent(
                accountProfile,
                account,
                card.origin + card.path,
                card.source.origin,
              ),
            ]),
        sent(widgetProfile, widgetBody, url, widget),
      ]);
      const clock = jest.spyOn(Date, "now").mockReturnValue(plan.expiresAt);
      try {
        await pause("expired", "widget", url, widgetBody);
      } finally {
        clock.mockRestore();
      }
      expect(posts).toHaveLength(restricted ? 2 : 3);
      expect(
        JSON.stringify([warnings.mock.calls, failures]).includes(
          "cart=checkout-example",
        ),
      ).toBe(false);
    } finally {
      await handle.detach();
      await stub.close();
    }
  },
);

// Neither a missing rule nor an unfinished attach permits a payment.
it.each(["omitted: held", "omitted: encrypted", "expired startup"])(
  "blocks direct and relayed tokenizer POSTs: %s",
  async (scenario) => {
    const starting = scenario === "expired startup";
    const pageOrigin = fixture.merchantOrigin;
    const plan = {
      ...fixture,
      expiresAt: Date.now() + 60_000,
      rules: starting ? fixture.rules : [releasedCard],
    };
    let finishDiscovery!: () => void;
    const discovery = new Promise<void>((resolve) => {
      finishDiscovery = resolve;
    });
    const stub = await startCdpStub(async ({ method, params }) => {
      if (method === "Target.getTargets") {
        if (starting) await discovery;
        return { targetInfos: [] };
      }
      if (method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: { id: "page" },
            childFrames: [
              { frame: { id: "widget", securityOrigin: cloverWidget } },
            ],
          },
        };
      if (
        method === "Runtime.evaluate" &&
        params.expression === "location.origin"
      )
        return { result: { value: pageOrigin } };
    });
    const relay = jest.fn(async () => ({ outcome: "unknown" as const }));
    const pending = attachInterceptor(stub.url, {
      placeholder,
      rules: { pageOrigin, mode: "test" },
      processorProfiles: starting
        ? undefined
        : [{ profileId: "cardconnect", environment: "test" }],
      relay: {
        relay,
        captureRules: async () => ({
          transactionId: fixture.checkoutId,
          text: JSON.stringify({
            data: { injectionRef: fixture.revision, plan },
          }),
        }),
      },
    });
    const clock = jest.spyOn(Date, "now");
    try {
      await waitFor(
        () => stub.commands.some((c) => c.method === "Target.getTargets"),
        "discovery",
      );
      if (!starting) await pending;
      stub.emit({
        method: "Target.attachedToTarget",
        params: {
          sessionId: "tab",
          waitingForDebugger: true,
          targetInfo: { targetId: "page", type: "page", url: pageOrigin },
        },
      });
      await waitFor(
        () =>
          stub.commands.some(
            (c) => c.method === "Runtime.runIfWaitingForDebugger",
          ),
        "armed page",
      );
      stub.emit({
        method: "Fetch.requestPaused",
        sessionId: "tab",
        params: {
          requestId: "payment",
          frameId: "widget",
          resourceType: "XHR",
          request: {
            url: releasedWidget.origin + releasedWidget.path,
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: "widget-key",
            },
            postData:
              scenario === "omitted: encrypted"
                ? tokens
                : JSON.stringify({
                    ...JSON.parse(tokens),
                    reference: placeholder.number,
                  }),
          },
        },
      });
      await waitFor(
        () => stub.commands.some((c) => c.params.requestId === "payment"),
        "payment settled",
      );
      if (starting) {
        clock.mockReturnValue(plan.expiresAt);
        finishDiscovery();
        await expect(pending).rejects.toThrow(
          "Browser Pay capture rules unavailable",
        );
      }
      expect(relay).not.toHaveBeenCalled();
      expect(
        stub.commands.find((c) => c.params.requestId === "payment")?.method,
      ).toBe("Fetch.failRequest");
    } finally {
      clock.mockRestore();
      finishDiscovery();
      await pending.then(
        (handle) => handle.detach(),
        () => undefined,
      );
      await stub.close();
    }
  },
);
