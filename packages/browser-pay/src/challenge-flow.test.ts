import { ChallengeFlow } from "./challenge-flow";
import { CdpConnection } from "./cdp";
import { startCdpStub } from "../test/cdp-stub";

it("drops a pending challenge and rejects new work after the attachment closes", async () => {
  const stub = await startCdpStub(() => undefined);
  try {
    const connection = await CdpConnection.connect(stub.url);
    try {
      const emit = jest.fn();
      const flow = new ChallengeFlow(
        connection,
        new Map(),
        {
          placeholder: { number: "4242424242424242", injectionRef: "fixture" },
        },
        emit,
      );
      const request = { url: "https://acs.example/auth", method: "POST" };
      const challenge = flow.reserveChallenge(request, "page");
      expect(challenge).toBeDefined();
      flow.close();
      flow.resolveChallenge(
        { challenge },
        flow.readChallenge(request, "creq=opaque"),
      );
      flow.settleChallenge({ challenge }, true);
      expect(flow.reserveChallenge(request, "page")).toBeUndefined();
      expect(await flow.submit("page", "synthetic")).toBe(false);
      expect(emit).not.toHaveBeenCalled();
      expect(stub.commands).toHaveLength(0);
    } finally {
      connection.close();
    }
  } finally {
    await stub.close();
  }
});
