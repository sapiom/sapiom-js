import { attachInterceptor, type InterceptorEvent } from "./interceptor";
import { startCdpStub, waitFor } from "../test/cdp-stub";
import { stubPaymentRelay } from "../test/stub-relay";

const number = "4242424242424242";
const invalid = Buffer.concat([
  Buffer.from(`number=${number}&note=`),
  Buffer.from([0xff]),
]);
const multipart =
  '--b\r\nContent-Disposition: form-data; name="file"; filename="private.txt"\r\n\r\n\r\n--b--';

type Case = {
  name: string;
  request?: Record<string, unknown>;
  networkId?: string;
  resourceType?: string;
  reply?: unknown;
  commandError?: boolean;
  reason: string;
  source: string;
  recognition?: string;
  category?: string;
};

const cases: Case[] = [
  {
    name: "missing network ID",
    reason: "missing_network_id",
    source: "network",
  },
  {
    name: "failed CDP command",
    networkId: "private-network",
    commandError: true,
    reason: "command_failed",
    source: "network",
    resourceType: "XHR",
    category: "xhr",
  },
  {
    name: "missing reply body",
    networkId: "private-network",
    reply: {},
    reason: "empty_body_reply",
    source: "network",
    resourceType: "Fetch",
    category: "fetch",
  },
  {
    name: "empty reply body",
    networkId: "private-network",
    reply: { postData: "" },
    reason: "empty_body_reply",
    source: "network",
    resourceType: "Document",
    category: "document",
  },
  {
    name: "omitted multipart file",
    networkId: "private-network",
    request: { headers: { "content-type": "multipart/form-data; boundary=b" } },
    reply: { postData: multipart },
    reason: "multipart_file_omitted",
    source: "network",
    resourceType: "Ping",
    category: "ping",
  },
  {
    name: "non UTF8 entries",
    request: { postDataEntries: [{ bytes: invalid.toString("base64") }] },
    reason: "text_not_exact",
    source: "entries",
    recognition: "after_match",
    resourceType: "private-resource-type",
    category: "other",
  },
  {
    name: "lossy inline text",
    request: { postData: `number=${number}&note=\uFFFD` },
    reason: "text_not_exact",
    source: "inline",
    recognition: "after_match",
  },
  {
    name: "lossy fetched text",
    networkId: "private-network",
    reply: { postData: `number=${number}&note=\uFFFD` },
    reason: "text_not_exact",
    source: "network",
    recognition: "after_match",
  },
  {
    name: "non UTF8 fetched bytes",
    networkId: "private-network",
    reply: { postData: invalid.toString("base64"), base64Encoded: true },
    reason: "text_not_exact",
    source: "network",
    recognition: "after_match",
  },
];

async function exercise(
  testCase: Case,
  behavior: "fail" | "continue" | "relay" = "fail",
  loggerThrows = false,
) {
  const warnings: { message: string; fields: unknown }[] = [];
  const events: InterceptorEvent[] = [];
  let sends = 0;
  const stub = await startCdpStub((command) => {
    if (command.method === "Target.getTargets") return { targetInfos: [] };
    if (command.method === "Runtime.evaluate")
      return { result: { value: "https://shop.example/checkout" } };
    if (command.method === "Network.getRequestPostData") {
      if (testCase.commandError)
        throw new Error("private-error-with-request-data");
      return testCase.reply;
    }
  });
  const handle = await attachInterceptor(stub.url, {
    placeholder: { number, injectionRef: "private-injection" },
    profileId: "shopify-card-vault",
    logger: {
      warn(message, fields) {
        warnings.push({ message, fields });
        if (loggerThrows) throw new Error("private-logger-error");
      },
    },
    relay: stubPaymentRelay(async () => {
      sends++;
      return {
        outcome: "relayed",
        response: { status: 200, headers: {}, body: "{}" },
      };
    }),
  });
  try {
    handle.on((event) => events.push(event));
    stub.emit({
      method: "Target.attachedToTarget",
      params: {
        sessionId: "private-session",
        waitingForDebugger: true,
        targetInfo: {
          targetId: "private-target",
          type: "page",
          url: "https://shop.example/checkout",
        },
      },
    });
    await waitFor(
      () =>
        stub.commands.some(
          (command) => command.method === "Runtime.runIfWaitingForDebugger",
        ),
      "page armed",
    );
    stub.emit({
      method: "Fetch.requestPaused",
      sessionId: "private-session",
      params: {
        requestId: "private-request",
        networkId: testCase.networkId,
        resourceType: testCase.resourceType,
        request: {
          url: "https://checkout.example/private-path",
          method: "POST",
          headers: { "x-private": "private-header" },
          hasPostData: true,
          ...testCase.request,
        },
      },
    });
    const terminal =
      behavior === "fail"
        ? "Fetch.failRequest"
        : behavior === "continue"
          ? "Fetch.continueRequest"
          : "Fetch.fulfillRequest";
    await waitFor(
      () => stub.commands.some((command) => command.method === terminal),
      terminal,
    );
    const diagnostics = warnings.filter(
      (warning) => warning.message === "request body unreadable",
    );
    if (behavior === "fail") {
      // The command reaches the stub before Chrome's reply settles the SDK event.
      await waitFor(
        () => events.some((event) => event.type === "failed"),
        "body-read failure acknowledged",
      );
      expect(events).toContainEqual(
        expect.objectContaining({ type: "failed", reason: "unreadable_body" }),
      );
      expect(diagnostics).toEqual([
        {
          message: "request body unreadable",
          fields: {
            reason: testCase.reason,
            source: testCase.source,
            recognition: testCase.recognition ?? "before_match",
            category: testCase.category ?? "unknown",
          },
        },
      ]);
      expect(
        stub.commands.some(
          (command) => command.method === "Fetch.continueRequest",
        ),
      ).toBe(false);
      expect(JSON.stringify(diagnostics)).not.toMatch(
        /private|4242|https|filename/,
      );
    } else {
      expect(diagnostics).toEqual([]);
    }
    expect(sends).toBe(behavior === "relay" ? 1 : 0);
  } finally {
    await handle.detach();
    await stub.close();
  }
}

describe("bounded body-read diagnostics", () => {
  it.each(cases)(
    "classifies $name through the actual reader",
    async (testCase) => exercise(testCase),
  );
  it("keeps refusing when the logger throws", async () =>
    exercise(cases[0], "fail", true));
  it("continues unmatched non-UTF8 traffic without claiming recognition", async () =>
    exercise(
      {
        name: "unmatched",
        request: {
          postDataEntries: [{ bytes: Buffer.from([0xff]).toString("base64") }],
        },
        reason: "",
        source: "",
      },
      "continue",
    ));
  it("joins split multibyte entries without a false diagnostic", async () => {
    const bytes = Buffer.from(`number=${number}&note=é`);
    await exercise(
      {
        name: "valid",
        request: {
          postDataEntries: [
            { bytes: bytes.subarray(0, -1).toString("base64") },
            { bytes: bytes.subarray(-1).toString("base64") },
          ],
        },
        reason: "",
        source: "",
      },
      "relay",
    );
  });
});
