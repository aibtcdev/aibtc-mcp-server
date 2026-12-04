/**
 * Hiro API v1 -> v3 principal migration.
 *
 * The JSON files under tests/fixtures/hiro-v3/ are responses recorded from
 * https://api.hiro.so/extended/v3/principals/... on 2026-12-04. They are fed
 * through HiroApiService so these tests assert the values callers actually
 * receive, not only the request paths.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: async () => "",
  getStacksApiUrl: async () => "https://api.hiro.so",
}));

import { HiroApiService } from "../../src/services/hiro-api.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "hiro-v3");

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));
}

/** Principal used for the unlocked balance fixtures. */
const HOLDER = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4";
/** Principal used for the locked (stacked) balance fixture. */
const STACKER = "SP2GMVHJ2RMFHK07DMN1X4HP8CC6JC08WDYMTTN8D";

const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token";

interface Route {
  /** Matched in order, so put the most specific patterns first. */
  match: (url: string) => boolean;
  body: unknown;
}

function stubFetch(routes: Route[]): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url);
      const route = routes.find((r) => r.match(url));
      if (!route) {
        throw new Error(`Unexpected request: ${url}`);
      }
      return new Response(JSON.stringify(route.body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    })
  );
  return calls;
}

function expectNoLegacyAddressCalls(calls: string[]): void {
  expect(calls.length).toBeGreaterThan(0);
  for (const url of calls) {
    expect(url).not.toContain("extended/v1/address");
  }
}

describe("HiroApiService v3 principal migration", () => {
  let api: HiroApiService;

  beforeEach(() => {
    api = new HiroApiService("mainnet");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps the v3 STX balance of a stacked principal onto StxBalance", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/balances/stx"), body: fixture("stx-balance.json") },
    ]);

    const balance = await api.getStxBalance(STACKER);

    expect(balance).toEqual({
      balance: "18610975643",
      total_sent: "0",
      total_received: "0",
      locked: "18000000000",
      lock_tx_id: "0x367130dd7a2d96b712de1c4db91a9951e5d8cb48b656fb14196b720d6d832079",
      lock_height: 9647990,
      burnchain_lock_height: 978737,
      burnchain_unlock_height: 1180550,
    });
    expect(calls[0]).toBe(
      `https://api.hiro.so/extended/v3/principals/${STACKER}/balances/stx`
    );
    expectNoLegacyAddressCalls(calls);
  });

  it("reports unlocked STX as locked 0 with empty lock fields", async () => {
    stubFetch([
      { match: (url) => url.includes("/balances/stx"), body: fixture("stx-balance-unlocked.json") },
    ]);

    const balance = await api.getStxBalance(HOLDER);

    expect(balance.balance).toBe("1965379994");
    expect(balance.locked).toBe("0");
    expect(balance.lock_tx_id).toBe("");
    expect(balance.lock_height).toBe(0);
    expect(balance.burnchain_unlock_height).toBe(0);
  });

  it("follows the FT cursor across two pages and returns every token balance", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/balances/stx"), body: fixture("stx-balance-unlocked.json") },
      // Second FT page: only requested with the cursor from page 1.
      {
        match: (url) => url.includes("/balances/ft") && url.includes("cursor="),
        body: fixture("ft-page2.json"),
      },
      { match: (url) => url.includes("/balances/ft"), body: fixture("ft-page1.json") },
    ]);

    const balances = await api.getAccountBalances(HOLDER);

    expect(balances.stx.balance).toBe("1965379994");
    expect(balances.fungible_tokens).toEqual({
      "SP14XEKF7G8Q4WFYBSE77XSDMM67GTVF95R4V680.pixelstacks::PXS": {
        balance: "999000000",
        total_sent: "0",
        total_received: "0",
      },
      "SP1T0VY3DNXRVP6HBM75DFWW0199CR0X15PC1D81B.teiko-token-stxcity::Teiko": {
        balance: "10000000",
        total_sent: "0",
        total_received: "0",
      },
      "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX": {
        balance: "154000",
        total_sent: "0",
        total_received: "0",
      },
      [SBTC]: { balance: "129", total_sent: "0", total_received: "0" },
    });

    const ftRequests = calls.filter((url) => url.includes("/balances/ft"));
    expect(ftRequests).toHaveLength(2);
    expect(ftRequests[0]).not.toContain("cursor=");
    expect(ftRequests[1]).toContain(
      `cursor=${encodeURIComponent(
        "154000:SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX"
      )}`
    );
    expectNoLegacyAddressCalls(calls);
  });

  it("lets getTokenBalance read sBTC from the paginated FT list", async () => {
    stubFetch([
      { match: (url) => url.includes("/balances/stx"), body: fixture("stx-balance-unlocked.json") },
      {
        match: (url) => url.includes("/balances/ft") && url.includes("cursor="),
        body: fixture("ft-page2.json"),
      },
      { match: (url) => url.includes("/balances/ft"), body: fixture("ft-page1.json") },
    ]);

    const sbtcBalance = await api.getTokenBalance(
      HOLDER,
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token"
    );
    const unknownToken = await api.getTokenBalance(HOLDER, "SP000000000000000000002Q6VF78.unknown");

    expect(sbtcBalance).toBe("129");
    expect(unknownToken).toBe("0");
  });

  it("maps v3 nonces onto NonceInfo", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/nonces"), body: fixture("nonces.json") },
    ]);

    const nonces = await api.getNonceInfo(STACKER);

    expect(nonces).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 23,
      possible_next_nonce: 24,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
    expect(calls[0]).toBe(
      `https://api.hiro.so/extended/v3/principals/${STACKER}/nonces`
    );
    expectNoLegacyAddressCalls(calls);
  });

  it("unwraps principal transactions and keeps the v1 result envelope", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/transactions"), body: fixture("transactions.json") },
    ]);

    const page = await api.getAccountTransactions(HOLDER, { limit: 2, offset: 0 });

    expect(page.limit).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.total).toBe(3861);
    expect(page.results).toHaveLength(2);
    expect(page.results[0]).toEqual({
      tx_id: "0xc2f1cefb6e463507fcdd00d8cf9f13a3c2166bdf3471735b62d45542152009f8",
      nonce: 44486,
      fee_rate: "300000",
      sender_address: "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9",
      sponsored: false,
      post_condition_mode: "deny",
      post_conditions: [],
      anchor_mode: "any",
      tx_status: "success",
      receipt_time: 1785585728,
      receipt_time_iso: "2026-08-01T12:02:08.000Z",
      tx_type: "token_transfer",
      block_hash: "0x26518e777534bd0db335548be9bd7e9451f832fb7d7ac8df6b56134a92ccfc30",
      block_height: 8681937,
      burn_block_time: 1785585383,
      canonical: true,
    });
    expectNoLegacyAddressCalls(calls);
  });

  it("honours offset by skipping entries from the cursor page", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/transactions"), body: fixture("transactions-limit4.json") },
    ]);

    const page = await api.getAccountTransactions(HOLDER, { limit: 2, offset: 2 });

    expect(page.offset).toBe(2);
    expect(page.limit).toBe(2);
    expect(page.total).toBe(3861);
    expect(page.results).toHaveLength(2);
    expect(page.results.map((tx) => tx.tx_id)).toEqual([
      "0x0b2c2fd4244576f892e9c02823c85feb12906f843a72f584fec6c6a2a0d38b75",
      "0x31edab684bc721cf19e3de2130fbf0f7ca987b67f82b7673d74daa1e119ccf07",
    ]);
    expect(calls).toHaveLength(1);
  });

  it("maps v3 inbound STX transfers onto the legacy stx_inbound shape", async () => {
    const calls = stubFetch([
      { match: (url) => url.includes("/transfers/stx/inbound"), body: fixture("stx-inbound.json") },
    ]);

    const info = (await api.getStackerInfo(HOLDER)) as {
      total: number;
      results: Array<Record<string, unknown>>;
    };

    expect(info.total).toBe(10);
    expect(info.results[0]).toEqual({
      sender: "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9",
      amount: "385513100",
      memo: "0x00000000000000000000000000000000000000000000000000000000000000000000",
      block_height: 8681937,
      tx_id: "0xc2f1cefb6e463507fcdd00d8cf9f13a3c2166bdf3471735b62d45542152009f8",
      transfer_type: "stx-transfer",
      tx_index: 0,
    });
    expectNoLegacyAddressCalls(calls);
  });
});
