import { describe, it, expect, vi } from "vitest";
import { fetchFeeEstimateTransaction } from "@stacks/transactions";

const { reserve } = vi.hoisted(() => ({
  reserve: vi.fn(async () => {
    throw new Error("stop after booking");
  }),
}));

vi.mock("@stacks/transactions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stacks/transactions")>();
  return { ...actual, fetchFeeEstimateTransaction: vi.fn() };
});

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return { ...actual, getSpendLimiter: () => ({ reserve, release: vi.fn() }) };
});

const { SbtcService } = await import("../../src/services/sbtc.service.js");

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  privateKey: "00".repeat(31) + "0101",
  network: "mainnet" as const,
};

describe("sBTC withdrawal fee type", () => {
  it("prices a high preset with the contract_call clamp, not the 3,000 sbtc_transfer ceiling", async () => {
    vi.mocked(fetchFeeEstimateTransaction).mockResolvedValue([
      { fee_rate: 1, fee: 1_000 },
      { fee_rate: 2, fee: 4_000 },
      { fee_rate: 3, fee: 12_000 },
    ] as never);

    await expect(
      new SbtcService("mainnet").initiateWithdrawal(
        ACCOUNT,
        10_000n,
        1_000n,
        { version: 4, hashbytesHex: "00".repeat(20) },
        "high"
      )
    ).rejects.toThrow("stop after booking");

    const booked = reserve.mock.calls.at(-1)![0] as Array<{ unit: string; amount: bigint }>;
    // 12,000 + 25% headroom
    expect(booked).toContainEqual({ unit: "ustx", amount: 15_000n });
  });
});
