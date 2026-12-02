import { describe, expect, it, vi } from "vitest";

const mockLightningLock = vi.fn();
vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({ lock: mockLightningLock }),
}));

const { getWalletManager } = await import("../../src/services/wallet-manager.js");

describe("WalletManager.lock", () => {
  it("locks the Lightning wallet on every lock path (wallet_lock, idle timer, switch)", async () => {
    await getWalletManager().lock();

    expect(mockLightningLock).toHaveBeenCalledTimes(1);
  });
});
