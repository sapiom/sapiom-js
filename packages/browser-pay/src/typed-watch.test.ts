import { createContext, runInContext } from "node:vm";

import type { CdpConnection } from "./cdp";
import {
  TYPED_BINDING,
  TYPED_PAYLOAD,
  typedFrameUrl,
  typedWatchScript,
} from "./typed-watch";

const NUMBER = "4242 4242 4242 4242";

type Listener = (event: unknown) => void;

function page(script = typedWatchScript(NUMBER)) {
  const payloads: unknown[] = [];
  const listeners: { name: string; listener: Listener; capture: unknown }[] =
    [];
  const world = createContext({
    [TYPED_BINDING]: (payload: unknown) => payloads.push(payload),
    document: {
      addEventListener: (name: string, listener: Listener, capture: unknown) =>
        listeners.push({ name, listener, capture }),
    },
  });
  runInContext(script, world);
  const fire = (name: string, event: unknown) => {
    for (const entry of listeners) {
      if (entry.name === name) entry.listener(event);
    }
  };
  return { payloads, listeners, world, fire };
}

/** An event as the document sees it: `field` is the innermost target. */
function typedInto(field: unknown) {
  return { target: field, composedPath: () => [field, {}] };
}

describe("typed placeholder watch script", () => {
  it("listens for input and change on the document in the capture phase", () => {
    const { listeners } = page();
    expect(
      listeners.map(({ name, capture }) => ({ name, capture })),
    ).toStrictEqual([
      { name: "input", capture: true },
      { name: "change", capture: true },
    ]);
  });

  it.each([
    "4242424242424242",
    "4242 4242 4242 4242",
    "4242-4242-4242-4242",
    " 4242 4242 4242 4242 ",
  ])("calls the binding with the fixed payload for %j", (value) => {
    const { payloads, fire } = page();
    fire("input", typedInto({ value }));
    expect(payloads).toStrictEqual([TYPED_PAYLOAD]);
  });

  it.each([
    ["a partial number", "4242 4242 4242 424"],
    ["another card", "4111 1111 1111 1111"],
    ["the number with more digits after it", "4242 4242 4242 4242 1"],
    ["an empty field", ""],
    ["a field with no string value", 4242424242424242],
  ])("stays silent for %s", (_name, value) => {
    const { payloads, fire } = page();
    fire("input", typedInto({ value }));
    fire("change", typedInto({ value }));
    fire("input", typedInto(undefined));
    fire("input", {});
    expect(payloads).toStrictEqual([]);
  });

  it("matches on change, and reads the field inside an open shadow root", () => {
    const { payloads, fire } = page();
    const host = { value: undefined };
    fire("change", {
      target: host,
      composedPath: () => [{ value: NUMBER }, host],
    });
    expect(payloads).toStrictEqual([TYPED_PAYLOAD]);
  });

  it("falls back to the event target when the path is empty", () => {
    const { payloads, fire } = page();
    fire("input", { target: { value: NUMBER }, composedPath: () => [] });
    expect(payloads).toStrictEqual([TYPED_PAYLOAD]);
  });

  it("calls the binding once per document", () => {
    const { payloads, fire } = page();
    fire("input", typedInto({ value: NUMBER }));
    fire("input", typedInto({ value: NUMBER }));
    fire("change", typedInto({ value: NUMBER }));
    expect(payloads).toStrictEqual([TYPED_PAYLOAD]);
  });

  it("never passes the field's value to the binding", () => {
    const { payloads, fire } = page();
    fire("input", typedInto({ value: "4111 1111 1111 1111" }));
    fire("input", typedInto({ value: NUMBER }));
    expect(JSON.stringify(payloads)).not.toMatch(/\d/);
  });

  it("removes the binding from the global, so a second run does nothing", () => {
    const { listeners, world } = page();
    expect(
      runInContext(
        `typeof globalThis[${JSON.stringify(TYPED_BINDING)}]`,
        world,
      ),
    ).toBe("undefined");
    runInContext(typedWatchScript(NUMBER), world);
    expect(listeners).toHaveLength(2);
  });

  it("does nothing in a world without the binding", () => {
    const listeners: unknown[] = [];
    const world = createContext({
      document: { addEventListener: () => listeners.push(1) },
    });
    runInContext(typedWatchScript(NUMBER), world);
    expect(listeners).toHaveLength(0);
  });

  it("survives a field whose value getter throws", () => {
    const { payloads, fire } = page();
    const field = {
      get value(): string {
        throw new Error("detached");
      },
    };
    expect(() => fire("input", typedInto(field))).not.toThrow();
    fire("input", typedInto({ value: NUMBER }));
    expect(payloads).toStrictEqual([TYPED_PAYLOAD]);
  });
});

describe("typedFrameUrl", () => {
  it("falls back to the target's URL as it was when the number was typed", async () => {
    const session = { sessionId: "s", url: "https://shop.example/checkout" };
    const connection = {
      send: async () => {
        session.url = "https://shop.example/order/failed";
        throw new Error("context destroyed");
      },
    } as unknown as CdpConnection;
    await expect(typedFrameUrl(connection, session, 1)).resolves.toBe(
      "https://shop.example/checkout",
    );
  });
});
