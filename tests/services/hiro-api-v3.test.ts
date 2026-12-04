import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { HiroApiService } from "../../src/services/hiro-api.js";

// The service resolves its base URL and API key from app config on disk.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => ""),
  getStacksApiUrl: vi.fn(async () => ""),
}));

// Addresses the fixtures were recorded from (see tests/fixtures/hiro-v3/README.md).
const ALEX = "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9";
const STACKER = "SP1D8113G9CXE9V9V4H1YDGG7D3V7ZRRNN5RK8ZBP";

function fixture(name: string): any {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/hiro-v3/${name}.json`, import.meta.url), "utf8")
  );
}

interface Route {
  label: string;
  match: (url: string) => boolean;
  body: unknown;
  status?: number;
}

let routes: Route[] = [];
let calls: string[] = [];

function stubFetch(): void {
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    calls.push(url);

    for (const route of routes) {
      if (route.match(url)) {
        const status = route.status ?? 200;
        return {
          ok: status >= 200 && status < 300,
          status,
          headers: { get: () => null },
          json: async () => route.body,
          text: async () => JSON.stringify(route.body),
        };
      }
    }

    throw new Error(`Unexpected fetch in test: ${url}`);
  });
}

function emptyPage(total = 0): unknown {
  return {
    total,
    limit: 50,
    cursor: { next: null, previous: null, current: null },
    results: [],
  };
}

beforeEach(() => {
  routes = [];
  calls = [];
  stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HiroApiService v1 -> v3 address endpoint migration", () => {
  it("reads the STX balance from /balances/stx and keeps the v1 shape (locked STX)", async () => {
    routes.push({
      label: "stx",
      match: (url) => url.includes(`/extended/v3/principals/${STACKER}/balances/stx`),
      body: fixture("stx-balance-locked"),
    });

    const api = new HiroApiService("mainnet");
    const balance = await api.getStxBalance(STACKER);

    expect(balance).toEqual({
      balance: "1072005892941",
      total_sent: "0",
      total_received: "0",
      locked: "1060000000000",
      lock_height: 8669986,
      lock_tx_id: "0x6632026b9e6b898ce6c8987083011b81ce18244a5ea9c50098e66ea379412fbf",
      burnchain_lock_height: 960319,
      burnchain_unlock_height: 987350,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(`/extended/v3/principals/${STACKER}/balances/stx`);
  });

  it("reports zero locked values when /balances/stx returns locked: null", async () => {
    routes.push({
      label: "stx",
      match: (url) => url.includes(`/extended/v3/principals/${ALEX}/balances/stx`),
      body: fixture("stx-balance"),
    });

    const api = new HiroApiService("mainnet");
    const balance = await api.getStxBalance(ALEX);

    expect(balance.balance).toBe("13551359");
    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("");
    expect(balance.burnchain_lock_height).toBe(0);
    expect(balance.burnchain_unlock_height).toBe(0);
  });

  it("folds /balances/stx, /balances/ft (two cursor pages) and /balances/nft into AccountBalances", async () => {
    const ftPage1 = fixture("ft-balances-page1");
    const ftPage2 = fixture("ft-balances-page2");
    const nft = fixture("nft-balances");

    routes.push(
      {
        label: "stx",
        match: (url) => url.includes(`/principals/${ALEX}/balances/stx`),
        body: fixture("stx-balance"),
      },
      {
        label: "ft page 1",
        match: (url) => url.includes(`/principals/${ALEX}/balances/ft?`) && !url.includes("cursor="),
        body: ftPage1,
      },
      {
        label: "ft page 2",
        match: (url) =>
          url.includes(`/principals/${ALEX}/balances/ft?`) &&
          url.includes(`cursor=${encodeURIComponent(ftPage1.cursor.next)}`),
        body: ftPage2,
      },
      {
        label: "nft",
        match: (url) => url.includes(`/principals/${ALEX}/balances/nft`),
        body: nft,
      }
    );

    const api = new HiroApiService("mainnet");
    const balances = await api.getAccountBalances(ALEX);

    // STX keeps its v1 shape.
    expect(balances.stx.balance).toBe("13551359");
    expect(balances.stx.locked).toBe("0");

    // Both FT pages are merged: 50 + 6 = the recorded total of 56 tokens.
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(ftPage1.total);
    expect(
      balances.fungible_tokens[
        "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.token-amm-swap-pool-v1-1::amm-swap-pool-v1-1"
      ]
    ).toEqual({
      balance: "58643312774067234764",
      total_sent: "0",
      total_received: "0",
    });
    // A token that only appears on page 2 proves the cursor loop ran.
    expect(
      balances.fungible_tokens[
        "SP12JCJYJJ31C59MV94SNFFM4687H9A04Q3BHTAJM.NoCodeClarity-Token::NoCodeClarity-Token"
      ]
    ).toBeDefined();

    // NFT instances are grouped back into per-collection counts.
    expect(Object.keys(balances.non_fungible_tokens)).toHaveLength(nft.results.length);
    expect(
      balances.non_fungible_tokens[
        "SP3N0NQ47ABAZV68PQSJY7V2H4F2J709ATTESYBRD.nft-airdrop-5e477c68::airdrop-nft"
      ]
    ).toEqual({ count: 1, total_sent: 0, total_received: 0 });

    // The FT list is walked with limit + cursor, never with offset.
    const ftCalls = calls.filter((url) => url.includes("/balances/ft?"));
    expect(ftCalls).toHaveLength(2);
    expect(ftCalls[0]).toContain("limit=50");
    expect(ftCalls[0]).not.toContain("cursor=");
    expect(ftCalls[1]).toContain("cursor=");

    // Nothing may still call the retired v1 address endpoints.
    expect(calls.every((url) => url.includes("/extended/v3/principals/"))).toBe(true);
    expect(calls.some((url) => url.includes("/extended/v1/address"))).toBe(false);
  });

  it("maps /nonces onto the v1 NonceInfo fields", async () => {
    routes.push({
      label: "nonces",
      match: (url) => url.includes(`/extended/v3/principals/${STACKER}/nonces`),
      body: fixture("nonces"),
    });

    const api = new HiroApiService("mainnet");
    const nonces = await api.getNonceInfo(STACKER);

    expect(nonces).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 59,
      possible_next_nonce: 60,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
    expect(calls[0]).toContain(`/extended/v3/principals/${STACKER}/nonces`);
  });

  it("maps a v3 account transaction list onto the v1 Transaction shape", async () => {
    routes.push({
      label: "transactions",
      match: (url) => url.includes(`/principals/${STACKER}/transactions?`),
      body: fixture("account-transactions"),
    });

    const api = new HiroApiService("mainnet");
    const result = await api.getAccountTransactions(STACKER, { limit: 2, offset: 0 });

    expect(result.limit).toBe(2);
    expect(result.offset).toBe(0);
    expect(result.total).toBe(109);
    expect(result.results).toHaveLength(2);

    expect(result.results[1]).toMatchObject({
      tx_id: "0x10c8628e7c04111a1141b663a05c4e9a32a43c57bd13385f7821dfe6d2f43270",
      nonce: 59,
      fee_rate: "300",
      sender_address: STACKER,
      sponsored: false,
      tx_status: "success",
      tx_type: "token_transfer",
      block_hash: "0xc954190b59d91d3cc63d2b01a0e4ad6ad1ddcf56a9566e47bb44c46193bc94c7",
      block_height: 9565382,
      canonical: true,
    });
    expect(result.results[1].burn_block_time).toBeGreaterThan(0);
    expect(result.results[1].receipt_time_iso).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // v3 has no offset; it must not be sent upstream.
    expect(calls[0]).not.toContain("offset=");
  });

  it("applies offset client-side and follows the cursor when a page runs out", async () => {
    const page = fixture("account-transactions");
    routes.push(
      {
        label: "transactions page 1",
        match: (url) => url.includes(`/principals/${STACKER}/transactions?`) && !url.includes("cursor="),
        body: page,
      },
      {
        label: "transactions page 2",
        match: (url) => url.includes(`/principals/${STACKER}/transactions?`) && url.includes("cursor="),
        body: emptyPage(page.total),
      }
    );

    const api = new HiroApiService("mainnet");
    const result = await api.getAccountTransactions(STACKER, { limit: 1, offset: 2 });

    // Two recorded transactions are skipped, and the next page is empty.
    expect(result.results).toHaveLength(0);
    expect(result.total).toBe(109);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain(`cursor=${encodeURIComponent(page.cursor.next)}`);
  });

  it("passes the transaction type filter in v3 comma-separated form", async () => {
    routes.push({
      label: "transactions",
      match: (url) => url.includes(`/principals/${STACKER}/transactions?`),
      body: emptyPage(0),
    });

    const api = new HiroApiService("mainnet");
    await api.getAccountTransactions(STACKER, {
      limit: 5,
      type: ["contract_call", "token_transfer"],
    });

    expect(calls[0]).toContain("type=contract_call%2Ctoken_transfer");
  });

  it("maps /transfers/stx/inbound onto the v1 stx_inbound envelope", async () => {
    routes.push({
      label: "inbound",
      match: (url) => url.includes(`/principals/${STACKER}/transfers/stx/inbound`),
      body: fixture("stx-inbound"),
    });

    const api = new HiroApiService("mainnet");
    const inbound = (await api.getStackerInfo(STACKER)) as {
      limit: number;
      offset: number;
      total: number;
      results: Array<Record<string, unknown>>;
    };

    const recorded = fixture("stx-inbound");
    expect(inbound.total).toBe(recorded.total);
    expect(inbound.offset).toBe(0);
    expect(inbound.results).toHaveLength(2);

    expect(inbound.results[0]).toEqual({
      sender: "SP29RCN66E6SW7BANXYMHD1A9FK3DN0RPM783QTKY",
      amount: "1",
      memo: "0x3930303030205354582067696674206f6e20737478676966742e636f6d0000000000",
      block_height: recorded.results[0].block.height,
      tx_id: recorded.results[0].transaction.tx_id,
      transfer_type: "stx-transfer",
      tx_index: recorded.results[0].block.tx_index,
    });
    expect(calls[0]).toContain("/extended/v3/principals/");
  });

  it("keeps balances usable when a node has no v3 NFT list (404)", async () => {
    routes.push(
      {
        label: "stx",
        match: (url) => url.includes(`/principals/${ALEX}/balances/stx`),
        body: fixture("stx-balance"),
      },
      {
        label: "ft",
        match: (url) => url.includes(`/principals/${ALEX}/balances/ft?`),
        body: emptyPage(0),
      },
      {
        label: "nft",
        match: (url) => url.includes(`/principals/${ALEX}/balances/nft`),
        body: { message: "not found" },
        status: 404,
      }
    );

    const api = new HiroApiService("mainnet");
    const balances = await api.getAccountBalances(ALEX);

    expect(balances.stx.balance).toBe("13551359");
    expect(balances.fungible_tokens).toEqual({});
    expect(balances.non_fungible_tokens).toEqual({});
  });
});
