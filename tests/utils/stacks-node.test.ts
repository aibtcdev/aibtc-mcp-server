import { describe, expect, it, vi } from "vitest";

let customUrl = "";
vi.mock("../../src/utils/storage.js", () => ({ getStacksApiUrl: async () => customUrl }));

const { stacksNodeClient, nodeBroadcastClient } = await import("../../src/utils/stacks-node.js");

describe("stacksNodeClient", () => {
  it("uses Hiro for the network when no custom URL is saved", async () => {
    customUrl = "";
    expect((await stacksNodeClient("mainnet")).baseUrl).toBe("https://api.mainnet.hiro.so");
    expect((await stacksNodeClient("testnet")).baseUrl).toBe("https://api.testnet.hiro.so");
  });

  it("uses the URL saved with set_stacks_api_url", async () => {
    customUrl = "http://localhost:3999";
    expect((await stacksNodeClient("mainnet")).baseUrl).toBe("http://localhost:3999");
  });

describe("nodeBroadcastClient", () => {
  it("throws on a 5xx error page instead of reporting a rejection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })));
    await expect(nodeBroadcastClient.fetch("https://node.example/v2/transactions")).rejects.toThrow(/HTTP 502.*may or may not/);
    vi.unstubAllGlobals();
  });

  it("reports a 4xx text answer as a rejection", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("transaction rejected: bad nonce", { status: 400 })));
    const res = await nodeBroadcastClient.fetch("https://node.example/v2/transactions");
    expect(await res.json()).toEqual({ error: "HTTP 400", reason: "transaction rejected: bad nonce" });
    vi.unstubAllGlobals();
  });
});
});
