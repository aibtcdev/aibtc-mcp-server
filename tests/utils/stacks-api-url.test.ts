import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// tests/setup.ts points HOME at a scratch directory.
const dir = path.join(os.homedir(), ".aibtc");
const configFile = path.join(dir, "config.json");

async function freshStorage() {
  vi.resetModules();
  return import("../../src/utils/storage.js");
}

describe("custom Stacks API URL", () => {
  beforeEach(async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(configFile, JSON.stringify({ version: 1, activeWalletId: null, autoLockTimeout: 15 }));
  });

  it("serves only the network it was set for", async () => {
    const storage = await freshStorage();
    await storage.setStacksApiUrl("http://localhost:3999", "testnet");

    expect(await storage.getStacksApiUrl("testnet")).toBe("http://localhost:3999");
    expect(await storage.getStacksApiUrl("mainnet")).toBe("");
    // and after a restart, read back from config.json
    const reloaded = await freshStorage();
    expect(await reloaded.getStacksApiUrl("mainnet")).toBe("");
    expect(await reloaded.getStacksApiUrl("testnet")).toBe("http://localhost:3999");
  });

  it("applies a URL saved before the network was recorded to the server's NETWORK only", async () => {
    await writeFile(
      configFile,
      JSON.stringify({ version: 1, activeWalletId: null, autoLockTimeout: 15, stacksApiUrl: "http://node:3999" })
    );
    const prev = process.env.NETWORK;
    process.env.NETWORK = "testnet";
    try {
      const storage = await freshStorage();
      expect(await storage.getStacksApiUrl("testnet")).toBe("http://node:3999");
      expect(await storage.getStacksApiUrl("mainnet")).toBe("");
    } finally {
      if (prev === undefined) delete process.env.NETWORK;
      else process.env.NETWORK = prev;
    }
  });

  it("clearStacksApiUrl clears only when the stored URL serves the requested network", async () => {
    const storage = await freshStorage();
    await storage.setStacksApiUrl("http://localhost:3999", "testnet");

    expect(await storage.clearStacksApiUrl("mainnet")).toBe(false);
    expect(await storage.getStacksApiUrl("testnet")).toBe("http://localhost:3999");

    const reloaded = await freshStorage();
    expect(await reloaded.getStacksApiUrl("testnet")).toBe("http://localhost:3999");

    expect(await reloaded.clearStacksApiUrl("testnet")).toBe(true);
    expect(await reloaded.getStacksApiUrl("testnet")).toBe("");
  });
});
