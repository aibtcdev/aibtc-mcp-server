import { cvToHex, responseOkCV, uintCV } from "@stacks/transactions";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MAINNET_CONTRACTS } from "../../src/config/contracts.js";

const mockGetTokenBalance = vi.fn();
const mockGetTokenMetadata = vi.fn();
const mockCallReadOnly = vi.fn();
const mockCallContract = vi.fn();
let actualCallContract: (...args: unknown[]) => Promise<unknown>;

const { reserve } = vi.hoisted(() => ({
  reserve: vi.fn(async () => {
    throw new Error("stop after booking");
  }),
}));

vi.mock("../../src/services/hiro-api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hiro-api.js")>();
  return {
    ...actual,
    getHiroApi: vi.fn((network: "mainnet" | "testnet" = "mainnet") => {
      const api = actual.getHiroApi(network);
      return {
        ...api,
        getTokenBalance: (...args: unknown[]) => mockGetTokenBalance(...args),
        getTokenMetadata: (...args: unknown[]) => mockGetTokenMetadata(...args),
        callReadOnlyFunction: (...args: unknown[]) => mockCallReadOnly(...args),
        getContractInterface: vi.fn().mockResolvedValue({
          fungible_tokens: [{ name: "sbtc-token" }],
        }),
      };
    }),
  };
});

vi.mock("../../src/transactions/builder.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/transactions/builder.js")>();
  actualCallContract = actual.callContract as (...args: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    callContract: (...args: unknown[]) => mockCallContract(...args),
  };
});

vi.mock("@stacks/transactions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stacks/transactions")>();
  return { ...actual, fetchFeeEstimateTransaction: vi.fn() };
});

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return { ...actual, getSpendLimiter: () => ({ reserve, release: vi.fn() }) };
});

const { fetchFeeEstimateTransaction } = await import("@stacks/transactions");
const { SbtcService } = await import("../../src/services/sbtc.service.js");
const { TokensService } = await import("../../src/services/tokens.service.js");

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  privateKey: "00".repeat(31) + "0101",
  network: "mainnet" as const,
};
const RECIPIENT = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";

// Regression: `balanceBtc` / `totalSupplyBtc` used to truncate sub-1 sBTC values
// via integer division. These tests pin exact decimal rendering.
describe("sBTC balance display keeps the fractional part", () => {
  it("reports a sub-1-sBTC balance instead of truncating it to 0", async () => {
    // 0.5 sBTC == 50_000_000 sats
    mockGetTokenBalance.mockResolvedValue("50000000");
    const info = await new SbtcService("mainnet").getBalance(ACCOUNT.address);

    expect(info.balanceSats).toBe("50000000");
    expect(info.balanceBtc).toBe("0.5");
  });

  it("keeps all 8 decimals of an odd balance", async () => {
    // 1.23456789 sBTC
    mockGetTokenBalance.mockResolvedValue("123456789");
    const info = await new SbtcService("mainnet").getBalance(ACCOUNT.address);

    expect(info.balanceBtc).toBe("1.23456789");
  });

  it("keeps the full precision of total peg supply", async () => {
    // 2481.83430062 sBTC, as get-total-supply returns it: (ok u248183430062)
    mockCallReadOnly.mockResolvedValue({ okay: true, result: cvToHex(responseOkCV(uintCV(248183430062n))) });
    const info = await new SbtcService("mainnet").getPegInfo();

    expect(mockCallReadOnly.mock.calls[0][1]).toBe("get-total-supply");
    expect(info.totalSupplySats).toBe("248183430062");
    expect(info.totalSupplyBtc).toBe("2481.83430062");
  });

  it("still reports exact whole amounts without a trailing decimal", async () => {
    mockGetTokenBalance.mockResolvedValue("100000000");
    const info = await new SbtcService("mainnet").getBalance(ACCOUNT.address);

    expect(info.balanceBtc).toBe("1");
  });
});

describe("sBTC transfer fee type", () => {
  beforeEach(() => {
    mockCallContract.mockReset().mockResolvedValue({ txid: "0xabc", rawTx: "00" });
  });

  it("sbtc transfer leaves an omitted fee to the builder, with the sbtc_transfer clamp", async () => {
    await new SbtcService("mainnet").transfer(ACCOUNT, RECIPIENT, 100n);
    expect(mockCallContract.mock.calls[0][1].fee).toBeUndefined();
    expect(mockCallContract.mock.calls[0][1].feeType).toBe("sbtc_transfer");
  });

  it("sbtc transfer passes a preset through with the sbtc_transfer clamp", async () => {
    await new SbtcService("mainnet").transfer(ACCOUNT, RECIPIENT, 100n, undefined, "high");
    expect(mockCallContract.mock.calls[0][1].fee).toBe("high");
    expect(mockCallContract.mock.calls[0][1].feeType).toBe("sbtc_transfer");
  });

  it("sbtc transfer keeps an explicit fee", async () => {
    await new SbtcService("mainnet").transfer(ACCOUNT, RECIPIENT, 100n, undefined, 20000n);
    expect(mockCallContract.mock.calls[0][1].fee).toBe(20000n);
  });

  it("transfer_token on the sBTC contract uses the sbtc_transfer clamp", async () => {
    await new TokensService("mainnet").transfer(
      ACCOUNT,
      MAINNET_CONTRACTS.SBTC_TOKEN,
      RECIPIENT,
      100n
    );
    expect(mockCallContract.mock.calls[0][1].fee).toBeUndefined();
    expect(mockCallContract.mock.calls[0][1].feeType).toBe("sbtc_transfer");
  });

  it("transfer_token on another token leaves the fee to callContract", async () => {
    await new TokensService("mainnet").transfer(
      ACCOUNT,
      "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.token-alex",
      RECIPIENT,
      100n
    );
    expect(mockCallContract.mock.calls[0][1].fee).toBeUndefined();
    expect(mockCallContract.mock.calls[0][1].feeType).toBeUndefined();
  });
});

describe("sBTC withdrawal fee type", () => {
  beforeEach(() => {
    mockCallContract.mockReset().mockImplementation((...args: unknown[]) =>
      actualCallContract(...args)
    );
  });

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
