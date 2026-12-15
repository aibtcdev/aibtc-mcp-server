import { beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  deleteWalletStorage,
  getKeystorePath,
  readAppConfig,
  readKeystore,
  readWalletIndex,
} from "../../src/utils/storage.js";

// tests/setup.ts points HOME at a scratch directory.
const dir = path.join(os.homedir(), ".aibtc");

beforeAll(async () => {
  await mkdir(dir, { recursive: true });
});

describe("wallet index and config", () => {
  it("are empty defaults when the files do not exist", async () => {
    expect((await readWalletIndex()).wallets).toEqual([]);
    expect((await readAppConfig()).activeWalletId).toBeNull();
  });

  it("refuse a corrupt file instead of reading it as empty", async () => {
    const index = path.join(dir, "wallets.json");
    const config = path.join(dir, "config.json");
    await writeFile(index, '{"wallets":[{"id":"w1"');
    await writeFile(config, "not json");
    await expect(readWalletIndex()).rejects.toThrow(/not valid JSON/);
    await expect(readAppConfig()).rejects.toThrow(/not valid JSON/);
    // Left as found, for the user to repair.
    expect(await readFile(index, "utf8")).toBe('{"wallets":[{"id":"w1"');
  });
});

describe("wallet ids", () => {
  it("accept a UUID", () => {
    expect(getKeystorePath("11111111-2222-4333-8444-555555555555")).toBe(
      path.join(dir, "wallets", "11111111-2222-4333-8444-555555555555", "keystore.json")
    );
  });

  it.each(["../..", "..", "a/b", "a\\b", "", "."])("refuse %j as a path", async (id) => {
    expect(() => getKeystorePath(id)).toThrow(/Invalid wallet id/);
    await expect(readKeystore(id)).rejects.toThrow(/Invalid wallet id/);
    await expect(deleteWalletStorage(id)).rejects.toThrow(/Invalid wallet id/);
  });
});
