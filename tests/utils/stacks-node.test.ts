import { describe, expect, it, vi } from "vitest";

let customUrl = "";
vi.mock("../../src/utils/storage.js", () => ({ getStacksApiUrl: async () => customUrl }));

const { stacksNodeClient } = await import("../../src/utils/stacks-node.js");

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
});
