import http from "http";
import { AddressInfo } from "net";
import { SapiomClient } from "@sapiom/core";
import { createClient } from "./node-http";

describe("response body decoding", () => {
  let server: http.Server;
  let baseUrl: string;
  let body: Buffer;
  let contentType: string;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": contentType });
      // One byte per write so multi-byte characters straddle chunk boundaries.
      let i = 0;
      const next = () => {
        if (i >= body.length) return res.end();
        res.write(body.subarray(i, i + 1), () => setImmediate(next));
        i += 1;
      };
      next();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  const client = () =>
    createClient({
      sapiomClient: {} as unknown as SapiomClient,
      enabled: false,
    });

  const text = "héllo 世界 😀 ünï";

  it("preserves multi-byte characters split across chunks in JSON", async () => {
    contentType = "application/json";
    body = Buffer.from(JSON.stringify({ text }), "utf8");
    const res = await client().request<{ text: string }>({
      method: "GET",
      url: baseUrl,
      headers: {},
    });
    expect(res.data.text).toBe(text);
    expect(res.data.text).not.toContain("�");
  });

  it("preserves multi-byte characters split across chunks in plain text", async () => {
    contentType = "text/plain; charset=utf-8";
    body = Buffer.from(text, "utf8");
    const res = await client().request<string>({
      method: "GET",
      url: baseUrl,
      headers: {},
    });
    expect(res.data).toBe(text);
  });
});
