import { beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidPasswordError } from "../../src/utils/errors.js";

const mockMainUnlock = vi.fn();
const mockMainLock = vi.fn();
let mainUnlocked = true;
vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getActiveWalletId: async () => "wallet-1",
    getActiveAccount: () => ({ address: "SP000000000000000000002Q6VF78" }),
    unlock: mockMainUnlock,
    lock: mockMainLock,
    isUnlocked: () => mainUnlocked,
  }),
}));

const mockLnUnlock = vi.fn();
const mockLnLock = vi.fn();
const mockLnLockAlongside = vi.fn();
let lnUnlocked = false;
let lnExists = true;
let lnOwner: string | null = null;
class LightningWalletMismatchError extends Error {}
class LightningAlreadyOpenError extends Error {}
vi.mock("../../src/services/lightning-manager.js", () => ({
  LightningWalletMismatchError,
  LightningAlreadyOpenError,
  getLightningManager: () => ({
    unlock: mockLnUnlock,
    lock: mockLnLock,
    isUnlocked: () => lnUnlocked,
    hasWallet: async () => lnExists,
    unlockedByMain: () => lnOwner,
    lockAlongsideMain: mockLnLockAlongside,
  }),
}));

let network = "mainnet";
vi.mock("../../src/config/networks.js", () => ({
  get NETWORK() {
    return network;
  },
  API_URL: "https://api.test",
}));

const { registerWalletManagementTools } = await import(
  "../../src/tools/wallet-management.tools.js"
);

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function tools() {
  const registered = new Map<string, Handler>();
  registerWalletManagementTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      registered.set(name, handler);
    },
  } as never);
  return registered;
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await tools().get(name)!(args);
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  btcAddress: "bc1qtest",
  taprootAddress: "bc1ptest",
  network: "mainnet",
};

describe("wallet_unlock unlocks the Lightning wallet too", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    network = "mainnet";
    lnUnlocked = false;
    lnExists = true;
    lnOwner = null;
    mockMainUnlock.mockResolvedValue(ACCOUNT);
  });

  it("unlocks Lightning with the same password and reports the balance", async () => {
    mockLnUnlock.mockResolvedValue({ walletId: "ln-1", balanceSats: 5000, lightningAddress: "agent@spark" });

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnUnlock).toHaveBeenCalledWith("pw", expect.objectContaining({ mainAddress: ACCOUNT.address }));
    expect(body["Lightning (L402)"]).toEqual({
      status: "unlocked",
      balanceSats: 5000,
      lightningAddress: "agent@spark",
    });
  });

  it("points at funding when the Lightning balance is 0", async () => {
    mockLnUnlock.mockResolvedValue({ walletId: "ln-1", balanceSats: 0 });

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body["Lightning (L402)"].status).toBe("unlocked");
    expect(body["Lightning (L402)"].note).toMatch(/lightning_fund_from_btc/);
  });

  it("keeps the main unlock and says so when Lightning has a different password", async () => {
    mockLnUnlock.mockRejectedValue(new InvalidPasswordError());

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body.success).toBe(true);
    expect(body["Lightning (L402)"]).toEqual({
      status: "locked",
      reason: expect.stringMatching(/different password.*lightning_unlock/),
    });
  });

  it("leaves another wallet's Lightning keystore locked", async () => {
    mockLnUnlock.mockRejectedValue(new LightningWalletMismatchError());

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body["Lightning (L402)"]).toEqual({
      status: "locked",
      reason: expect.stringMatching(/not derived from this wallet/),
    });
  });

  it("reports an already-open lightning_unlock session as unlocked, not as another wallet's", async () => {
    mockLnUnlock.mockRejectedValue(new LightningAlreadyOpenError());

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body["Lightning (L402)"].status).toBe("unlocked");
    expect(body["Lightning (L402)"].note).toMatch(/already open/);
  });

  it("reports a Spark failure instead of hiding it", async () => {
    mockLnUnlock.mockRejectedValue(new Error("spark unreachable"));

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body["Lightning (L402)"].status).toBe("locked");
    expect(body["Lightning (L402)"].reason).toMatch(/spark unreachable/);
  });

  it("does not repeat the retry hint when the error already carries it", async () => {
    mockLnUnlock.mockRejectedValue(new Error("Lightning unlock timed out starting the Spark wallet. Retry with lightning_unlock."));

    const body = await call("wallet_unlock", { password: "pw" });

    expect(body["Lightning (L402)"].reason).toBe(
      "Lightning unlock failed: Lightning unlock timed out starting the Spark wallet. Retry with lightning_unlock."
    );
  });

  it("says there is no Lightning wallet when none exists", async () => {
    lnExists = false;

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnUnlock).not.toHaveBeenCalled();
    expect(body["Lightning (L402)"].status).toBe("none");
  });

  it("re-unlocks for this wallet when Lightning was unlocked alongside another wallet", async () => {
    lnUnlocked = true;
    lnOwner = "SP3OTHERWALLET";
    mockLnUnlock.mockResolvedValue({ walletId: "ln-1", balanceSats: 5 });

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnLockAlongside).toHaveBeenCalled();
    expect(mockLnLock).not.toHaveBeenCalled();
    expect(mockLnUnlock).toHaveBeenCalledWith("pw", expect.objectContaining({ mainAddress: ACCOUNT.address }));
    expect(body["Lightning (L402)"].status).toBe("unlocked");
  });

  it("does not claim a separately unlocked Lightning wallet as this wallet's", async () => {
    lnUnlocked = true;
    lnOwner = null;

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnUnlock).not.toHaveBeenCalled();
    expect(body["Lightning (L402)"].status).toBe("unlocked");
    expect(body["Lightning (L402)"].note).toMatch(/not tied to this wallet/);
  });

  it("does not try again when Lightning is already unlocked for this wallet", async () => {
    lnUnlocked = true;
    lnOwner = ACCOUNT.address;

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnUnlock).not.toHaveBeenCalled();
    expect(body["Lightning (L402)"]).toEqual({ status: "unlocked" });
  });

  it("leaves Lightning alone on testnet (Spark is mainnet-only)", async () => {
    network = "testnet";

    const body = await call("wallet_unlock", { password: "pw" });

    expect(mockLnUnlock).not.toHaveBeenCalled();
    expect(body["Lightning (L402)"]).toBeUndefined();
  });
});

describe("wallet_lock locks the Lightning wallet too", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mainUnlocked = true;
    // WalletManager.lock() (mocked) calls lockAlongsideMain in the real code.
    mockMainLock.mockImplementation(async () => {
      if (lnOwner !== null) lnUnlocked = false;
    });
  });

  it("says L402 auto-pay is off when it locked a Lightning wallet wallet_unlock opened", async () => {
    lnUnlocked = true;
    lnOwner = ACCOUNT.address;

    const body = await call("wallet_lock");

    expect(mockMainLock).toHaveBeenCalled();
    expect(body.lightning).toMatch(/L402 auto-payments are off/);
  });

  it("says a lightning_unlock session is still open instead of claiming it locked", async () => {
    lnUnlocked = true;
    lnOwner = null;

    const body = await call("wallet_lock");

    expect(body.lightning).toMatch(/still open.*lightning_lock/);
  });

  it("omits the Lightning note when it was already locked", async () => {
    lnUnlocked = false;
    lnOwner = null;

    const body = await call("wallet_lock");

    expect(mockMainLock).toHaveBeenCalled();
    expect(body.lightning).toBeUndefined();
  });
});
