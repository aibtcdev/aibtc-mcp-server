import { describe, it, expect, vi, afterEach } from "vitest";
import { HiroApiService } from "../../src/services/hiro-api.js";

const ADDRESS = "SP000000000000000000002Q6VF78";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Recorded v3 responses (shape taken from
 * https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
 * The FT list is split across two cursor pages to exercise pagination.
 */
function installFetchMock() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);

    if (url.includes("/balances/stx")) {
      return jsonResponse({
        balance: "123456789",
        available: "100000000",
        locked: {
          amount: "23456789",
          lock_tx_id: "0xabc123",
          stacks_lock_height: 100,
          burn_lock_height: 200,
          burn_unlock_height: 300,
          pox_version: 4,
        },
        mempool: null,
      });
    }

    if (url.includes("/balances/ft")) {
      if (!url.includes("cursor=")) {
        return jsonResponse({
          limit: 2,
          total: 2,
          cursor: { next: "page-2", previous: null, current: null },
          results: [
            { asset_identifier: "SP1.token::sbtc-token", balance: "111" },
          ],
        });
      }
      return jsonResponse({
        limit: 2,
        total: 2,
        cursor: { next: null, previous: null, current: "page-2" },
        results: [{ asset_identifier: "SP2.pool::zsbtc", balance: "222" }],
      });
    }

    if (url.includes("/nonces")) {
      return jsonResponse({
        next_nonce: 7,
        last_confirmed_nonce: 5,
        mempool: { last_nonce: 9, pending_nonces: [7, 9], missing_nonces: [6, 8] },
      });
    }

    throw new Error(`Unexpected URL in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("HiroApiService v3 principal endpoints", () => {
  it("maps the v3 STX balance onto the v1 StxBalance shape", async () => {
    installFetchMock();
    const api = new HiroApiService("mainnet");

    const balance = await api.getStxBalance(ADDRESS);

    expect(balance.balance).toBe("123456789");
    expect(balance.locked).toBe("23456789");
    expect(balance.lock_tx_id).toBe("0xabc123");
    expect(balance.lock_height).toBe(100);
    expect(balance.burnchain_lock_height).toBe(200);
    expect(balance.burnchain_unlock_height).toBe(300);
  });

  it("follows FT cursor pagination and keeps the fungible_tokens map shape", async () => {
    const fetchMock = installFetchMock();
    const api = new HiroApiService("mainnet");

    const balances = await api.getAccountBalances(ADDRESS);

    expect(balances.stx.balance).toBe("123456789");
    expect(balances.fungible_tokens["SP1.token::sbtc-token"]).toEqual({
      balance: "111",
      total_sent: "0",
      total_received: "0",
    });
    expect(balances.fungible_tokens["SP2.pool::zsbtc"].balance).toBe("222");

    const ftUrls = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/balances/ft"));
    expect(ftUrls).toHaveLength(2);
    expect(ftUrls[1]).toContain("cursor=page-2");
  });

  it("maps the v3 nonce info onto the v1 NonceInfo shape", async () => {
    installFetchMock();
    const api = new HiroApiService("mainnet");

    const nonce = await api.getNonceInfo(ADDRESS);

    expect(nonce).toEqual({
      last_mempool_tx_nonce: 9,
      last_executed_tx_nonce: 5,
      possible_next_nonce: 7,
      detected_missing_nonces: [6, 8],
      detected_mempool_nonces: [7, 9],
    });
  });

  it("never calls a deprecated /extended/v1/address endpoint", async () => {
    const fetchMock = installFetchMock();
    const api = new HiroApiService("mainnet");

    await api.getAccountBalances(ADDRESS);
    await api.getNonceInfo(ADDRESS);

    for (const [input] of fetchMock.mock.calls) {
      expect(String(input)).not.toContain("/extended/v1/address/");
    }
  });
});
