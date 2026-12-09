import { recognisePsp } from "./handler-registry";
import type { HandlerPorts, HeldRequest, PspHandler } from "./psp-handler";
const request: HeldRequest = {
  url: "https://processor.example/token",
  method: "POST",
  body: "{}",
  frameId: "frame",
  resourceType: "XHR",
  observedHashes: [],
};
const ports: HandlerPorts = {
  frameInSession: async () => true,
  placeholderOrigin: async () => "https://processor.example",
};
const handler = (profileId: string, claimed: boolean): PspHandler => ({
  profileId,
  recognise: jest.fn(async () =>
    claimed
      ? { environment: "test" as const, forwardHeaders: ["content-type"] }
      : undefined,
  ),
});
describe("processor recognition registry", () => {
  it("examines a second claimant and refuses ambiguity instead of choosing the first", async () => {
    const first = handler("first", true);
    const second = handler("second", true);
    expect(await recognisePsp(request, ports, [first, second])).toEqual({
      kind: "refused",
    });
    expect(second.recognise).toHaveBeenCalledTimes(1);
  });
  it("refuses two claims even if they name the same profile", async () => {
    expect(
      await recognisePsp(request, ports, [
        handler("same", true),
        handler("same", true),
      ]),
    ).toEqual({ kind: "refused" });
  });
  it("keeps one match after checking every handler", async () => {
    const last = handler("miss", false);
    expect(
      await recognisePsp(request, ports, [
        handler("first", false),
        handler("chosen", true),
        last,
      ]),
    ).toMatchObject({ kind: "matched", profileId: "chosen" });
    expect(last.recognise).toHaveBeenCalledTimes(1);
  });
  it("leaves unmatched requests on the existing path", async () => {
    expect(await recognisePsp(request, ports, [])).toEqual({ kind: "none" });
  });
  it("refuses recognition exceptions without falling through", async () => {
    expect(
      await recognisePsp(request, ports, [
        {
          profileId: "broken",
          recognise: async () => {
            throw new Error("private");
          },
        },
      ]),
    ).toEqual({ kind: "refused" });
  });
});
