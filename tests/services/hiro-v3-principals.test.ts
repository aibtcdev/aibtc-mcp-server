import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: async () => null,
  getStacksApiUrl: async () => null,
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

// Fixtures recorded from https://api.hiro.so on 2026-12-05.
// RICH = SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22 (locked STX, 34 FTs,
// 8 NFTs, 15065 txs). FRESH = SP38N9EPEH810N0EK98CEHE9SSJ4TQZP5H5YEM44W
// (never sent a tx: locked null, last_confirmed_nonce null).
const RICH = "SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22";
const FRESH = "SP38N9EPEH810N0EK98CEHE9SSJ4TQZP5H5YEM44W";
const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const SBTC_ASSET = `${SBTC_CONTRACT}::sbtc-token`;

function fixture(name: string): any {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/hiro-v3/${name}`, import.meta.url), "utf8")
  );
}

const requestedUrls: string[] = [];

function pageResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => data,
    text: async () => JSON.stringify(data),
    headers: { get: () => null },
  };
}

function routeFetch(url: string) {
  requestedUrls.push(url);
  if (url.includes("/extended/v1/address")) {
    throw new Error(`v1 address endpoint must not be called: ${url}`);
  }
  const u = new URL(url);
  const path = u.pathname;
  const cursor = u.searchParams.get("cursor");

  if (path.endsWith("/balances/stx")) {
    return pageResponse(
      path.includes(FRESH) ? fixture("stx-unlocked.json") : fixture("stx-locked.json")
    );
  }
  if (path.includes("/balances/ft/")) {
    return pageResponse(
      path.includes(FRESH) ? fixture("ft-single-unheld.json") : fixture("ft-single-sbtc.json")
    );
  }
  if (path.endsWith("/balances/ft")) {
    if (path.includes("SPGUARD")) {
      // Misbehaving cursor: next never changes.
      return pageResponse({
        total: 5,
        limit: 200,
        cursor: { next: "loop", previous: null, current: "loop" },
        results: [{ asset_identifier: "SPGUARD.token::tok", balance: "1" }],
      });
    }
    if (path.includes(FRESH)) {
      return pageResponse({
        total: 0,
        limit: 200,
        cursor: { next: null, previous: null, current: null },
        results: [],
      });
    }
    const page1 = fixture("ft-page1.json");
    return pageResponse(cursor === page1.cursor.next ? fixture("ft-page2.json") : page1);
  }
  if (path.endsWith("/balances/nft")) {
    const page1 = fixture("nft-page1.json");
    if (path.includes(FRESH) || path.includes("SPGUARD")) {
      return pageResponse({
        total: 0,
        limit: 200,
        cursor: { next: null, previous: null, current: null },
        results: [],
      });
    }
    return pageResponse(cursor === page1.cursor.next ? fixture("nft-page2.json") : page1);
  }
  if (path.endsWith("/nonces")) {
    return pageResponse(
      path.includes(FRESH) ? fixture("nonces-fresh.json") : fixture("nonces-active.json")
    );
  }
  if (path.endsWith("/transactions")) {
    const page1 = fixture("tx-page1.json");
    return pageResponse(cursor === page1.cursor.next ? fixture("tx-page2.json") : page1);
  }
  if (path.endsWith("/transfers/stx/inbound")) {
    const page1 = fixture("stx-inbound.json");
    if (cursor === page1.cursor.next) {
      return pageResponse({
        total: page1.total,
        limit: 50,
        cursor: { next: null, previous: null, current: null },
        results: [],
      });
    }
    return pageResponse(page1);
  }
  throw new Error(`Unexpected URL in test: ${url}`);
}

describe("Hiro v3 principals migration", () => {
  const api = new HiroApiService("mainnet");

  beforeEach(() => {
    requestedUrls.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string) => routeFetch(String(url))));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps a locked STX balance to the v1 StxBalance shape", async () => {
    const stx = await api.getStxBalance(RICH);
    expect(stx.balance).toBe("2482939405");
    expect(stx.locked).toBe("381536677");
    expect(stx.lock_height).toBe(8733875);
    expect(stx.lock_tx_id).toBe(
      "0xbfe979c3d30f6fb6d758d1d66b4bb752ee2bf20b879332389a583aff6a0af604"
    );
    expect(stx.burnchain_lock_height).toBe(961889);
    expect(stx.burnchain_unlock_height).toBe(1163750);
  });

  it("maps locked: null to zeroed lock fields", async () => {
    const stx = await api.getStxBalance(FRESH);
    expect(stx.balance).toBe("0");
    expect(stx.locked).toBe("0");
    expect(stx.lock_height).toBe(0);
    expect(stx.lock_tx_id).toBe("");
    expect(stx.burnchain_unlock_height).toBe(0);
  });

  it("walks FT cursor pages and aggregates NFT counts in getAccountBalances", async () => {
    const balances = await api.getAccountBalances(RICH);

    // sBTC sits on FT page 2 of the recorded fixtures.
    expect(balances.fungible_tokens[SBTC_ASSET]?.balance).toBe("120000");
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(34);

    const ftRequests = requestedUrls.filter((u) => u.includes("/balances/ft?"));
    expect(ftRequests).toHaveLength(2);
    expect(ftRequests[1]).toContain("cursor=");

    expect(balances.non_fungible_tokens[
      "SP16SRR777TVB1WS5XSS9QT3YEZEC9JQFKYZENRAJ.bitcoin-pepe::bitcoin-pepe"
    ]?.count).toBe(1);
    expect(balances.non_fungible_tokens[
      "SP3JNSEXAZP4BDSHV0DN3M8R3P0MY0EEBQQZX743X.xtrata-v3-2-3::xtrata-inscription"
    ]?.count).toBe(5);
    expect(balances.non_fungible_tokens[
      "SP2QEZ06AGJ3RKJPBV14SY1V5BBFNAW33D96YPGZF.BNS-V2::BNS-V2"
    ]?.count).toBe(1);

    expect(balances.stx.locked).toBe("381536677");
  });

  it("terminates the cursor walk when the API repeats a cursor", async () => {
    const balances = await api.getAccountBalances("SPGUARD");
    expect(balances.fungible_tokens["SPGUARD.token::tok"]?.balance).toBe("1");
  });

  it("getTokenBalance finds a token on FT page 2 and returns 0 when unheld", async () => {
    expect(await api.getTokenBalance(RICH, SBTC_CONTRACT)).toBe("120000");
    expect(await api.getTokenBalance(FRESH, SBTC_CONTRACT)).toBe("0");
  });

  it("getTokenBalance uses the single-token endpoint for a full asset id", async () => {
    expect(await api.getTokenBalance(RICH, SBTC_ASSET)).toBe("120000");
    expect(
      requestedUrls.some((u) => u.includes(`/balances/ft/${encodeURIComponent(SBTC_ASSET)}`))
    ).toBe(true);
  });

  it("maps active and fresh nonce states", async () => {
    const active = await api.getNonceInfo(RICH);
    expect(active.possible_next_nonce).toBe(11464);
    expect(active.last_executed_tx_nonce).toBe(11463);
    expect(active.last_mempool_tx_nonce).toBeNull();
    expect(active.detected_missing_nonces).toEqual([]);
    expect(active.detected_mempool_nonces).toEqual([]);

    const fresh = await api.getNonceInfo(FRESH);
    expect(fresh.possible_next_nonce).toBe(0);
    expect(fresh.last_executed_tx_nonce).toBeNull();
  });

  it("maps principal transactions to the v1 Transaction shape with offset slicing", async () => {
    const page1 = fixture("tx-page1.json");
    const res = await api.getAccountTransactions(RICH, { limit: 2, offset: 1 });
    expect(res.total).toBe(15065);
    expect(res.results).toHaveLength(2);
    const expected = page1.results[1].transaction;
    expect(res.results[0].tx_id).toBe(expected.tx_id);
    expect(res.results[0].tx_type).toBe(expected.type);
    expect(res.results[0].tx_status).toBe(expected.status);
    expect(res.results[0].sender_address).toBe(expected.sender.address);
    expect(res.results[0].nonce).toBe(expected.sender.nonce);
    expect(res.results[0].block_height).toBe(expected.block.height);
    expect(res.results[0].sponsored).toBe(false);
    expect(res.results[0].canonical).toBe(true);
    expect(res.results[0].receipt_time).toBe(expected.block.time);
  });

  it("walks cursors across a page boundary for offset windows", async () => {
    const page2 = fixture("tx-page2.json");
    const res = await api.getAccountTransactions(RICH, { limit: 2, offset: 49 });
    expect(res.results).toHaveLength(2);
    expect(res.results[1].tx_id).toBe(page2.results[0].transaction.tx_id);
  });

  it("applies the type filter client-side (v3 ignores the type parameter)", async () => {
    const res = await api.getAccountTransactions(RICH, {
      limit: 2,
      type: ["token_transfer"],
    });
    expect(res.results).toHaveLength(2);
    expect(res.results.every((tx) => tx.tx_type === "token_transfer")).toBe(true);
    expect(res.results[0].tx_id).toBe(
      "0xd0b2d0812c1ff20a23380d6eac235dd25166ee27abe1a4d5232d9657356f9c90"
    );
  });

  it("returns an empty page with the total for limit=0", async () => {
    const res = await api.getAccountTransactions(RICH, { limit: 0 });
    expect(res.results).toEqual([]);
    expect(res.total).toBe(15065);
  });

  it("maps STX inbound transfers to the v1 envelope", async () => {
    const inbound = fixture("stx-inbound.json");
    const res = await api.getStackerInfo(RICH);
    expect(res.total).toBe(inbound.total);
    expect(res.results).toHaveLength(2);
    expect(res.results[0].sender).toBe(inbound.results[0].sender);
    expect(res.results[0].amount).toBe(inbound.results[0].amount);
    expect(res.results[0].tx_id).toBe(inbound.results[0].transaction.tx_id);
    expect(res.results[0].block_height).toBe(inbound.results[0].block.height);
    expect(res.results[0].tx_index).toBe(inbound.results[0].block.tx_index);
    expect(res.results[0].transfer_type).toBe("stx");
  });

  it("never calls a v1 address endpoint", async () => {
    await api.getAccountBalances(RICH);
    await api.getNonceInfo(RICH);
    await api.getAccountTransactions(RICH, { limit: 1 });
    expect(requestedUrls.length).toBeGreaterThan(0);
    expect(requestedUrls.every((u) => !u.includes("/extended/v1/address"))).toBe(true);
    expect(requestedUrls.every((u) => u.includes("/extended/v3/principals/"))).toBe(true);
  });
});
