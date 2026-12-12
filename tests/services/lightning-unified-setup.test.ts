/**
 * Tests for setupFromMainMnemonic — the unified-mnemonic Lightning setup that
 * wallet_create / wallet_import call to derive a Spark-backed Lightning wallet
 * from the same mnemonic as the main Stacks/BTC wallet.
 *
 * Runs offline: fs/promises is stubbed with an in-memory map and
 * SparkLightningProvider.initialize is mocked so no real Spark call is made.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import path from "path";
import os from "os";

// --- in-memory fs ----------------------------------------------------------

const files = new Map<string, string>();
const dirs = new Set<string>();

class ENOENTError extends Error {
  code = "ENOENT";
}

vi.mock("fs/promises", () => {
  const mkdir = vi.fn(async (p: string) => {
    dirs.add(p);
  });
  const access = vi.fn(async (p: string) => {
    if (!files.has(p) && !dirs.has(p)) throw new ENOENTError(`ENOENT: ${p}`);
  });
  const readFile = vi.fn(async (p: string) => {
    if (!files.has(p)) throw new ENOENTError(`ENOENT: ${p}`);
    return files.get(p)!;
  });
  const writeFile = vi.fn(async (p: string, content: string) => {
    files.set(p, content);
  });
  const rename = vi.fn(async (from: string, to: string) => {
    const content = files.get(from);
    if (content === undefined) throw new ENOENTError(`ENOENT: ${from}`);
    files.set(to, content);
    files.delete(from);
  });

  const api = { mkdir, access, readFile, writeFile, rename };
  return { default: api, ...api };
});

// --- spark provider stub ---------------------------------------------------

const sparkInitialize = vi.fn(async () => ({
  getDepositAddress: vi.fn(async () => "bc1qfake-deposit-address-from-spark"),
  getBalance: vi.fn(async () => ({ balanceSats: 0 })),
  // intentionally omit getLightningAddress to exercise the safeLightningAddress
  // fallback path (returns null when provider doesn't implement it)
}));

vi.mock("../../src/services/lightning/spark-provider.js", () => ({
  SparkLightningProvider: {
    initialize: sparkInitialize,
  },
}));

// --- import after mocks ----------------------------------------------------

const { getLightningManager } = await import(
  "../../src/services/lightning-manager.js"
);

const KEYSTORE_PATH = path.join(
  os.homedir(),
  ".aibtc",
  "lightning",
  "keystore.json"
);

// Standard BIP39 test vector — 12 words, validates against the wordlist.
const VALID_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("LightningManager.setupFromMainMnemonic", () => {
  beforeEach(() => {
    files.clear();
    dirs.clear();
    sparkInitialize.mockClear();
    // reset singleton's in-memory session so each test starts clean
    (getLightningManager() as unknown as { session: unknown }).session = null;
  });

  it("skips on testnet with reason 'network-unsupported'", async () => {
    const result = await getLightningManager().setupFromMainMnemonic(
      VALID_MNEMONIC,
      "password-1234",
      "test-wallet",
      "testnet"
    );

    expect(result.kind).toBe("skipped");
    if (result.kind === "skipped") {
      expect(result.reason).toBe("network-unsupported");
      expect(result.message).toMatch(/mainnet/i);
    }

    // Spark must not have been called
    expect(sparkInitialize).not.toHaveBeenCalled();
    // No keystore written
    expect(files.has(KEYSTORE_PATH)).toBe(false);
  });

  it("skips when an existing Lightning keystore is present", async () => {
    const existingKeystore = JSON.stringify({
      version: 1,
      walletId: "pre-existing",
      name: "old-lightning",
      network: "mainnet",
      encrypted: { ciphertext: "x", iv: "y", salt: "z", tag: "w" },
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    files.set(KEYSTORE_PATH, existingKeystore);

    const result = await getLightningManager().setupFromMainMnemonic(
      VALID_MNEMONIC,
      "password-1234",
      "test-wallet",
      "mainnet"
    );

    expect(result.kind).toBe("skipped");
    if (result.kind === "skipped") {
      expect(result.reason).toBe("existing-lightning-wallet");
    }

    expect(sparkInitialize).not.toHaveBeenCalled();
    // Keystore content untouched
    expect(files.get(KEYSTORE_PATH)).toBe(existingKeystore);
  });

  it("creates a Lightning wallet on mainnet from the main mnemonic", async () => {
    const result = await getLightningManager().setupFromMainMnemonic(
      VALID_MNEMONIC,
      "password-1234",
      "test-wallet",
      "mainnet"
    );

    expect(result.kind).toBe("setup");
    if (result.kind === "setup") {
      expect(result.depositAddress).toBe(
        "bc1qfake-deposit-address-from-spark"
      );
      expect(result.lightningAddress).toBeNull();
      expect(result.walletId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    }

    // Spark was initialized exactly once with the user's mnemonic + mainnet
    expect(sparkInitialize).toHaveBeenCalledTimes(1);
    expect(sparkInitialize).toHaveBeenCalledWith(VALID_MNEMONIC, "mainnet");

    // Keystore was persisted
    expect(files.has(KEYSTORE_PATH)).toBe(true);
    const persisted = JSON.parse(files.get(KEYSTORE_PATH)!);
    expect(persisted.network).toBe("mainnet");
    expect(persisted.name).toBe("test-wallet");
    expect(persisted.encrypted).toBeDefined();
    // The plaintext mnemonic must NOT be persisted
    expect(files.get(KEYSTORE_PATH)!).not.toContain(VALID_MNEMONIC);
  });

  it("rejects an invalid mnemonic on mainnet without writing a keystore", async () => {
    await expect(
      getLightningManager().setupFromMainMnemonic(
        "not a valid mnemonic phrase at all",
        "password-1234",
        "test-wallet",
        "mainnet"
      )
    ).rejects.toThrow();

    expect(sparkInitialize).not.toHaveBeenCalled();
    expect(files.has(KEYSTORE_PATH)).toBe(false);
  });

  it("normalizes mnemonic whitespace and case before deriving", async () => {
    const messy = `  ${VALID_MNEMONIC.toUpperCase()}  `;
    const result = await getLightningManager().setupFromMainMnemonic(
      messy,
      "password-1234",
      "test-wallet",
      "mainnet"
    );

    expect(result.kind).toBe("setup");
    // Spark sees the normalized form, not the messy input
    expect(sparkInitialize).toHaveBeenCalledWith(VALID_MNEMONIC, "mainnet");
  });
});

describe("LightningManager unlock/lock/rotate with the main wallet", () => {
  const manager = () => getLightningManager();
  let mainAddress: string;

  beforeEach(async () => {
    files.clear();
    dirs.clear();
    sparkInitialize.mockClear();
    manager().lock();
    const setup = await manager().setupFromMainMnemonic(VALID_MNEMONIC, "password-1234", "w", "mainnet");
    expect(setup.kind).toBe("setup");
    manager().lock();
    const { generateWallet, getStxAddress } = await import("@stacks/wallet-sdk");
    const wallet = await generateWallet({ secretKey: VALID_MNEMONIC, password: "" });
    mainAddress = getStxAddress(wallet.accounts[0], "mainnet");
  });

  it("unlocks only a Lightning wallet derived from the given main wallet", async () => {
    await expect(
      manager().unlock("password-1234", { mainAddress: "SP000000000000000000002Q6VF78" })
    ).rejects.toThrow(/not derived from this wallet/);
    expect(manager().isUnlocked()).toBe(false);

    await manager().unlock("password-1234", { mainAddress });
    expect(manager().isUnlocked()).toBe(true);
  });

  it("closes the dropped provider on lock, and reports the last unlock failure", async () => {
    const close = vi.fn(async () => undefined);
    sparkInitialize.mockImplementationOnce(async () => ({
      getBalance: vi.fn(async () => ({ balanceSats: 1 })),
      close,
    }) as never);
    await manager().unlock("password-1234");
    manager().lock();
    expect(manager().isUnlocked()).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);

    await expect(manager().unlock("wrong-password")).rejects.toThrow();
    expect((await manager().getStatus()).lastUnlockError).toBeDefined();
  });

  it("does not record an expected alongside failure as the last unlock error", async () => {
    await manager().unlock("password-1234"); // a success clears any earlier error
    manager().lock();
    await expect(
      manager().unlock("password-1234", { mainAddress: "SP000000000000000000002Q6VF78" })
    ).rejects.toThrow(/not derived/);
    expect((await manager().getStatus()).lastUnlockError).toBeUndefined();
  });

  it("a main-wallet lock does not cancel a lightning_unlock in flight, and stillWanted=false does", async () => {
    let finishInit!: (p: unknown) => void;
    sparkInitialize.mockImplementationOnce(
      () => new Promise((resolve) => { finishInit = resolve; }) as never
    );
    const standalone = manager().unlock("password-1234");
    await vi.waitFor(() => expect(finishInit).toBeDefined());
    manager().lockAlongsideMain();
    finishInit({ getBalance: vi.fn(async () => ({ balanceSats: 1 })) });
    await standalone;
    expect(manager().isUnlocked()).toBe(true);
    manager().lock();

    await expect(
      manager().unlock("password-1234", { mainAddress, stillWanted: () => false })
    ).rejects.toThrow(/cancelled/);
    expect(manager().isUnlocked()).toBe(false);
  });

  it("does not open a session when lock() runs while Spark is still starting", async () => {
    let finishInit!: (p: unknown) => void;
    sparkInitialize.mockImplementationOnce(
      () => new Promise((resolve) => { finishInit = resolve; }) as never
    );

    const unlocking = manager().unlock("password-1234");
    await vi.waitFor(() => expect(finishInit).toBeDefined());
    manager().lock();
    finishInit({ getBalance: vi.fn(async () => ({ balanceSats: 10 })) });

    await expect(unlocking).rejects.toThrow(/cancelled/);
    expect(manager().isUnlocked()).toBe(false);
  });

  it("cancels an unlock still queued when lock() runs", async () => {
    let finishInit!: (p: unknown) => void;
    sparkInitialize.mockImplementationOnce(
      () => new Promise((resolve) => { finishInit = resolve; }) as never
    );
    const first = manager().unlock("password-1234");
    const second = manager().unlock("password-1234");
    await vi.waitFor(() => expect(finishInit).toBeDefined());
    manager().lock();
    finishInit({ getBalance: vi.fn(async () => ({ balanceSats: 1 })) });

    await expect(first).rejects.toThrow(/cancelled/);
    await expect(second).rejects.toThrow(/cancelled/);
    expect(manager().isUnlocked()).toBe(false);
  });

  it("fails wallet_unlock's Lightning unlock when Spark does not start in time, so later unlocks are not blocked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const close = vi.fn(async () => undefined);
      let finishInit!: (p: unknown) => void;
      let initStarted!: () => void;
      const started = new Promise<void>((resolve) => { initStarted = resolve; });
      sparkInitialize.mockImplementationOnce(() => {
        initStarted();
        return new Promise((resolve) => { finishInit = resolve; }) as never;
      });
      // Only wallet_unlock's alongside unlock (mainAddress) is time-boxed.
      const unlocking = manager().unlock("password-1234", { mainAddress });
      const settled = expect(unlocking).rejects.toThrow(/timed out starting the Spark wallet/);
      await started;
      await vi.advanceTimersByTimeAsync(30_000);
      await settled;

      // A late start is closed, not adopted.
      finishInit({ getBalance: vi.fn(), close });
      await vi.advanceTimersByTimeAsync(0);
      expect(close).toHaveBeenCalled();
      expect(manager().isUnlocked()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    await manager().unlock("password-1234");
    expect(manager().isUnlocked()).toBe(true);
  });

  it("main-wallet locks close only a session the main wallet opened", async () => {
    await manager().unlock("password-1234");
    manager().lockAlongsideMain();
    expect(manager().isUnlocked()).toBe(true);
    // An alongside unlock does not replace a lightning_unlock session.
    await expect(manager().unlock("password-1234", { mainAddress })).rejects.toThrow(/already open/);
    manager().lock();

    await manager().unlock("password-1234", { mainAddress });
    expect(manager().unlockedByMain()).toBe(mainAddress);
    manager().lockAlongsideMain();
    expect(manager().isUnlocked()).toBe(false);
  });

  it("a main-wallet lock leaves a session another main wallet opened open", async () => {
    await manager().unlock("password-1234", { mainAddress });
    expect(manager().unlockedByMain()).toBe(mainAddress);

    // Locking wallet B must not cut the Lightning session wallet A unlocked:
    // the scoped lock returns false and the session survives.
    expect(manager().lockAlongsideMain("SP000000000000000000003ABCDE")).toBe(false);
    expect(manager().isUnlocked()).toBe(true);
    expect(manager().unlockedByMain()).toBe(mainAddress);

    // Locking the wallet that unlocked it still closes it.
    expect(manager().lockAlongsideMain(mainAddress)).toBe(true);
    expect(manager().isUnlocked()).toBe(false);
  });

  it("wallet_unlock's unlock never replaces a lightning_unlock session that opened meanwhile", async () => {
    let finishInit!: (p: unknown) => void;
    let initStarted!: () => void;
    const started = new Promise<void>((resolve) => { initStarted = resolve; });
    const lateClose = vi.fn(async () => undefined);
    sparkInitialize.mockImplementationOnce(() => {
      initStarted();
      return new Promise((resolve) => { finishInit = resolve; }) as never;
    });
    const alongside = manager().unlock("password-1234", { mainAddress });
    await started;

    // A standalone session opens while Spark is still starting for wallet_unlock.
    const standalone = { walletId: "ln", name: "ln", network: "mainnet", provider: { getBalance: vi.fn() }, mainAddress: null };
    (manager() as unknown as { session: unknown }).session = standalone;
    finishInit({ getBalance: vi.fn(async () => ({ balanceSats: 1 })), close: lateClose });

    await expect(alongside).rejects.toThrow(/already open/);
    expect((manager() as unknown as { session: unknown }).session).toBe(standalone);
    expect(lateClose).toHaveBeenCalled();
    manager().lock();
  });

  it("a lock frees the queue behind a hung lightning_unlock", async () => {
    let initStarted!: () => void;
    const started = new Promise<void>((resolve) => { initStarted = resolve; });
    sparkInitialize.mockImplementationOnce(() => {
      initStarted();
      return new Promise(() => {}) as never;
    });
    const hung = manager().unlock("password-1234");
    hung.catch(() => undefined);
    await started;

    manager().lock();
    await manager().unlock("password-1234");
    expect(manager().isUnlocked()).toBe(true);
  });

  it("stays locked when the balance read fails", async () => {
    const close = vi.fn(async () => undefined);
    sparkInitialize.mockImplementationOnce(async () => ({
      getBalance: vi.fn(async () => {
        throw new Error("spark down");
      }),
      close,
    }) as never);

    await expect(manager().unlock("password-1234")).rejects.toThrow(/spark down/);
    expect(manager().isUnlocked()).toBe(false);
    expect(close).toHaveBeenCalled();
  });

  it("re-encrypts the keystore when it shares the old password", async () => {
    expect(await manager().rotatePassword("password-1234", "new-password-99", mainAddress)).toBe("rotated");

    await expect(manager().unlock("password-1234")).rejects.toThrow();
    await manager().unlock("new-password-99");
    expect(manager().isUnlocked()).toBe(true);
  });

  it("leaves a keystore with another password unchanged", async () => {
    const before = files.get(KEYSTORE_PATH);

    expect(await manager().rotatePassword("not-the-password", "new-password-99", mainAddress)).toBe("different-password");
    expect(files.get(KEYSTORE_PATH)).toBe(before);
  });

  it("leaves another wallet's Lightning keystore unchanged even when the password matches", async () => {
    const before = files.get(KEYSTORE_PATH);

    expect(
      await manager().rotatePassword("password-1234", "new-password-99", "SP000000000000000000002Q6VF78")
    ).toBe("other-wallet");
    expect(files.get(KEYSTORE_PATH)).toBe(before);
  });

  it("reports none without a keystore", async () => {
    files.clear();

    expect(await manager().rotatePassword("password-1234", "new-password-99", mainAddress)).toBe("none");
  });
});
