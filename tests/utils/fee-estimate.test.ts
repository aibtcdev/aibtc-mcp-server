import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  makeContractCall,
  makeSTXTokenTransfer,
  uintCV,
  principalCV,
  noneCV,
  fetchFeeEstimate,
} from "@stacks/transactions";
import { estimateFeeForTransaction } from "../../src/utils/fee.js";

vi.mock("@stacks/transactions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stacks/transactions")>();
  return { ...actual, fetchFeeEstimate: vi.fn() };
});

const KEY = "0000000000000000000000000000000000000000000000000000000000000001";
const ADDR = "SP3BB8XZ049ECNX2VRAFPD67SQRXGVZX0TM9MS2S0";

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
    vi.mocked(fetchFeeEstimate).mockReset();
  });

  it("sizes a light contract call to the node estimate, not the 50,000 ceiling", async () => {
    vi.mocked(fetchFeeEstimate).mockResolvedValue(223n);
    const fee = await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call");
    expect(fee).toBeGreaterThanOrEqual(223n);
    expect(fee).toBeLessThan(1000n);
  });

  it("adds 25% headroom above the floor", async () => {
    vi.mocked(fetchFeeEstimate).mockResolvedValue(4000n);
    expect(await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call")).toBe(5000n);
  });

  it("never goes below the transaction's own byte length", async () => {
    vi.mocked(fetchFeeEstimate).mockResolvedValue(1n);
    const tx = await sbtcTransfer();
    const fee = await estimateFeeForTransaction(tx, "mainnet", "contract_call");
    expect(fee).toBeGreaterThanOrEqual(BigInt(tx.serializeBytes().byteLength));
  });

  it("keeps an STX transfer near 180 uSTX", async () => {
    vi.mocked(fetchFeeEstimate).mockResolvedValue(180n);
    const tx = await makeSTXTokenTransfer({
      recipient: ADDR, amount: 1000n, senderKey: KEY, network: "mainnet", fee: 0n, nonce: 0n, memo: "",
    });
    expect(await estimateFeeForTransaction(tx, "mainnet", "token_transfer")).toBe(225n);
  });

  it("still caps a runaway estimate at the type ceiling", async () => {
    vi.mocked(fetchFeeEstimate).mockResolvedValue(9_000_000n);
    expect(await estimateFeeForTransaction(await sbtcTransfer(), "mainnet", "contract_call")).toBe(50000n);
  });

  it("falls back to floor x2 when the node cannot price it", async () => {
    vi.mocked(fetchFeeEstimate).mockRejectedValue(new Error("node down"));
    const tx = await sbtcTransfer();
    const fee = await estimateFeeForTransaction(tx, "mainnet", "contract_call");
    expect(fee).toBe(BigInt(Math.max(500, tx.serializeBytes().byteLength)) * 2n);
  });
});
