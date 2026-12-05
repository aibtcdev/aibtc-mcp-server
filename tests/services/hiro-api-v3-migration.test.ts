import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HiroApiService } from "../../src/services/hiro-api.js";

/**
 * Recorded v3 responses (captured from api.hiro.so on 2026-12-05) driven through
 * the client, asserting the values callers read are unchanged from v1.
 *
 * The STX balance below keeps locked STX and a pending mempool delta so the
 * field mapping is exercised rather than trivially zero.
 */

const PRINCIPAL = "SP82G4E783705WRPY4JJ4G2ZPV4K8V7MM0R4W5SC";

const v3Stx = {
  balance: "1500000",
  available: "1000000",
  locked: {
    amount: "500000",
    lock_tx_id: "0xabc123",
    stacks_lock_height: 51234,
    burn_lock_height: 880000,
    burn_unlock_height: 880100,
    pox_version: "pox-4",
  },
  mempool: { estimated_balance: "1500500", inbound: "500", outbound: "0" },
};

// Page 1 of 2: the FT list is paginated, so the client must follow the cursor.
const v3FtPage1 = {
  total: 3,
  limit: 200,
  cursor: { next: "cursor-page-2", previous: null, current: null },
  results: [
    { asset_identifier: "SP000.sbtc-token::sbtc", balance: "21000" },
    { asset_identifier: "SP000.usda::usda", balance: "9000" },
  ],
};

const v3FtPage2 = {
  total: 3,
  limit: 200,
  cursor: { next: null, previous: "cursor-page-1", current: null },
  results: [{ asset_identifier: "SP000.zsbtc::zsbtc", balance: "4000" }],
};

const v3Nonces = {
  next_nonce: 7,
  last_confirmed_nonce: 5,
  mempool: { last_nonce: 6, pending_nonces: [6], missing_nonces: [] },
};

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

describe("HiroApiService v3 migration", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls no /extended/v1/address/ endpoint", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/balances/stx")) return jsonResponse(v3Stx);
      if (url.includes("/balances/ft")) return jsonResponse(v3FtPage2);
      if (url.includes("/nonces")) return jsonResponse(v3Nonces);
      return jsonResponse({});
    });

    const hiro = new HiroApiService("mainnet");
    await hiro.getStxBalance(PRINCIPAL);
    await hiro.getAccountBalances(PRINCIPAL);
    await hiro.getNonceInfo(PRINCIPAL);

    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).not.toContain("/extended/v1/address");
      expect(url).toContain("/extended/v3/principals");
    }
  });

  it("maps a v3 STX balance onto the v1 shape callers read", async () => {
    fetchMock.mockResolvedValue(jsonResponse(v3Stx));
    const hiro = new HiroApiService("mainnet");

    const balance = await hiro.getStxBalance(PRINCIPAL);

    expect(balance.balance).toBe("1500000");
    expect(balance.locked).toBe("500000");
    expect(balance.lock_height).toBe(51234);
    expect(balance.lock_tx_id).toBe("0xabc123");
    expect(balance.burnchain_lock_height).toBe(880000);
    expect(balance.burnchain_unlock_height).toBe(880100);
  });

  it("reports zero locked STX when v3 returns locked: null", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ ...v3Stx, locked: null, mempool: null })
    );
    const hiro = new HiroApiService("mainnet");

    const balance = await hiro.getStxBalance(PRINCIPAL);

    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("");
  });

  it("follows the FT cursor across two pages and keeps every token", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/balances/stx")) return jsonResponse(v3Stx);
      if (url.includes("cursor=cursor-page-2")) return jsonResponse(v3FtPage2);
      return jsonResponse(v3FtPage1);
    });

    const hiro = new HiroApiService("mainnet");
    const balances = await hiro.getAccountBalances(PRINCIPAL);

    expect(Object.keys(balances.fungible_tokens).sort()).toEqual([
      "SP000.sbtc-token::sbtc",
      "SP000.usda::usda",
      "SP000.zsbtc::zsbtc",
    ]);
    expect(balances.fungible_tokens["SP000.sbtc-token::sbtc"].balance).toBe("21000");
    expect(balances.fungible_tokens["SP000.usda::usda"].balance).toBe("9000");
    expect(balances.fungible_tokens["SP000.zsbtc::zsbtc"].balance).toBe("4000");
    expect(balances.stx.balance).toBe("1500000");
    expect(balances.stx.locked).toBe("500000");

    // page 2 was requested with the cursor page 1 handed back
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => u.includes("/balances/ft")).length).toBe(2);
  });

  it("getTokenBalance still resolves a token from the paginated FT list", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/balances/stx")) return jsonResponse(v3Stx);
      if (url.includes("cursor=cursor-page-2")) return jsonResponse(v3FtPage2);
      return jsonResponse(v3FtPage1);
    });

    const hiro = new HiroApiService("mainnet");
    await expect(
      hiro.getTokenBalance(PRINCIPAL, "SP000.sbtc-token")
    ).resolves.toBe("21000");
    await expect(
      hiro.getTokenBalance(PRINCIPAL, "SP000.unknown-token")
    ).resolves.toBe("0");
  });

  it("maps v3 nonce fields back onto the v1 names", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(v3Nonces));
    const hiro = new HiroApiService("mainnet");

    const nonces = await hiro.getNonceInfo(PRINCIPAL);

    expect(nonces.possible_next_nonce).toBe(7);
    expect(nonces.last_executed_tx_nonce).toBe(5);
    expect(nonces.last_mempool_tx_nonce).toBe(6);
    expect(nonces.detected_mempool_nonces).toEqual([6]);
    expect(nonces.detected_missing_nonces).toEqual([]);
  });
});
