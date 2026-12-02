import { describe, it, expect, vi } from "vitest";

// ---------------------------------------------------------------------------
// Regression: `balanceBtc` / `totalSupplyBtc` used to be computed with an
// integer division of satoshis by 100_000_000, which truncated every balance
// below 1 sBTC to "0" and dropped all fractional parts. These tests pin the
// exact decimal rendering.
// ---------------------------------------------------------------------------

const mockGetTokenBalance = vi.fn();
const mockGetTokenMetadata = vi.fn();

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: vi.fn(() => ({
    getTokenBalance: (...args: unknown[]) => mockGetTokenBalance(...args),
    getTokenMetadata: (...args: unknown[]) => mockGetTokenMetadata(...args),
    getContractInterface: vi.fn().mockResolvedValue({
      fungible_tokens: [{ name: "sbtc-token" }],
    }),
  })),
}));

const { SbtcService } = await import("../../src/services/sbtc.service.js");

describe("sBTC balance display keeps the fractional part", () => {
  it("reports a sub-1-sBTC balance instead of truncating it to 0", async () => {
    // 0.5 sBTC == 50_000_000 sats
    mockGetTokenBalance.mockResolvedValue("50000000");
    const info = await new SbtcService("mainnet").getBalance(
      "SP000000000000000000002Q6VF78"
    );

    expect(info.balanceSats).toBe("50000000");
    expect(info.balanceBtc).toBe("0.5");
  });

  it("keeps all 8 decimals of an odd balance", async () => {
    // 1.23456789 sBTC
    mockGetTokenBalance.mockResolvedValue("123456789");
    const info = await new SbtcService("mainnet").getBalance(
      "SP000000000000000000002Q6VF78"
    );

    expect(info.balanceBtc).toBe("1.23456789");
  });

  it("keeps the full precision of total peg supply", async () => {
    // 2481.83430062 sBTC
    mockGetTokenMetadata.mockResolvedValue({ total_supply: "248183430062" });
    const info = await new SbtcService("mainnet").getPegInfo();

    expect(info.totalSupplySats).toBe("248183430062");
    expect(info.totalSupplyBtc).toBe("2481.83430062");
  });

  it("still reports exact whole amounts without a trailing decimal", async () => {
    mockGetTokenBalance.mockResolvedValue("100000000");
    const info = await new SbtcService("mainnet").getBalance(
      "SP000000000000000000002Q6VF78"
    );

    expect(info.balanceBtc).toBe("1");
  });
});
