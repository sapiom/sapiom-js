import { startCdpStub, waitFor } from "../test/cdp-stub";
import fixture from "../test/capture/capture-plan.v2.fixture.json";
import negotiated from "../test/capture/capture-plan.v2.negotiated.fixture.json";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import { attachInterceptor, httpPaymentRelay } from "./index";

// Replay the two released tokenizer shapes against the backend v2 fixture.
const [releasedCard, releasedWidget] = fixture.rules;
const cloverWidget = "https://checkout.sandbox.dev.clover.com";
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

// The backend HTTP example-vault selector deliberately omits headers, unlike Clover.
const vault = {
  id: "example-vault/hosted/test/token",
  origin: "https://vault.example",
  path: "/v1/tokens",
  frame: "session-widget-lineage",
  widgetOrigin: "https://checkout.vault.example",
  method: "POST",
  capability: "session-widget-lineage",
  mediaType: "application/json",
  query: "none",
};

// New PSPs must be able to reuse the recorded payment formats without a client release.
it.each([
  { format: "legacy", restricted: false },
  { format: "legacy", restricted: true },
  { format: "negotiated", restricted: false },
  { format: "example-vault", restricted: false },
  { format: "keyed-widget", restricted: false },
  { format: "mixed", restricted: false },
  { format: "mixed", restricted: true },
])(
  "recognizes served formats independently of the hint ($format, restricted: $restricted)",
  async ({ format, restricted }) => {
    const mixed = format === "mixed";
    const keyed = format === "keyed-widget";
    const usesVault = mixed || keyed || format === "example-vault";
    const accountProfile = mixed ? "acquirer-east" : "cardconnect";
    const widgetProfile = usesVault ? "example-vault" : "clover";
    const widget = usesVault ? vault.widgetOrigin : cloverWidget;
    const card = mixed
      ? {
          ...releasedCard,
          id: `${accountProfile}/tokenizer/test/token`,
          origin: "https://secure.east.example",
        }
      : releasedCard;
    const widgetRule = keyed
      ? { ...vault, headers: ["apikey"] }
      : usesVault
        ? vault
        : releasedWidget;
    const unsupported = {
      ...releasedCard,
      id: "other/new/test/token",
      origin: "https://other.example",
      frame: "future-proof",
      capability: "future-proof",
      mediaType: "application/x-www-form-urlencoded",
      query: "fixed",
      fieldNames: ["encrypted_account"],
    };
    const missingOrigin = {
      ...releasedWidget,
      id: "another/widget/test/token",
      origin: "https://token.another.example",
    };
    let pageOrigin = fixture.merchantOrigin;
    let widgetOrigin = widget;
    const stub = await startCdpStub(({ method, params }) => {
      if (method === "Target.getTargets") return { targetInfos: [] };
      if (method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: { id: "page" },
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
        return { result: { value: card.origin } };
      if (
        method === "Runtime.evaluate" &&
        params.expression === "location.origin"
      )
        return { result: { value: pageOrigin } };
    });
    const posts: { url: string; key: string | null; body: unknown }[] = [];
    const plan = {
      ...fixture,
      rules: mixed
        ? [unsupported, missingOrigin, card, widgetRule]
        : format === "negotiated"
          ? negotiated.rules
          : [card, widgetRule],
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
              : {
                  outcome: "relayed",
                  response: { status: 200, headers: {}, body: "{}" },
                },
          ),
        );
      },
    });
    const profiles = [
      { profileId: widgetProfile, environment: "test" as const },
    ];
    const pending = attachInterceptor(stub.url, {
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
            capabilities: [
              "json-fields-v2",
              "same-origin-placeholder",
              "session-widget-lineage",
              "widget-origin-v1",
            ],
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
            auxData: { isDefault: false, frameId: "number" },
          },
        },
      });
      const pause = async (
        id: string,
        frameId: string,
        url: string,
        postData: string,
        expected = "Fetch.failRequest",
      ) => {
        stub.emit({
          method: "Fetch.requestPaused",
          sessionId: "tab",
          params: {
            requestId: id,
            frameId,
            resourceType: "XHR",
            request: {
              url,
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                apikey: "widget-key",
                Cookie: "private",
              },
              postData,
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
      const refusals: string[] = [];
      handle.on((event) => {
        if (event.type === "failed") refusals.push(event.reason);
      });
      const url = widgetRule.origin + widgetRule.path;
      if (mixed) {
        await pause(
          "unsupported",
          "number",
          unsupported.origin + unsupported.path,
          account,
        );
        widgetOrigin = cloverWidget;
        await pause(
          "missing origin",
          "widget",
          missingOrigin.origin + missingOrigin.path,
          tokens,
        );
        await pause("cannot inherit Clover origin", "widget", url, tokens);
        widgetOrigin = widget;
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
        tokens.replace('"4242"', '"1111"'),
      );
      await pause("query", "widget", url + "?extra", tokens);
      // Missing token proof is a destination refusal, not competing handler claims.
      expect(refusals[refusals.length - 1]).toBe("destination_not_allowed");
      await pause("wrong frame", "page", card.origin + card.path, account);
      widgetOrigin = "https://other.example";
      await pause("unrelated widget", "widget", url, tokens);
      widgetOrigin = widget;
      pageOrigin = "https://sibling.example";
      await pause("wrong store", "widget", url, tokens);
      pageOrigin = fixture.merchantOrigin;
      expect(posts).toHaveLength(1);
      await pause(
        "number",
        "number",
        card.origin + card.path,
        account,
        restricted ? "Fetch.failRequest" : "Fetch.fulfillRequest",
      );
      await pause("widget", "widget", url, tokens, "Fetch.fulfillRequest");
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
              "content-type": "application/json",
              origin,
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
                card.origin,
              ),
            ]),
        sent(widgetProfile, tokens, url, widget),
      ]);
      const clock = jest.spyOn(Date, "now").mockReturnValue(plan.expiresAt);
      try {
        await pause("expired", "widget", url, tokens);
      } finally {
        clock.mockRestore();
      }
      expect(posts).toHaveLength(restricted ? 2 : 3);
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
