import { describe, expect, it, vi } from "vitest";

const cleanupConnections = vi.fn(async () => undefined);
let finishPayment!: (value: unknown) => void;
const payLightningInvoice = vi.fn(
  () => new Promise((resolve) => { finishPayment = resolve; })
);
let finishQuote!: (value: unknown) => void;
const getClaimStaticDepositQuote = vi.fn(
  () => new Promise((resolve) => { finishQuote = resolve; })
);
const claimStaticDeposit = vi.fn(async () => ({ transferId: "t1" }));
vi.mock("@buildonspark/spark-sdk", () => ({
  SparkWallet: {
    initialize: async () => ({
      wallet: { payLightningInvoice, cleanupConnections, getClaimStaticDepositQuote, claimStaticDeposit },
    }),
  },
}));

const { SparkLightningProvider } = await import("../../src/services/lightning/spark-provider.js");

describe("SparkLightningProvider.close", () => {
  it("waits for a payment in flight before closing, then refuses new payments", async () => {
    const provider = await SparkLightningProvider.initialize("mnemonic", "mainnet");
    const paying = provider.payInvoice("lnbc1");
    await vi.waitFor(() => expect(payLightningInvoice).toHaveBeenCalled());

    const closing = provider.close();
    await Promise.resolve();
    expect(cleanupConnections).not.toHaveBeenCalled();

    finishPayment({ paymentPreimage: "ab".repeat(32) });
    await expect(paying).resolves.toMatchObject({ preimage: "ab".repeat(32) });
    await closing;
    expect(cleanupConnections).toHaveBeenCalledTimes(1);

    await expect(provider.payInvoice("lnbc2")).rejects.toThrow(/locked/);
  });

  it("waits for a deposit claim in flight too", async () => {
    cleanupConnections.mockClear();
    const provider = await SparkLightningProvider.initialize("mnemonic", "mainnet");
    const claiming = provider.claimDeposit("txid", 0).catch((e: unknown) => e);
    await vi.waitFor(() => expect(getClaimStaticDepositQuote).toHaveBeenCalled());

    const closing = provider.close();
    await Promise.resolve();
    expect(cleanupConnections).not.toHaveBeenCalled();

    finishQuote({ creditAmountSats: 1000, signature: "sig" });
    await claiming;
    await closing;
    expect(cleanupConnections).toHaveBeenCalledTimes(1);
  });
});
