import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => ""),
  getStacksApiUrl: vi.fn(async () => ""),
}));

import { HiroApiService } from "../../src/services/hiro-api.js";

const ADDR = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const BASE = "https://api.mainnet.hiro.so";
const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token";
const STSTX = "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx";
const WELSH = "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin";

// Responses recorded from api.hiro.so/extended/v3/principals/... (trimmed).
const V3_STX = { balance: "49623477", available: "49623477", locked: null, mempool: null };
const V3_STX_LOCKED = {
  balance: "1000000",
  available: "400000",
  locked: {
    amount: "600000",
    lock_tx_id: "0xabc",
    stacks_lock_height: 100,
    burn_lock_height: 90,
    burn_unlock_height: 190,
    pox_version: 4,
  },
  mempool: { estimated_balance: "390000", inbound: "0", outbound: "10000" },
};
const V3_FT_PAGE_1 = {
  total: 3,
  limit: 200,
  cursor: { next: `4666268:${STSTX}`, previous: null, current: `10254761984:${WELSH}` },
  results: [
    { asset_identifier: WELSH, balance: "10254761984" },
    { asset_identifier: STSTX, balance: "4666268" },
  ],
};
const V3_FT_PAGE_2 = {
  total: 3,
  limit: 200,
  cursor: { next: null, previous: `10254761984:${WELSH}`, current: `4666268:${STSTX}` },
  results: [{ asset_identifier: SBTC, balance: "5078" }],
};
const V3_NONCES = {
  next_nonce: 765,
  last_confirmed_nonce: 764,
  mempool: { last_nonce: 766, pending_nonces: [765, 766], missing_nonces: [] },
};

function tx(n: number, sponsored: boolean) {
  return {
    transaction: {
      tx_id: `0x${n.toString(16).padStart(64, "0")}`,
      sender: { address: ADDR, nonce: n },
      sponsor: sponsored ? { address: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP", nonce: 319 } : null,
      fee_rate: "3000",
      block: { height: 9648846 - n, hash: `0xb${n}`, index_hash: "0xi", time: 1, time_iso: "x", tx_index: 3 },
      bitcoin_block: { height: 978754, time: 1796390833, time_iso: "x" },
      status: "success",
      event_count: 2,
      type: "contract_call",
    },
    involvement: "sender",
    balance_changes: { stx: { sent: "0", received: "0", net: "0" } },
    affected_balances: { stx: false, ft: true, nft: false },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("HiroApiService on Hiro v3 /extended/v3/principals", () => {
  const calls: string[] = [];
  let router: (url: URL) => Response;

  beforeEach(() => {
    calls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        calls.push(String(input));
        return router(new URL(String(input)));
      })
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const api = () => new HiroApiService("mainnet");

  it("getStxBalance maps v3 balances/stx to the v1 field names", async () => {
    router = () => json(V3_STX);
    const bal = await api().getStxBalance(ADDR);
    expect(calls).toEqual([`${BASE}/extended/v3/principals/${ADDR}/balances/stx`]);
    expect(bal.balance).toBe("49623477");
    expect(bal.locked).toBe("0");
    expect(bal.lock_height).toBe(0);
    expect(bal.burnchain_unlock_height).toBe(0);
  });

  it("getStxBalance maps locked.* to locked / lock_height / burnchain_unlock_height", async () => {
    router = () => json(V3_STX_LOCKED);
    const bal = await api().getStxBalance(ADDR);
    expect(bal.balance).toBe("1000000");
    expect(bal.locked).toBe("600000");
    expect(bal.lock_tx_id).toBe("0xabc");
    expect(bal.lock_height).toBe(100);
    expect(bal.burnchain_lock_height).toBe(90);
    expect(bal.burnchain_unlock_height).toBe(190);
    expect(bal.available).toBe("400000");
  });

  it("getAccountBalances follows the FT cursor across two pages and keys tokens by asset id", async () => {
    router = (url) => {
      if (url.pathname.endsWith("/balances/stx")) return json(V3_STX);
      if (url.pathname.endsWith("/balances/ft")) {
        return url.searchParams.get("cursor") ? json(V3_FT_PAGE_2) : json(V3_FT_PAGE_1);
      }
      return json({ message: "unexpected" }, 404);
    };
    const balances = await api().getAccountBalances(ADDR);

    expect(balances.stx.balance).toBe("49623477");
    expect(Object.keys(balances.fungible_tokens).sort()).toEqual([SBTC, STSTX, WELSH].sort());
    expect(balances.fungible_tokens[SBTC].balance).toBe("5078");
    expect(balances.fungible_tokens[WELSH].balance).toBe("10254761984");

    const ftCalls = calls.filter((c) => c.includes("/balances/ft"));
    expect(ftCalls).toHaveLength(2);
    // the second request carries the (URL-encoded) cursor returned by the first
    expect(new URL(ftCalls[1]).searchParams.get("cursor")).toBe(`4666268:${STSTX}`);
    expect(calls.some((c) => c.includes("/extended/v1/"))).toBe(false);
  });

  it("getTokenBalance finds sBTC on the second page and returns '0' for an unheld token", async () => {
    router = (url) => {
      if (url.pathname.endsWith("/balances/stx")) return json(V3_STX);
      return url.searchParams.get("cursor") ? json(V3_FT_PAGE_2) : json(V3_FT_PAGE_1);
    };
    const contract = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
    expect(await api().getTokenBalance(ADDR, contract)).toBe("5078");
    expect(await api().getTokenBalance(ADDR, "SP000.nothing")).toBe("0");
  });

  it("getNonceInfo maps v3 nonces to the v1 NonceInfo shape", async () => {
    router = () => json(V3_NONCES);
    const info = await api().getNonceInfo(ADDR);
    expect(calls).toEqual([`${BASE}/extended/v3/principals/${ADDR}/nonces`]);
    expect(info).toEqual({
      last_mempool_tx_nonce: 766,
      last_executed_tx_nonce: 764,
      possible_next_nonce: 765,
      detected_missing_nonces: [],
      detected_mempool_nonces: [765, 766],
    });
  });

  it("getNonceInfo handles a fresh account (no confirmed nonce, empty mempool)", async () => {
    router = () =>
      json({
        next_nonce: 0,
        last_confirmed_nonce: null,
        mempool: { last_nonce: null, pending_nonces: [], missing_nonces: [] },
      });
    const info = await api().getNonceInfo(ADDR);
    expect(info.possible_next_nonce).toBe(0);
    expect(info.last_executed_tx_nonce).toBe(0);
    expect(info.last_mempool_tx_nonce).toBeNull();
  });

  it("getAccountTransactions maps v3 rows and emulates offset by walking the cursor", async () => {
    const rows = Array.from({ length: 120 }, (_, i) => tx(i, i % 2 === 0));
    router = (url) => {
      const limit = Number(url.searchParams.get("limit"));
      expect(limit).toBeLessThanOrEqual(50);
      const start = Number(url.searchParams.get("cursor") ?? 0);
      const slice = rows.slice(start, start + limit);
      const next = start + limit < rows.length ? String(start + limit) : null;
      return json({ total: rows.length, limit, cursor: { next, previous: null, current: String(start) }, results: slice });
    };

    const res = await api().getAccountTransactions(ADDR, { limit: 5, offset: 52 });
    expect(res.total).toBe(120);
    expect(res.limit).toBe(5);
    expect(res.offset).toBe(52);
    expect(res.results.map((r) => r.nonce)).toEqual([52, 53, 54, 55, 56]);
    expect(res.results[0]).toMatchObject({
      tx_id: rows[52].transaction.tx_id,
      sender_address: ADDR,
      sponsored: true,
      tx_status: "success",
      tx_type: "contract_call",
      fee_rate: "3000",
      block_height: 9648846 - 52,
      burn_block_time: 1796390833,
    });
    expect(res.results[1].sponsored).toBe(false);
    expect(calls.every((c) => c.includes(`/extended/v3/principals/${ADDR}/transactions`))).toBe(true);
  });

  it("getStackerInfo reads transfers/stx/inbound", async () => {
    router = () => json({ total: 0, limit: 20, cursor: { next: null, previous: null, current: null }, results: [] });
    await api().getStackerInfo(ADDR);
    expect(calls).toEqual([`${BASE}/extended/v3/principals/${ADDR}/transfers/stx/inbound`]);
  });
});

describe("no Hiro v1 address endpoints left in src/", () => {
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  }
  it("src/ does not reference /extended/v1/address", () => {
    const hits = walk(join(__dirname, "../../src")).filter((f) =>
      readFileSync(f, "utf8").includes("extended/v1/address")
    );
    expect(hits).toEqual([]);
  });
});
