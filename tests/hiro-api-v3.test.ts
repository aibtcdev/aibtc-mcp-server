import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getHiroApi } from "../src/services/hiro-api.js";

/**
 * Hiro v1 -> v3 principal migration tests.
 *
 * Fixtures are real responses recorded from api.hiro.so on 2026-12-04 for
 * principal SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22 (the Juice deployer,
 * chosen because it holds STX, 35 FTs across pages, NFTs and 15k+ txs).
 * The FT/NFT stubs serve two recorded pages and then a terminal empty
 * page, so the assertions below only check values from the recorded pages
 * while still proving cursor pagination is followed.
 */

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "hiro-v3"
);

const load = (name: string) =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), "utf8"));

const FT_PAGE_1 = load("v3-balances-ft-page1.json");
const FT_PAGE_2 = load("v3-balances-ft-page2.json");
const NFT_PAGE_1 = load("v3-balances-nft-page1.json");
const NFT_PAGE_2 = load("v3-balances-nft-page2.json");

const terminalPage = (total: number) => ({
  total,
  limit: 2,
  cursor: { next: null, previous: null, current: null },
  results: [],
});

const requestedUrls: string[] = [];

function stubFetch() {
  return vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input);
      requestedUrls.push(url);
      const u = new URL(url);
      const cursor = u.searchParams.get("cursor");
      let data: unknown;
      if (url.includes("/balances/stx")) {
        data = load("v3-balances-stx.json");
      } else if (url.includes("/balances/ft")) {
        data =
          cursor === null
            ? FT_PAGE_1
            : cursor === FT_PAGE_1.cursor.next
              ? FT_PAGE_2
              : terminalPage(FT_PAGE_2.total);
      } else if (url.includes("/balances/nft")) {
        data =
          cursor === null
            ? NFT_PAGE_1
            : cursor === NFT_PAGE_1.cursor.next
              ? NFT_PAGE_2
              : terminalPage(NFT_PAGE_2.total);
      } else if (url.includes("/nonces")) {
        data = load("v3-nonces.json");
      } else if (url.includes("/transactions")) {
        data = load("v3-transactions-page1.json");
      } else if (url.includes("/transfers/stx/inbound")) {
        data = load("v3-transfers-stx-inbound-page1.json");
      } else {
        throw new Error(`unexpected Hiro URL in test: ${url}`);
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => data,
        text: async () => JSON.stringify(data),
      };
    })
  );
}

describe("Hiro v3 principal migration", () => {
  beforeEach(() => {
    requestedUrls.length = 0;
    stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const ADDRESS = "SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22";

  it("never calls a v1 address endpoint", async () => {
    const hiro = getHiroApi("mainnet");
    await hiro.getStxBalance(ADDRESS);
    await hiro.getAccountBalances(ADDRESS);
    await hiro.getNonceInfo(ADDRESS);
    await hiro.getAccountTransactions(ADDRESS, { limit: 2 });
    await hiro.getStackerInfo(ADDRESS);
    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      expect(url).not.toContain("extended/v1/address");
      expect(url).toContain("/extended/v3/principals/");
    }
  });

  it("maps a recorded v3 STX balance onto the v1 shape", async () => {
    const stx = await getHiroApi("mainnet").getStxBalance(ADDRESS);
    expect(stx.balance).toBe("2830143103");
    expect(stx.locked).toBe("381536677");
    expect(stx.lock_tx_id).toBe(
      "0xbfe979c3d30f6fb6d758d1d66b4bb752ee2bf20b879332389a583aff6a0af604"
    );
    expect(stx.lock_height).toBe(8733875);
    expect(stx.burnchain_lock_height).toBe(961889);
    expect(stx.burnchain_unlock_height).toBe(1163750);
  });

  it("rebuilds account balances from v3, following the FT cursor", async () => {
    const balances = await getHiroApi("mainnet").getAccountBalances(ADDRESS);
    expect(balances.stx.balance).toBe("2830143103");
    // Page 1 token…
    expect(
      balances.fungible_tokens[
        "SP4M2C88EE8RQZPYTC4PZ88CE16YGP825EYF6KBQ.stacks-rock::rock"
      ].balance
    ).toBe("615988136766829");
    // …and a page 2 token, proving the cursor was followed.
    expect(
      balances.fungible_tokens[
        "SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.b-faktory::B"
      ].balance
    ).toBe("38663948305718");
    expect(Object.keys(balances.fungible_tokens).length).toBe(4);
    // NFT instances aggregate into per-collection counts.
    expect(
      balances.non_fungible_tokens[
        "SP16SRR777TVB1WS5XSS9QT3YEZEC9JQFKYZENRAJ.bitcoin-pepe::bitcoin-pepe"
      ].count
    ).toBe(1);
    expect(
      balances.non_fungible_tokens[
        "SP3JNSEXAZP4BDSHV0DN3M8R3P0MY0EEBQQZX743X.xtrata-v3-2-3::xtrata-inscription"
      ].count
    ).toBe(3);
  });

  it("maps recorded v3 nonces onto the v1 shape", async () => {
    const nonces = await getHiroApi("mainnet").getNonceInfo(ADDRESS);
    expect(nonces.possible_next_nonce).toBe(11434);
    expect(nonces.last_executed_tx_nonce).toBe(11433);
    expect(nonces.last_mempool_tx_nonce).toBeNull();
    expect(nonces.detected_mempool_nonces).toEqual([]);
    expect(nonces.detected_missing_nonces).toEqual([]);
  });

  it("maps recorded v3 principal transactions onto the v1 shape", async () => {
    const page = await getHiroApi("mainnet").getAccountTransactions(ADDRESS, {
      limit: 2,
    });
    expect(page.total).toBe(15031);
    expect(page.results).toHaveLength(2);
    const [first] = page.results;
    expect(first.tx_id).toBe(
      "0x8661c4e81a54a91dbdf8299eefea3c8c1c404b326dc12ab9ac0cdbfd0dab5cc9"
    );
    expect(first.tx_type).toBe("contract_call");
    expect(first.tx_status).toBe("success");
    expect(first.sender_address).toBe(ADDRESS);
    expect(first.nonce).toBe(11433);
    expect(first.fee_rate).toBe("30000");
    expect(first.block_height).toBe(9646698);
    expect(first.sponsored).toBe(false);
  });

  it("reads STX inbound transfers from the v3 transfers feed", async () => {
    const inbound = (await getHiroApi("mainnet").getStackerInfo(
      ADDRESS
    )) as { total: number; results: Array<{ amount: string }> };
    expect(inbound.total).toBe(3160);
    expect(inbound.results[0].amount).toBe("199600");
  });
});
