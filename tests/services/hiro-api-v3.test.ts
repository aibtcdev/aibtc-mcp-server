import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HiroApiService } from "../../src/services/hiro-api.js";

/**
 * Hiro v1 -> v3 migration tests.
 *
 * Every response below is a verbatim recording from the live Hiro v3 API
 * (api.hiro.so, 2026-12-04, mainnet), stored in tests/fixtures/hiro-v3/.
 * The tests feed those recordings through `HiroApiService` (global fetch is
 * stubbed) and check the values callers get — the pass condition from the
 * bounty is that tool outputs keep their current shape.
 *
 * Migration guide: https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration
 */

const fixturesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "hiro-v3"
);

function load(name: string): unknown {
  return JSON.parse(readFileSync(join(fixturesDir, name), "utf8"));
}

// Principals the fixtures were recorded for.
const LOCKED_PRINCIPAL = "SP2V64EB40ZBQBV55A294ABWM53G4T5S9PKKPYGKV";
const ACTIVE_PRINCIPAL = "SP3XXK8BG5X7CRH7W07RRJK3JZJXJ799WX3Y0SMCR";
const FT_PRINCIPAL = "SPZ09C10S5TKP22VZ8H42M41QBWN3S236XD8Y6A7";

const V1_MARKER = "extended/v1" + "/address";

describe("hiro-api v3 migration", () => {
  const requested: string[] = [];

  beforeEach(() => {
    requested.length = 0;
    const ftPage1 = load("v3-ft-page1.json") as {
      cursor: { next: string };
    };
    const ftPage2 = load("v3-ft-page2.json") as {
      cursor: { next: string };
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = String(input);
        requested.push(url);
        const u = new URL(url);
        const path = u.pathname;
        let data: unknown;

        if (path.includes("/balances/stx")) {
          if (url.includes(LOCKED_PRINCIPAL)) data = load("v3-stx-locked.json");
          else if (url.includes(ACTIVE_PRINCIPAL)) data = load("v3-stx-mempool.json");
          else if (url.includes(FT_PRINCIPAL)) data = load("v3-stx-ft-principal.json");
        } else if (path.includes("/balances/ft")) {
          const cursor = u.searchParams.get("cursor");
          if (!cursor) {
            data = url.includes(ACTIVE_PRINCIPAL)
              ? load("v3-ft-empty.json")
              : load("v3-ft-page1.json");
          } else if (cursor === ftPage1.cursor.next) {
            data = load("v3-ft-page2.json");
          } else if (cursor === ftPage2.cursor.next) {
            data = load("v3-ft-page3.json");
          }
        } else if (path.includes("/balances/nft")) {
          if (url.includes(ACTIVE_PRINCIPAL)) data = load("v3-nft-page1.json");
          else if (url.includes(FT_PRINCIPAL))
            data = load("v3-nft-ft-principal.json");
        } else if (path.includes("/nonces")) {
          data = load("v3-nonces.json");
        } else if (path.includes("/transactions")) {
          data = load("v3-transactions-page1.json");
        } else if (path.includes("/transfers/stx/inbound")) {
          data = load("v3-stx-inbound-page1.json");
        }

        if (data === undefined) {
          throw new Error(`unexpected fetch in test stub: ${url}`);
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => data,
          text: async () => JSON.stringify(data),
        };
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never requests a v1 address endpoint", async () => {
    const api = new HiroApiService("mainnet");
    await api.getStxBalance(ACTIVE_PRINCIPAL);
    await api.getAccountBalances(FT_PRINCIPAL);
    await api.getAccountTransactions(ACTIVE_PRINCIPAL, { limit: 2 });
    await api.getNonceInfo(ACTIVE_PRINCIPAL);
    await api.getStackerInfo(ACTIVE_PRINCIPAL);
    expect(requested.length).toBeGreaterThan(0);
    for (const url of requested) {
      expect(url).toContain("/extended/v3/principals/");
      expect(url).not.toContain(V1_MARKER);
    }
  });

  it("getStxBalance maps a locked v3 balance onto the old shape", async () => {
    const api = new HiroApiService("mainnet");
    const balance = await api.getStxBalance(LOCKED_PRINCIPAL);
    expect(balance.balance).toBe("2784329178");
    expect(balance.locked).toBe("2780000000");
    expect(balance.lock_height).toBe(9002885);
    expect(balance.lock_tx_id).toBe(
      "0x7dd6505fcfca6a539d731070f9e5b657bfbdf00f1e4ec9df9085b9aaf317353f"
    );
    expect(balance.burnchain_lock_height).toBe(967277);
    expect(balance.burnchain_unlock_height).toBe(1170050);
    // v3 dropped the total_sent / total_received counters: they must not
    // be faked as zero.
    expect(balance).not.toHaveProperty("total_sent");
    expect(balance).not.toHaveProperty("total_received");
  });

  it("getStxBalance maps an unlocked v3 balance with mempool activity", async () => {
    const api = new HiroApiService("mainnet");
    const balance = await api.getStxBalance(ACTIVE_PRINCIPAL);
    expect(balance.balance).toBe("194853421");
    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("");
  });

  it("getAccountBalances follows the FT cursor to the last page", async () => {
    const api = new HiroApiService("mainnet");
    const balances = await api.getAccountBalances(FT_PRINCIPAL);

    expect(balances.stx.balance).toBe("21598158533");
    expect(balances.stx.locked).toBe("0");

    // All 5 FTs assembled from 3 recorded pages (2 + 2 + 1).
    const ft = balances.fungible_tokens;
    expect(Object.keys(ft)).toHaveLength(5);
    expect(ft["SP1A27KFY4XERQCCRCARCYD1CC5N7M6688BSYADJ7.zest-token::zest"].balance).toBe(
      "68529717660"
    );
    expect(ft["SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx::usdcx-token"].balance).toBe(
      "1427543392"
    );
    expect(ft["SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token"].balance).toBe(
      "35764007"
    );
    expect(ft["SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx"].balance).toBe(
      "8403137"
    );
    expect(ft["SP14NS8MVBRHXMM96BQY0727AJ59SWPV7RMHC0NCG.pontis-bridge-pBTC::bridge-token"].balance).toBe(
      "1"
    );

    // v3 returns one NFT row per owned instance; the recorded page holds
    // 10 instances of the same DLMM pool-token asset.
    const nft = balances.non_fungible_tokens;
    expect(Object.keys(nft)).toHaveLength(1);
    expect(
      nft["SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD.dlmm-pool-sbtc-usdcx-v-1-bps-10::pool-token-id"]
        .count
    ).toBe(10);
  });

  it("getAccountBalances aggregates one NFT instance per asset", async () => {
    const api = new HiroApiService("mainnet");
    const balances = await api.getAccountBalances(ACTIVE_PRINCIPAL);
    expect(balances.stx.balance).toBe("194853421");
    expect(balances.fungible_tokens).toEqual({});
    expect(
      balances.non_fungible_tokens[
        "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.ALEX-voucher::ALEX-voucher"
      ].count
    ).toBe(1);
  });

  it("getTokenBalance and getUserTokens keep returning the same values", async () => {
    const api = new HiroApiService("mainnet");
    expect(
      await api.getTokenBalance(
        FT_PRINCIPAL,
        "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token"
      )
    ).toBe("35764007");
    expect(await api.getTokenBalance(FT_PRINCIPAL, "SP999.does-not-exist")).toBe("0");

    const tokens = await api.getUserTokens(FT_PRINCIPAL);
    expect(tokens).toHaveLength(5);
    expect(tokens.map((t) => t.asset_identifier).sort()).toEqual(
      Object.keys((await api.getAccountBalances(FT_PRINCIPAL)).fungible_tokens).sort()
    );
  });

  it("getNonceInfo maps the v3 nonce fields onto the old names", async () => {
    const api = new HiroApiService("mainnet");
    const nonces = await api.getNonceInfo(ACTIVE_PRINCIPAL);
    expect(nonces.possible_next_nonce).toBe(3764091);
    expect(nonces.last_executed_tx_nonce).toBe(3764089);
    expect(nonces.last_mempool_tx_nonce).toBe(3764090);
    expect(nonces.detected_missing_nonces).toEqual([]);
    expect(nonces.detected_mempool_nonces).toEqual([]);
  });

  it("getAccountTransactions maps v3 summaries onto the old shape", async () => {
    const api = new HiroApiService("mainnet");
    const page = await api.getAccountTransactions(ACTIVE_PRINCIPAL, { limit: 2 });
    expect(page.total).toBe(7534614);
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.results).toHaveLength(2);

    const [first, second] = page.results;
    expect(first.tx_id).toBe(
      "0xa04ba5ea5e68b5542a89f2748a24a49420175e2000e5080a852a4783cd9ef5cf"
    );
    expect(first.tx_type).toBe("token_transfer");
    expect(first.tx_status).toBe("success");
    expect(first.sender_address).toBe("SP3SBQ9PZEMBNBAWTR7FRPE3XK0EFW9JWVX4G80S2");
    expect(first.nonce).toBe(3770499);
    expect(first.fee_rate).toBe("180");
    expect(first.block_height).toBe(9648636);
    expect(first.sponsored).toBe(false);

    expect(second.tx_id).toBe(
      "0xe60a5a5856b09ed4b6a3a39788ec3e062e68c2532067804d1c7e531333050ed7"
    );
    expect(second.sender_address).toBe(ACTIVE_PRINCIPAL);
  });

  it("getAccountTransactions honours offset by walking the cursor", async () => {
    const api = new HiroApiService("mainnet");
    const page = await api.getAccountTransactions(ACTIVE_PRINCIPAL, {
      limit: 1,
      offset: 1,
    });
    expect(page.results).toHaveLength(1);
    expect(page.results[0].tx_id).toBe(
      "0xe60a5a5856b09ed4b6a3a39788ec3e062e68c2532067804d1c7e531333050ed7"
    );
    expect(page.offset).toBe(1);
  });

  it("getStackerInfo reads inbound STX transfers from the v3 feed", async () => {
    const api = new HiroApiService("mainnet");
    const info = (await api.getStackerInfo(ACTIVE_PRINCIPAL)) as {
      total: number;
      results: Array<{
        sender: string;
        recipient: string;
        amount: string;
        transaction: { tx_id: string };
      }>;
    };
    expect(info.total).toBe(3770523);
    expect(info.results).toHaveLength(2);
    expect(info.results[0].sender).toBe("SP3SBQ9PZEMBNBAWTR7FRPE3XK0EFW9JWVX4G80S2");
    expect(info.results[0].recipient).toBe(ACTIVE_PRINCIPAL);
    expect(info.results[0].amount).toBe("1");
    expect(info.results[0].transaction.tx_id).toBe(
      "0xa04ba5ea5e68b5542a89f2748a24a49420175e2000e5080a852a4783cd9ef5cf"
    );
  });
});
