import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import type { RelayRequest, RelayResponse } from "./contract";
import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";
import { WIX_TOKENIZE_URL, WIX_DETAILS_PATH } from "./wix-handler";

const origin = "https://merchant.example";
const number = "4242424242424242";
const tokens = {
  number: "00000000-0000-4000-8000-000000000001",
  cvc: "00000000-0000-4000-8000-000000000002",
};
const tokenAnswer: RelayResponse = {
  outcome: "relayed",
  response: {
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      token: {
        token: tokens.number,
        securityCodeToken: tokens.cvc,
        creditCard: { expiration: { month: 4, year: 2031 } },
      },
    }),
  },
};
const initial = JSON.stringify({
  creditCard: { number, expiration: { month: 4, year: 2031 } },
  cvv: "000",
});
function continuation() {
  if (tokenAnswer.outcome !== "relayed") throw new Error("invalid fixture");
  const token = JSON.parse(tokenAnswer.response.body).token;
  return JSON.stringify({
    details: {
      paymentMethod: "CreditCard",
      card: {
        numberToken: token.token,
        securityCodeToken: token.securityCodeToken,
        holderName: "Synthetic Buyer",
        expiryMonth: token.creditCard.expiration.month,
        expiryYear: token.creditCard.expiration.year,
      },
    },
  });
}
async function fixture(
  selected = true,
  firstAnswer = tokenAnswer,
  configuredNumber = number,
) {
  const calls: RelayRequest[] = [];
  const events: InterceptorEvent[] = [];
  const stub = await startCdpStub((command) => {
    if (command.method === "Target.getTargets") return { targetInfos: [] };
    if (command.method === "Runtime.evaluate")
      return {
        result: {
          value:
            command.params.expression === "location.origin"
              ? origin
              : origin + "/checkout",
        },
      };
  });
  const handle = await attachInterceptor(stub.url, {
    placeholder: {
      number: configuredNumber,
      injectionRef: "00000000-0000-4000-8000-000000000003",
    },
    processorProfiles: selected
      ? [{ profileId: "wix", environment: "live" }]
      : [],
    relay: stubPaymentRelay(async (input) => {
      calls.push(input);
      return input.request.url === WIX_TOKENIZE_URL
        ? firstAnswer
        : {
            outcome: "relayed",
            response: { status: 200, headers: {}, body: '{"accepted":true}' },
          };
    }),
  });
  handle.on((event) => events.push(event));
  const addPage = async (sessionId: string) => {
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId,
        waitingForDebugger: true,
        targetInfo: {
          targetId: sessionId + "-target",
          type: "page",
          url: origin,
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (c) =>
            c.sessionId === sessionId &&
            c.method === "Runtime.runIfWaitingForDebugger",
        ),
      "page ready",
    );
  };
  await addPage("page");
  const pause = (id: string, url: string, body: string, sessionId = "page") =>
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId,
      params: {
        requestId: id,
        resourceType: "XHR",
        frameId: sessionId + "-frame",
        request: {
          url,
          method: "POST",
          postData: body,
          headers: {
            "content-type": "application/json",
            cookie: "session=synthetic",
            "x-wix-client-artifact-id": "fixture",
          },
        },
      },
    });
  const done = (id: string) =>
    waitFor(
      () =>
        stub.commands.some(
          (c) =>
            [
              "Fetch.fulfillRequest",
              "Fetch.failRequest",
              "Fetch.continueRequest",
            ].includes(c.method) && c.params.requestId === id,
        ),
      "request settled",
    );
  return {
    calls,
    events,
    stub,
    addPage,
    pause,
    done,
    close: async () => {
      await handle.detach();
      await stub.close();
    },
  };
}

describe("Wix tokenization and token-only continuation interception", () => {
  it.each([number, "4242 4242 4242 4242", "4242-4242-4242-4242"])(
    "relays both steps with formatted placeholder %s, retaining merchant headers",
    async (configuredNumber) => {
      const f = await fixture(true, tokenAnswer, configuredNumber);
      try {
        f.pause("tokenize", WIX_TOKENIZE_URL, initial);
        await f.done("tokenize");
        const next = continuation();
        expect(next).not.toContain(number);
        f.pause("details", origin + WIX_DETAILS_PATH, next);
        await f.done("details");
        expect(f.calls).toHaveLength(2);
        expect(f.calls.map((c) => c.profileId)).toEqual(["wix", "wix"]);
        expect(f.calls[1].injectionRef).toBe(f.calls[0].injectionRef);
        expect(f.calls[1].request.headers).toMatchObject({
          cookie: "session=synthetic",
          "x-wix-client-artifact-id": "fixture",
        });
        expect(f.calls[1].request.body).toBe(next);
        expect(
          f.stub.commands.filter(
            (c) =>
              c.method === "Fetch.continueRequest" &&
              c.params.requestId === "details",
          ),
        ).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
  );
  it("does not treat another tab or an unarmed page as this checkout's continuation", async () => {
    const f = await fixture();
    try {
      f.pause("unarmed", origin + WIX_DETAILS_PATH, continuation());
      await f.done("unarmed");
      expect(f.calls).toHaveLength(0);
      f.pause("tokenize", WIX_TOKENIZE_URL, initial);
      await f.done("tokenize");
      await f.addPage("other");
      f.pause(
        "other-details",
        origin + WIX_DETAILS_PATH,
        continuation(),
        "other",
      );
      await f.done("other-details");
      expect(f.calls).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
  it.each(["disabled", "refused", "unknown"] as const)(
    "does not arm continuation after %s",
    async (kind) => {
      const answer: RelayResponse =
        kind === "unknown"
          ? { outcome: "unknown" }
          : kind === "refused"
            ? {
                outcome: "refused",
                reason: "card_fields_invalid",
                retryable: false,
              }
            : tokenAnswer;
      const f = await fixture(kind !== "disabled", answer);
      try {
        f.pause("tokenize", WIX_TOKENIZE_URL, initial);
        await f.done("tokenize");
        f.pause("details", origin + WIX_DETAILS_PATH, continuation());
        await f.done("details");
        expect(f.calls).toHaveLength(1);
        expect(f.calls[0].profileId).toBe(
          kind === "disabled" ? undefined : "wix",
        );
      } finally {
        await f.close();
      }
    },
  );
  it("sends changed opaque tokens to authoritative backend validation instead of continuing unchecked", async () => {
    const f = await fixture();
    try {
      f.pause("tokenize", WIX_TOKENIZE_URL, initial);
      await f.done("tokenize");
      f.pause(
        "changed",
        origin + WIX_DETAILS_PATH,
        continuation().replace(tokens.cvc, "changed-token"),
      );
      await f.done("changed");
      expect(f.calls).toHaveLength(2);
      expect(f.calls[1].request.body).toContain("changed-token");
    } finally {
      await f.close();
    }
  });
});
