import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  makeContractCall,
  makeSTXTokenTransfer,
  uintCV,
  principalCV,
  noneCV,
  fetchFeeEstimateTransaction,
  fetchFeeEstimateTransfer,
} from "@stacks/transactions";
import { estimateFeeForTransaction, resolveFeeSetting } from "../../src/utils/fee.js";

vi.mock("@stacks/transactions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stacks/transactions")>();
  return { ...actual, fetchFeeEstimateTransaction: vi.fn(), fetchFeeEstimateTransfer: vi.fn() };
});

const KEY = "0000000000000000000000000000000000000000000000000000000000000001";
const ADDR = "SP3BB8XZ049ECNX2VRAFPD67SQRXGVZX0TM9MS2S0";

/** The node answers with low/medium/high estimations, in that order. */
function nodeEstimates(low: number, medium: number, high: number) {
  vi.mocked(fetchFeeEstimateTransaction).mockResolvedValue([
    { fee_rate: 1, fee: low },
    { fee_rate: 2, fee: medium },
    { fee_rate: 3, fee: high },
  ] as never);
}

async function sbtcTransfer() {
  return makeContractCall({
    contractAddress: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4",
    contractName: "sbtc-token",
    functionName: "transfer",
    functionArgs: [uintCV(1000), principalCV(ADDR), principalCV(ADDR), noneCV()],
    senderKey: KEY,
    network: "mainnet",
    fee: 0n,
    nonce: 0n,
  });
}

describe("estimateFeeForTransaction", () => {
  beforeEach(() => {
    vi.mocked(fetchFeeEstimateTransaction).mockReset();
    vi.mocked(fetchFeeEstimateTransfer).mockReset();
  });

  it("sizes a light contract call to the node estimate, not the 50,000 ceiling", async () => {
    nodeEstimates(223,223,223);
    const fee = await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call");
    expect(fee).toBeGreaterThanOrEqual(223n);
    expect(fee).toBeLessThan(1000n);
  });

  it("adds 25% headroom above the floor", async () => {
    nodeEstimates(4000,4000,4000);
    expect(await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call")).toBe(5000n);
  });

  it("never goes below the transaction's own byte length", async () => {
    nodeEstimates(1,1,1);
    const tx = await sbtcTransfer();
    const fee = await estimateFeeForTransaction(tx, "mainnet", "contract_call");
    expect(fee).toBeGreaterThanOrEqual(BigInt(tx.serializeBytes().byteLength));
  });

  it("keeps an STX transfer near 180 uSTX", async () => {
    nodeEstimates(180,180,180);
    const tx = await makeSTXTokenTransfer({
      recipient: ADDR, amount: 1000n, senderKey: KEY, network: "mainnet", fee: 0n, nonce: 0n, memo: "",
    });
    expect(await estimateFeeForTransaction(tx, "mainnet", "token_transfer")).toBe(225n);
  });

  it("still caps a runaway estimate at the type ceiling", async () => {
    nodeEstimates(9_000_000, 9_000_000, 9_000_000);
    expect(await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call")).toBe(50000n);
  });

  it("falls back to floor x2 when the node cannot price it", async () => {
    vi.mocked(fetchFeeEstimateTransaction).mockRejectedValue(new Error("node down"));
    const tx = await sbtcTransfer();
    const fee = await estimateFeeForTransaction(tx, "mainnet", "contract_call");
    expect(fee).toBe(BigInt(Math.max(500, tx.serializeBytes().byteLength)) * 2n);
  });

  it("scales the fallback by preset, floor x1/x2/x3, when the node cannot price it", async () => {
    vi.mocked(fetchFeeEstimateTransaction).mockRejectedValue(new Error("node down"));
    const tx = await sbtcTransfer();
    const floor = BigInt(Math.max(500, tx.serializeBytes().byteLength));
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "low")).toBe(floor);
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "medium")).toBe(floor * 2n);
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "high")).toBe(floor * 3n);
  });

  it("prices each preset from the node's low/medium/high estimates", async () => {
    nodeEstimates(1000, 2000, 8000);
    const tx = await sbtcTransfer();
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "low")).toBe(1250n);
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "medium")).toBe(2500n);
    expect(await estimateFeeForTransaction(tx, "mainnet", "contract_call", "high")).toBe(10000n);
  });

  it("falls back to the flat transfer rate when the node has no cost estimate", async () => {
    const noEstimate = new Error("no estimate");
    noEstimate.name = "NoEstimateAvailableError";
    vi.mocked(fetchFeeEstimateTransaction).mockRejectedValue(noEstimate);
    vi.mocked(fetchFeeEstimateTransfer).mockResolvedValue(4000n);
    expect(await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call")).toBe(5000n);
  });
});

describe("resolveFeeSetting", () => {
  it("passes presets through for the builder to price against the transaction", async () => {
    expect(await resolveFeeSetting("HIGH", "mainnet", "contract_call")).toBe("high");
    expect(await resolveFeeSetting("low", "mainnet", "token_transfer")).toBe("low");
  });

  it("keeps an exact amount, clamped to the type range", async () => {
    expect(await resolveFeeSetting("388", "mainnet", "contract_call")).toBe(500n);
    expect(await resolveFeeSetting("2000", "mainnet", "contract_call")).toBe(2000n);
    expect(await resolveFeeSetting("999999", "mainnet", "contract_call")).toBe(50000n);
  });

  it("leaves an omitted fee undefined", async () => {
    expect(await resolveFeeSetting(undefined, "mainnet", "contract_call")).toBeUndefined();
  });
});
