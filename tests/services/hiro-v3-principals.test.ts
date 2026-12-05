import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HiroApiService } from "../../src/services/hiro-api.js";

// Recorded live from https://api.hiro.so/extended/v3/principals/ on
// 2026-12-05 for the Bitflow deployer principal below (an active
// mainnet account holding 25 fungible tokens, so the FT list really
// does span two cursor pages at limit=20).
const PRINCIPAL = "SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD";

const loadFixture = (name: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../fixtures/hiro-v3/${name}`, import.meta.url)),
      "utf8"
    )
  ) as Record<string, unknown>;

const stxBalance = loadFixture("stx-balance.json");
const ftPage1 = loadFixture("ft-balances-page1.json");
const ftPage2 = loadFixture("ft-balances-page2.json");
const nftBalances = loadFixture("nft-balances.json");
const nonces = loadFixture("nonces.json");
const transactions = loadFixture("transactions.json");
const stxInbound = loadFixture("stx-inbound.json");

const requestedUrls: string[] = [];

const jsonResponse = (body: Record<string, unknown>) =>
  ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => JSON.parse(JSON.stringify(body)) as unknown,
    text: async () => JSON.stringify(body),
  }) as Response;

beforeEach(() => {
  requestedUrls.length = 0;
  const page1Next = (ftPage1.cursor as { next: string }).next;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/balances/stx")) return jsonResponse(stxBalance);
      if (url.includes("/balances/ft")) {
        return jsonResponse(url.includes(encodeURIComponent(page1Next)) || url.includes(page1Next) ? ftPage2 : ftPage1);
      }
      if (url.includes("/balances/nft")) return jsonResponse(nftBalances);
      if (url.includes("/nonces")) return jsonResponse(nonces);
      if (url.includes("/transactions")) return jsonResponse(transactions);
      if (url.includes("/transfers/stx/inbound")) return jsonResponse(stxInbound);
      throw new Error(`unexpected fetch in test: ${url}`);
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("HiroApiService on v3 principal endpoints", () => {
  const api = new HiroApiService("mainnet");

  it("maps the recorded v3 STX balance back to the v1 shape", async () => {
    const stx = await api.getStxBalance(PRINCIPAL);
    expect(stx.balance).toBe("8699307");
    // The recording has nothing locked and nothing pending.
    expect(stx.locked).toBe("0");
    expect(stx.lock_tx_id).toBe("");
    expect(stx.lock_height).toBe(0);
    expect(stx.burnchain_lock_height).toBe(0);
    expect(stx.burnchain_unlock_height).toBe(0);
  });

  it("composes account balances across both recorded FT pages", async () => {
    const balances = await api.getAccountBalances(PRINCIPAL);
    expect(balances.stx.balance).toBe("8699307");
    // 25 tokens over two pages (20 + 5 in the recordings).
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(25);
    // A page-1 token and a page-2 token, with their recorded balances.
    expect(
      balances.fungible_tokens[
        "SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC"
      ].balance
    ).toBe("270000000");
    expect(
      balances.fungible_tokens[
        "SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD.dlmm-pool-stbtc-sbtc-v-1-bps-1::pool-token"
      ].balance
    ).toBe("1414627");
    // NFT instances are counted per collection: 20 recorded instances.
    const nftCounts = Object.values(balances.non_fungible_tokens).reduce(
      (sum, entry) => sum + entry.count,
      0
    );
    expect(nftCounts).toBe(20);
  });

  it("serves the token balance helper from the second FT page", async () => {
    const balance = await api.getTokenBalance(
      PRINCIPAL,
      "SM1FKXGNZJWSTWDWXQZJNF7B5TV5ZB235JTCXYXKD.dlmm-pool-stbtc-sbtc-v-1-bps-1"
    );
    expect(balance).toBe("1414627");
  });

  it("maps the recorded v3 nonces back to the v1 shape", async () => {
    const info = await api.getNonceInfo(PRINCIPAL);
    expect(info.possible_next_nonce).toBe(103);
    expect(info.last_executed_tx_nonce).toBe(102);
    expect(info.last_mempool_tx_nonce).toBeNull();
    expect(info.detected_mempool_nonces).toEqual([]);
    expect(info.detected_missing_nonces).toEqual([]);
  });

  it("maps recorded v3 principal transactions back to the v1 shape", async () => {
    const page = await api.getAccountTransactions(PRINCIPAL, { limit: 3 });
    expect(page.total).toBe(123);
    expect(page.limit).toBe(3);
    expect(page.offset).toBe(0);
    expect(page.results).toHaveLength(3);
    const first = page.results[0];
    expect(first.tx_id).toBe(
      "0xe89d30509bd121a9fb666a1b7e11ac68d5c238202c8de7774362fae3ded798a3"
    );
    expect(first.tx_type).toBe("contract_call");
    expect(first.tx_status).toBe("success");
    expect(first.sender_address).toBe(PRINCIPAL);
    expect(first.nonce).toBe(102);
    expect(first.fee_rate).toBe("50000");
    expect(first.block_height).toBe(9651845);
    expect(first.burn_block_time).toBe(1796439375);
    expect(first.sponsored).toBe(false);
  });

  it("reads inbound STX transfers from the v3 transfers endpoint", async () => {
    const inbound = (await api.getStackerInfo(PRINCIPAL)) as {
      results: Array<{ sender: string; amount: string }>;
    };
    expect(inbound.results[0].sender).toBe(
      "SPQC38PW542EQJ5M11CR25P7BS1CA6QT4TBXGB3M"
    );
    expect(inbound.results[0].amount).toBe("10000000");
  });

  it("never calls a v1 address endpoint", async () => {
    await api.getAccountBalances(PRINCIPAL);
    await api.getNonceInfo(PRINCIPAL);
    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      expect(url).not.toContain("extended/v1/address");
      expect(url).toContain("/extended/v3/principals/");
    }
  });
});
