import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "fs";

// Responses recorded from api.hiro.so on 2026-12-04 for a stacker that holds
// locked STX and two fungible tokens. ft-page1/ft-page2 were recorded with
// limit=1 so the FT list spans two cursor pages, with sBTC on the second.
// v1-*.json are the v1 responses for the same principal at the same time:
// callers must see the same values from v3.
const ADDRESS = "SP2V64EB40ZBQBV55A294ABWM53G4T5S9PKKPYGKV";
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/hiro-v3/${name}`, import.meta.url), "utf8"));
const v1Balances = fixture("v1-balances.json");
const v1Nonces = fixture("v1-nonces.json");
const page1 = fixture("ft-page1.json");

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: async () => "",
  getStacksApiUrl: async () => "",
}));

const requested: string[] = [];
function respond(url: string): unknown {
  const { pathname, searchParams } = new URL(url);
  const base = `/extended/v3/principals/${ADDRESS}`;
  if (pathname === `${base}/balances/stx`) return fixture("stx.json");
  if (pathname === `${base}/nonces`) return fixture("nonces.json");
  if (pathname === `${base}/transactions`) return fixture("transactions.json");
  if (pathname === `${base}/balances/ft`) {
    const cursor = searchParams.get("cursor");
    if (!cursor) return page1;
    if (cursor === page1.cursor.next) return fixture("ft-page2.json");
  }
  throw new Error(`unexpected request ${url}`);
}

beforeEach(() => {
  requested.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      requested.push(url);
      return new Response(JSON.stringify(respond(url)), { status: 200 });
    })
  );
});

const { HiroApiService } = await import("../../src/services/hiro-api.js");
const { getSbtcBalance } = await import("../../src/utils/tokens.js");

describe("Hiro v3 principal endpoints", () => {
  it("maps /balances/stx to the v1 STX balance fields", async () => {
    const stx = await new HiroApiService("mainnet").getStxBalance(ADDRESS);
    const { balance, locked, lock_tx_id, lock_height, burnchain_lock_height, burnchain_unlock_height } =
      v1Balances.stx;
    expect(stx).toEqual({
      balance,
      locked,
      lock_tx_id,
      lock_height,
      burnchain_lock_height,
      burnchain_unlock_height,
    });
  });

  it("follows the FT cursor to the last page and keeps the v1 balances shape", async () => {
    const hiro = new HiroApiService("mainnet");
    const balances = await hiro.getAccountBalances(ADDRESS);

    expect(balances.stx.balance).toBe(v1Balances.stx.balance);
    expect(Object.keys(balances.fungible_tokens).sort()).toEqual(
      Object.keys(v1Balances.fungible_tokens).sort()
    );
    for (const [id, token] of Object.entries(v1Balances.fungible_tokens)) {
      expect(balances.fungible_tokens[id].balance).toBe((token as { balance: string }).balance);
    }

    const ftRequests = requested.filter((u) => u.includes("/balances/ft"));
    expect(ftRequests).toHaveLength(2);
    expect(new URL(ftRequests[1]).searchParams.get("cursor")).toBe(page1.cursor.next);
  });

  it("finds sBTC and token balances on the second FT page", async () => {
    const hiro = new HiroApiService("mainnet");
    expect(await getSbtcBalance(ADDRESS, "mainnet")).toBe(14888n);
    expect(
      await hiro.getTokenBalance(ADDRESS, "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token")
    ).toBe("14888");
    expect(
      await hiro.getTokenBalance(ADDRESS, "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX")
    ).toBe("126000");
    expect(await hiro.getTokenBalance(ADDRESS, "SP000000000000000000002Q6VF78.none")).toBe("0");
    expect(await hiro.getUserTokens(ADDRESS)).toEqual([
      { asset_identifier: "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX", balance: "126000" },
      {
        asset_identifier: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
        balance: "14888",
      },
    ]);
  });

  it("maps /nonces to the v1 nonce fields", async () => {
    const nonces = await new HiroApiService("mainnet").getNonceInfo(ADDRESS);
    expect(nonces).toEqual(v1Nonces);
  });

  it("maps /transactions summaries to the fields get_account_transactions reads", async () => {
    const result = await new HiroApiService("mainnet").getAccountTransactions(ADDRESS, {
      limit: 1,
      offset: 1,
    });
    expect(result).toMatchObject({ limit: 1, offset: 1, total: 20 });
    expect(result.results).toEqual([
      expect.objectContaining({
        tx_id: "0x0d1bfca78363eab3d0a5b3ee0615991d78d51563c092a57d9841b5c6845edc4f",
        tx_type: "contract_call",
        tx_status: "success",
        sender_address: "SP2K00B69Y3X6NYK65T1QWWDYWPR9T79CZ06G5MZ0",
        block_height: 9423165,
        fee_rate: "226",
      }),
    ]);
  });
});
