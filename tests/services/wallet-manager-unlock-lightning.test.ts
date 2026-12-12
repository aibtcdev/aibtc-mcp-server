/**
 * Unlocking another main wallet replaces the session without lock(), and every
 * later lock path is scoped to the new wallet. These tests check that the
 * previous wallet's Lightning session is closed at the swap, and that a
 * Lightning session another wallet owns is left alone.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  WalletMetadata,
  WalletIndex,
  AppConfig,
  KeystoreFile,
} from "../../src/utils/storage.js";

let walletIndex: WalletIndex = { version: 1, wallets: [] };
let appConfig: AppConfig = { version: 1, activeWalletId: null, autoLockTimeout: 0 };
const keystores = new Map<string, KeystoreFile>();
const writeAppConfigFailure: { error: Error | null } = { error: null };

vi.mock("../../src/utils/storage.js", () => ({
  initializeStorage: vi.fn(async () => {}),
  readWalletIndex: vi.fn(async () => ({ ...walletIndex, wallets: [...walletIndex.wallets] })),
  writeWalletIndex: vi.fn(async (index: WalletIndex) => {
    walletIndex = { ...index, wallets: [...index.wallets] };
  }),
  readAppConfig: vi.fn(async () => ({ ...appConfig })),
  writeAppConfig: vi.fn(async (config: AppConfig) => {
    if (writeAppConfigFailure.error) throw writeAppConfigFailure.error;
    appConfig = { ...config };
  }),
  readKeystore: vi.fn(async (walletId: string) => {
    const keystore = keystores.get(walletId);
    if (!keystore) throw new Error(`Keystore not found for wallet: ${walletId}`);
    return { ...keystore };
  }),
  writeKeystore: vi.fn(async (walletId: string, keystore: KeystoreFile) => {
    keystores.set(walletId, { ...keystore });
  }),
  addWalletToIndex: vi.fn(async (wallet: WalletMetadata) => {
    walletIndex.wallets.push({ ...wallet });
  }),
  removeWalletFromIndex: vi.fn(async () => {}),
  deleteWalletStorage: vi.fn(async () => {}),
  updateWalletMetadata: vi.fn(async (walletId: string, updates: Partial<WalletMetadata>) => {
    const i = walletIndex.wallets.findIndex((w) => w.id === walletId);
    walletIndex.wallets[i] = { ...walletIndex.wallets[i], ...updates };
  }),
  getStorageDir: vi.fn(() => "/tmp/.aibtc-test"),
  storageExists: vi.fn(async () => true),
  getKeystorePath: vi.fn((walletId: string) => `/tmp/.aibtc-test/wallets/${walletId}/keystore.json`),
  backupKeystore: vi.fn(async () => {}),
  restoreKeystoreBackup: vi.fn(async () => {}),
  deleteKeystoreBackup: vi.fn(async () => {}),
}));

vi.mock("../../src/transactions/builder.js", () => ({
  resetPendingNonce: vi.fn(async () => {}),
}));

vi.mock("../../src/services/lightning/spark-provider.js", () => ({
  SparkLightningProvider: { initialize: vi.fn() },
}));

const { getWalletManager } = await import("../../src/services/wallet-manager.js");
const { getLightningManager } = await import("../../src/services/lightning-manager.js");

type LightningInternals = { session: unknown };

/** Put the real LightningManager in an open session owned by `mainAddress`. */
function openLightning(mainAddress: string) {
  const close = vi.fn(async () => {});
  (getLightningManager() as unknown as LightningInternals).session = {
    walletId: "ln-wallet",
    name: "ln",
    network: "mainnet",
    provider: { close },
    mainAddress,
  };
  return close;
}

describe("WalletManager.unlock with a Lightning session alongside", () => {
  let a: { walletId: string; address: string };
  let b: { walletId: string; address: string };

  beforeEach(async () => {
    walletIndex = { version: 1, wallets: [] };
    appConfig = { version: 1, activeWalletId: null, autoLockTimeout: 0 };
    keystores.clear();
    writeAppConfigFailure.error = null;
    (getLightningManager() as unknown as LightningInternals).session = null;
    await getWalletManager().lock();

    a = await getWalletManager().createWallet("a", "password-a");
    b = await getWalletManager().createWallet("b", "password-b");
  });

  it("closes the previous wallet's Lightning session even when the new unlock fails afterwards", async () => {
    const manager = getWalletManager();
    const accountA = await manager.unlock(a.walletId, "password-a", { resetSpendSession: false });
    const close = openLightning(accountA.address);

    writeAppConfigFailure.error = new Error("disk full");
    await expect(
      manager.unlock(b.walletId, "password-b", { resetSpendSession: false })
    ).rejects.toThrow(/disk full/);

    // wallet_unlock never reaches unlockLightningAlongside, and later locks are
    // scoped to B, so A's Lightning had to be closed at the swap.
    expect(getLightningManager().isUnlocked()).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(accountA.btcPrivateKey?.every((byte) => byte === 0)).toBe(true);
  });

  it("keeps a Lightning session tagged to the wallet being unlocked, and closes it when that wallet is replaced", async () => {
    const manager = getWalletManager();
    await manager.unlock(a.walletId, "password-a", { resetSpendSession: false });
    // wallet_create of B while A is unlocked tags the new Lightning session to B.
    const close = openLightning(b.address);

    await manager.unlock(b.walletId, "password-b", { resetSpendSession: false });
    expect(getLightningManager().unlockedByMain()).toBe(b.address);

    await manager.unlock(a.walletId, "password-a", { resetSpendSession: false });
    expect(getLightningManager().unlockedByMain()).toBe(null);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("wallet_lock of A leaves the Lightning session tagged to B open", async () => {
    const manager = getWalletManager();
    await manager.unlock(a.walletId, "password-a", { resetSpendSession: false });
    const close = openLightning(b.address);

    await manager.lock();

    expect(getLightningManager().isUnlocked()).toBe(true);
    expect(getLightningManager().unlockedByMain()).toBe(b.address);
    expect(close).not.toHaveBeenCalled();
  });
});
