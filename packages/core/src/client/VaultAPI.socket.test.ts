import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpClient } from "./HttpClient";
import { VaultAPI } from "./VaultAPI";

describe("Vault retries over real HTTP sockets", () => {
  let server: Server;
  let calls: number;
  let vault: VaultAPI;

  beforeEach(async () => {
    calls = 0;
    server = createServer();
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    vault = new VaultAPI(
      new HttpClient({
        baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        timeout: 100,
        headers: {},
        versionPrefix: null,
      }),
      { budgetMs: 1_000 },
    );
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it("retries a stalled successful response body and recovers", async () => {
    server.on("request", (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (++calls === 1) res.write('{"A":');
      else res.end('{"A":"value"}');
    });
    await expect(vault.getAll("ref")).resolves.toEqual({ A: "value" });
    expect(calls).toBe(2);
  });

  it("does not retry a stalled unauthorized response body", async () => {
    server.on("request", (_req, res) => {
      calls++;
      res.writeHead(401, { "content-type": "application/json" });
      res.write('{"message":');
    });
    await expect(vault.getAll("ref")).rejects.toThrow("Request timeout");
    expect(calls).toBe(1);
  });

  it.each([
    [401, "text/plain"],
    [401, "application/json"],
    [403, "text/plain"],
    [429, "application/json"],
    [200, "text/plain"],
    [200, "application/json"],
    [503, "text/plain"],
    [503, "application/json"],
  ])(
    "preserves HTTP %i when a %s body disconnects",
    async (status, contentType) => {
      server.on("request", (_req, res) => {
        if (++calls === 1) {
          res.writeHead(status as number, {
            "content-type": contentType as string,
          });
          res.write('{"A":');
          setTimeout(() => res.destroy(), 20);
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end('{"A":"value"}');
        }
      });
      const pending = vault.getAll("ref");
      if ((status as number) >= 400 && (status as number) < 500) {
        await expect(pending).rejects.toMatchObject({ status });
        expect(calls).toBe(1);
      } else {
        await expect(pending).resolves.toEqual({ A: "value" });
        expect(calls).toBe(2);
      }
    },
  );

  it("does not replay a write after an interrupted JSON 429", async () => {
    server.on("request", (_req, res) => {
      calls++;
      res.writeHead(429, { "content-type": "application/json" });
      res.write('{"message":');
      setTimeout(() => res.destroy(), 20);
    });
    await expect(
      vault.set("ref", "key", { value: "value" }),
    ).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
  });

  it("returns null for a missing secret with an interrupted JSON 404", async () => {
    server.on("request", (_req, res) => {
      calls++;
      res.writeHead(404, { "content-type": "application/json" });
      res.write('{"message":');
      setTimeout(() => res.destroy(), 20);
    });
    await expect(vault.get("ref", "key")).resolves.toBeNull();
    expect(calls).toBe(1);
  });

  it.each(["vault", "non-vault"])(
    "does not replay a %s write after a cut-off successful JSON body",
    async (kind) => {
      server.on("request", (_req, res) => {
        calls++;
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"result":');
        setTimeout(() => res.destroy(), 20);
      });
      const http = new HttpClient({
        baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        timeout: 100,
        headers: {},
        versionPrefix: null,
      });
      const pending =
        kind === "vault"
          ? vault.set("ref", "key", { value: "value" })
          : http.request({
              method: "POST",
              url: "/transactions/id/costs",
              body: { amount: 1 },
            });
      await expect(pending).rejects.toMatchObject({ status: 200 });
      expect(calls).toBe(1);
    },
  );

  it("cancels a native fetch body read and does not retry it", async () => {
    const controller = new AbortController();
    server.on("request", (_req, res) => {
      calls++;
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"A":');
      setTimeout(() => controller.abort(new Error("caller canceled")), 20);
    });
    await expect(
      vault.getAll("ref", { signal: controller.signal }),
    ).rejects.toThrow("caller canceled");
    expect(calls).toBe(1);
  });
});
