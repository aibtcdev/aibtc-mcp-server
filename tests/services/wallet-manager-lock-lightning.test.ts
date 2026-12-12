import { describe, expect, it, vi } from "vitest";

const mockLockAlongsideMain = vi.fn();
vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({ lockAlongsideMain: mockLockAlongsideMain }),
}));

const { getWalletManager } = await import("../../src/services/wallet-manager.js");

type Internals = { session: unknown };

describe("WalletManager.lock", () => {
  it("locks the Lightning wallet it unlocked alongside on every lock path (wallet_lock, idle timer, switch)", async () => {
    await getWalletManager().lock();

    expect(mockLockAlongsideMain).toHaveBeenCalledTimes(1);
  });

  it("scopes the Lightning lock to the wallet being locked", async () => {
    const manager = getWalletManager();
    (manager as unknown as Internals).session = {
      account: { address: "SP000000000000000000002Q6VF78" },
    };

    await manager.lock();

    expect(mockLockAlongsideMain).toHaveBeenCalledWith("SP000000000000000000002Q6VF78");
  });

  it("still clears the main session when the Lightning step fails, and surfaces the error", async () => {
    const manager = getWalletManager();
    const btcPrivateKey = new Uint8Array([1, 2, 3]);
    (manager as unknown as Internals).session = {
      account: { address: "SP000000000000000000002Q6VF78", btcPrivateKey },
    };
    mockLockAlongsideMain.mockImplementationOnce(() => {
      throw new Error("spark sdk failed to load");
    });

    await expect(manager.lock()).rejects.toThrow(/spark sdk failed to load/);
    // (lock() clears the session synchronously, before any await.)
    expect((manager as unknown as Internals).session).toBeNull();
    expect([...btcPrivateKey]).toEqual([0, 0, 0]);
  });
});
