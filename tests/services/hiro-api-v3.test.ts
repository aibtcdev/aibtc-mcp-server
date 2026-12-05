/**
 * Tests for the Hiro v1 address -> v3 principals migration in hiro-api.ts.
 *
 * Every fixture under tests/fixtures/hiro-v3/ was recorded live from
 * https://api.hiro.so on 2026-12-05 for two real mainnet principals:
 *   ADDR_A = SP1AK5ZKGDFAPXDVT6T9HZPW5D2R4DJ6Z40PZ7MKR (FTs over several
 *            cursor pages, hundreds of NFTs, transactions, inbound transfers)
 *   ADDR_B = SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9 (mempool delta on the
 *            STX balance, mempool nonces)
 * The only exception is stx-locked.json: no unlocked/locked address pair was
 * found while recording, so it is stx.json plus a `locked` object built from
 * the documented v3 schema (locked.amount, locked.lock_tx_id,
 * locked.stacks_lock_height, locked.burn_lock_height, locked.burn_unlock_height,
 * locked.pox_version). It is labeled here and in the PR as synthesized.
 *
 * The mock fetch also asserts that no request ever touches a retired
 * /extended/v1/address/ route.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getHiroApi } from "../../src/services/hiro-api.js";

const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../fixtures/hiro-v3"
);
const fixture = (name: string): any =>
  JSON.parse(readFileSync(path.join(FIXTURE_DIR, name), "utf8"));

const ADDR_A = "SP1AK5ZKGDFAPXDVT6T9HZPW5D2R4DJ6Z40PZ7MKR";
const ADDR_B = "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9";

let requestedUrls: string[] = [];

/**
 * Route table: exact path+query matching first, then prefix rules.
 * List endpoints paginate by cursor, so each table maps the cursor value
 * seen in the recorded session to the next recorded page.
 */
function mockHandler(url: string): unknown {
  const u = new URL(url);
  const p = u.pathname;
  const cursor = u.searchParams.get("cursor");

  if (p.includes("/extended/v1/address/")) {
    throw new Error(`retired v1 address endpoint requested: ${url}`);
  }

  // STX balances
  if (p === `/extended/v3/principals/${ADDR_A}/balances/stx`) return fixture("stx.json");
  if (p === `/extended/v3/principals/${ADDR_B}/balances/stx`) return fixture("stx-mempool.json");
  if (p === "/extended/v3/principals/SPLOCKED/balances/stx") return fixture("stx-locked.json");

  // FT pages (recorded at limit=2 for ADDR_A to exercise cursor pagination)
  if (p === `/extended/v3/principals/${ADDR_A}/balances/ft`) {
    if (!cursor) return fixture("ft-page1.json");
    if (cursor === fixture("ft-page1.json").cursor.next) return fixture("ft-page2.json");
    if (cursor === fixture("ft-page2.json").cursor.next) return fixture("ft-page3.json");
    throw new Error(`unexpected ft cursor ${cursor}`);
  }

  // NFT pages (recorded at limit=200 for ADDR_A)
  if (p === `/extended/v3/principals/${ADDR_A}/balances/nft`) {
    if (!cursor) return fixture("nft200-page1.json");
    if (cursor === fixture("nft200-page1.json").cursor.next) return fixture("nft200-page2.json");
    if (cursor === fixture("nft200-page2.json").cursor.next) return fixture("nft200-page3.json");
    throw new Error(`unexpected nft cursor ${cursor}`);
  }

  // Nonces
  if (p === `/extended/v3/principals/${ADDR_A}/nonces`) return fixture("nonces.json");
  if (p === `/extended/v3/principals/${ADDR_B}/nonces`) return fixture("noncesB.json");

  // Principal transactions: two recorded pages, then a terminal stub so a
  // walk that continues past them ends cleanly.
  if (p === `/extended/v3/principals/${ADDR_A}/transactions`) {
    if (!cursor) return fixture("tx-page1.json");
    if (cursor === fixture("tx-page1.json").cursor.next) return fixture("tx-page2.json");
    return { total: 951, limit: 2, cursor: { next: null, previous: null, current: null }, results: [] };
  }

  // Inbound STX transfers: one recorded page, then a terminal stub.
  if (p === `/extended/v3/principals/${ADDR_A}/transfers/stx/inbound`) {
    if (!cursor) return fixture("inbound-page1.json");
    return { total: 301, limit: 2, cursor: { next: null, previous: null, current: null }, results: [] };
  }

  throw new Error(`unexpected URL: ${url}`);
}

beforeEach(() => {
  requestedUrls = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = typeof input === "string" ? input : (input as Request).url;
    requestedUrls.push(url);
    const body = mockHandler(url);
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  // Pass condition 1's spirit, enforced at the HTTP layer too: nothing the
  // client does may touch a retired v1 address route.
  expect(requestedUrls.filter((u) => u.includes("/extended/v1/address/"))).toEqual([]);
});

describe("Hiro v3 principals migration", () => {
  it("maps a v3 STX balance back to the v1 StxBalance shape", async () => {
    const stx = fixture("stx.json");
    const balance = await getHiroApi("mainnet").getStxBalance(ADDR_A);
    expect(balance.balance).toBe(stx.balance);
    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("0x");
    expect(balance.burnchain_lock_height).toBe(0);
    expect(balance.burnchain_unlock_height).toBe(0);
    // v3 removed the lifetime counters; the client zero-fills them.
    expect(balance.total_sent).toBe("0");
    expect(balance.total_received).toBe("0");
  });

  it("maps the v3 locked object back to the flat v1 lock fields", async () => {
    const lockedFixture = fixture("stx-locked.json");
    const balance = await getHiroApi("mainnet").getStxBalance("SPLOCKED");
    expect(balance.balance).toBe(lockedFixture.balance);
    expect(balance.locked).toBe(lockedFixture.locked.amount);
    expect(balance.lock_height).toBe(lockedFixture.locked.stacks_lock_height);
    expect(balance.lock_tx_id).toBe(lockedFixture.locked.lock_tx_id);
    expect(balance.burnchain_lock_height).toBe(lockedFixture.locked.burn_lock_height);
    expect(balance.burnchain_unlock_height).toBe(lockedFixture.locked.burn_unlock_height);
  });

  it("rebuilds v1 account balances from stx + paginated ft + paginated nft", async () => {
    const balances = await getHiroApi("mainnet").getAccountBalances(ADDR_A);

    // STX comes from the recorded stx fixture.
    expect(balances.stx.balance).toBe(fixture("stx.json").balance);

    // FT: three recorded cursor pages (limit=2) must all be walked.
    const ftPages = [fixture("ft-page1.json"), fixture("ft-page2.json"), fixture("ft-page3.json")];
    const expectedFt = new Map<string, string>();
    for (const page of ftPages) {
      for (const row of page.results) expectedFt.set(row.asset_identifier, row.balance);
    }
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(expectedFt.size);
    for (const [asset, balance] of expectedFt) {
      expect(balances.fungible_tokens[asset]?.balance).toBe(balance);
      expect(balances.fungible_tokens[asset]?.total_sent).toBe("0");
    }

    // NFT: one entry per owned instance, counted per collection.
    const nftPages = [fixture("nft200-page1.json"), fixture("nft200-page2.json"), fixture("nft200-page3.json")];
    const expectedCounts = new Map<string, number>();
    for (const page of nftPages) {
      for (const row of page.results) {
        expectedCounts.set(row.asset_identifier, (expectedCounts.get(row.asset_identifier) ?? 0) + 1);
      }
    }
    expect(Object.keys(balances.non_fungible_tokens)).toHaveLength(expectedCounts.size);
    for (const [asset, count] of expectedCounts) {
      expect(balances.non_fungible_tokens[asset]?.count).toBe(count);
    }

    // The FT walk really paginated: three ft requests with the recorded cursors.
    const ftCalls = requestedUrls.filter((u) => u.includes("/balances/ft"));
    expect(ftCalls).toHaveLength(3);
    expect(ftCalls[1]).toContain(`cursor=${encodeURIComponent(ftPages[0].cursor.next)}`);
    expect(ftCalls[2]).toContain(`cursor=${encodeURIComponent(ftPages[1].cursor.next)}`);
  });

  it("keeps getTokenBalance and getUserTokens working on the v3-backed balances", async () => {
    const api = getHiroApi("mainnet");
    const ftPage1 = fixture("ft-page1.json");
    const first = ftPage1.results[0];
    const contractId = first.asset_identifier.split("::")[0];
    expect(await api.getTokenBalance(ADDR_A, contractId)).toBe(first.balance);
    expect(await api.getTokenBalance(ADDR_A, "SP0000000000000000000000000000.nope")).toBe("0");

    const tokens = await api.getUserTokens(ADDR_A);
    const ftPages = [fixture("ft-page1.json"), fixture("ft-page2.json"), fixture("ft-page3.json")];
    expect(tokens).toHaveLength(ftPages.reduce((n, p) => n + p.results.length, 0));
  });

  it("maps v3 nonces back to the v1 NonceInfo shape", async () => {
    const a = await getHiroApi("mainnet").getNonceInfo(ADDR_A);
    const fixtureA = fixture("nonces.json");
    expect(a.possible_next_nonce).toBe(fixtureA.next_nonce);
    expect(a.last_executed_tx_nonce).toBe(fixtureA.last_confirmed_nonce);
    expect(a.last_mempool_tx_nonce).toBeNull();
    expect(a.detected_missing_nonces).toEqual([]);
    expect(a.detected_mempool_nonces).toEqual([]);

    const b = await getHiroApi("mainnet").getNonceInfo(ADDR_B);
    const fixtureB = fixture("noncesB.json");
    expect(b.possible_next_nonce).toBe(fixtureB.next_nonce);
    expect(b.last_mempool_tx_nonce).toBe(fixtureB.mempool.last_nonce);
    expect(b.detected_mempool_nonces).toEqual(fixtureB.mempool.pending_nonces);
  });

  it("maps principal transactions and honors limit and offset client-side", async () => {
    const page1 = fixture("tx-page1.json");
    const page2 = fixture("tx-page2.json");
    const all = [...page1.results, ...page2.results];

    const res = await getHiroApi("mainnet").getAccountTransactions(ADDR_A, { limit: 3, offset: 1 });
    expect(res.total).toBe(page1.total);
    expect(res.limit).toBe(3);
    expect(res.offset).toBe(1);
    expect(res.results).toHaveLength(3);

    // offset=1 skips the first recorded transaction.
    expect(res.results[0].tx_id).toBe(all[1].transaction.tx_id);
    expect(res.results[1].tx_id).toBe(all[2].transaction.tx_id);
    expect(res.results[2].tx_id).toBe(all[3].transaction.tx_id);

    // Field mapping onto the v1 Transaction shape.
    const first = res.results[0];
    const src = all[1].transaction;
    expect(first.nonce).toBe(src.sender.nonce);
    expect(first.sender_address).toBe(src.sender.address);
    expect(first.fee_rate).toBe(src.fee_rate);
    expect(first.tx_status).toBe(src.status);
    expect(first.tx_type).toBe(src.type);
    expect(first.block_height).toBe(src.block.height);
    expect(first.block_hash).toBe(src.block.hash);
    expect(first.receipt_time).toBe(src.block.time);
    expect(first.receipt_time_iso).toBe(src.block.time_iso);
    expect(first.burn_block_time).toBe(src.bitcoin_block.time);
    expect(first.sponsored).toBe(false);
    expect(first.canonical).toBe(true);
  });

  it("filters principal transactions by type client-side", async () => {
    const page1 = fixture("tx-page1.json");
    const wanted = page1.results
      .map((r: any) => r.transaction.type)
      .find((t: string, i: number, arr: string[]) => arr.indexOf(t) === i);

    const res = await getHiroApi("mainnet").getAccountTransactions(ADDR_A, {
      limit: 5,
      type: [wanted],
    });
    expect(res.results.length).toBeGreaterThan(0);
    for (const tx of res.results) {
      expect(tx.tx_type).toBe(wanted);
    }
  });

  it("rewraps v3 inbound STX transfers in the v1 stx_inbound envelope", async () => {
    const page1 = fixture("inbound-page1.json");
    const res: any = await getHiroApi("mainnet").getStackerInfo(ADDR_A);
    expect(res.total).toBe(page1.total);
    expect(res.offset).toBe(0);
    expect(res.results).toHaveLength(page1.results.length);
    expect(res.results[0]).toEqual({
      sender: page1.results[0].sender,
      amount: page1.results[0].amount,
      memo: page1.results[0].memo,
      tx_id: page1.results[0].transaction.tx_id,
      block_height: page1.results[0].block.height,
    });
  });
});
