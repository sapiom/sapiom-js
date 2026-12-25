import { describe, it, expect } from "vitest";

import { ok } from "./shared.js";

function parse(result: ReturnType<typeof ok>): any {
  return JSON.parse(result.content[0]!.text);
}

describe("ok", () => {
  it("serializes plain data unchanged", () => {
    const result = ok({ outcome: "completed", steps: [{ name: "a" }] });

    expect(result.isError).toBeUndefined();
    expect(parse(result)).toEqual({
      outcome: "completed",
      steps: [{ name: "a" }],
    });
  });

  it("keeps the rest of the payload when a nested value is a bigint", () => {
    const trace = {
      outcome: "completed",
      steps: [{ name: "pay", output: { amount: 10n, currency: "USDC" } }],
    };

    const result = ok(trace);

    expect(result.isError).toBeUndefined();
    expect(parse(result)).toEqual({
      _serializationError: expect.stringContaining("BigInt"),
      data: {
        outcome: "completed",
        steps: [
          {
            name: "pay",
            output: { amount: "[unserializable: 10n]", currency: "USDC" },
          },
        ],
      },
    });
  });

  it("marks bigints inside arrays and at the top level", () => {
    expect(parse(ok([1n, 2]))).toMatchObject({
      data: ["[unserializable: 1n]", 2],
    });
    expect(parse(ok(-5n))).toMatchObject({ data: "[unserializable: -5n]" });
  });

  it("marks a circular reference instead of throwing", () => {
    const node: Record<string, unknown> = { name: "loop" };
    node.self = node;

    expect(parse(ok(node))).toMatchObject({
      _serializationError: expect.stringContaining("circular"),
      data: { name: "loop", self: "[Circular]" },
    });
  });

  it("marks a property whose getter throws", () => {
    const value = {
      fine: 1,
      get broken(): never {
        throw new Error("boom");
      },
    };

    expect(parse(ok(value))).toMatchObject({
      data: { fine: 1, broken: "[unserializable: boom]" },
    });
  });
});
