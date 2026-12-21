import { startCdpStub, waitFor } from "../test/cdp-stub";
import fixture from "../test/capture/capture-plan.v2.fixture.json";
import { ADYEN_WATCH_WORLD } from "./adyen-blobs";
import { HELD_PLACEHOLDER_ORIGIN } from "./typed-watch";
import { attachInterceptor, httpPaymentRelay } from "./index";

// Replay the two released tokenizer shapes against the backend v2 fixture.
const [card, clover] = fixture.rules;
const widget = "https://checkout.sandbox.dev.clover.com";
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

it.each([false, true])(
  "proves each token POST independently of the store hint; app limits Clover only: %s",
  async (restricted) => {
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
    const plan = { ...fixture, expiresAt: Date.now() + 60_000 };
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
                    savedPsp: "clover",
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
    const profiles = [{ profileId: "clover", environment: "test" as const }];
    const pending = attachInterceptor(stub.url, {
      placeholder,
      rules: { pageOrigin, mode: "test" },
      relay,
      processorProfiles: restricted ? profiles : undefined,
    });
    profiles.push({ profileId: "cardconnect", environment: "test" });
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
      const url = clover.origin + clover.path;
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
              ...(profileId === "clover" ? { apikey: "widget-key" } : {}),
            },
          },
        },
      });
      expect(posts.slice(1)).toEqual([
        ...(restricted
          ? []
          : [
              sent(
                "cardconnect",
                account,
                card.origin + card.path,
                card.origin,
              ),
            ]),
        sent("clover", tokens, url, widget),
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
