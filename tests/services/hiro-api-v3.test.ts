import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// HiroApiService resolves its base URL / API key through storage helpers;
// pin them so the mocked fetch below sees deterministic URLs.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: async () => "",
  getStacksApiUrl: async () => "https://api.hiro.so",
}));

import { HiroApiService } from "../../src/services/hiro-api.js";

const PRINCIPAL = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";

// ---------------------------------------------------------------------------
// Recorded v3 responses (captured from the live Hiro API on 2026-12-07 for
// the principal above; the FT list is split across two cursor pages exactly
// as the API paginates it).
// ---------------------------------------------------------------------------

const V3_STX = {
  balance: "49623477",
  available: "49623477",
  locked: null,
  mempool: null,
};

const V3_FT_PAGE_1 = {
  total: 5,
  limit: 2,
  cursor: {
    next: "4666268:SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx",
    previous: null,
    current:
      "10254761984:SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin",
  },
  results: [
    {
      asset_identifier:
        "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin",
      balance: "10254761984",
    },
    {
      asset_identifier: "SP1Y5YSTAHZ88XYK1VPDH24GY0HPX5J4JECTMY4A1.velar-token::velar",
      balance: "3464288668",
    },
  ],
};

const V3_FT_PAGE_2 = {
  total: 5,
  limit: 3,
  cursor: { next: null, previous: "prev", current: "last" },
  results: [
    {
      asset_identifier: "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx",
      balance: "4666268",
    },
    {
      asset_identifier: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc_token",
      balance: "123456",
    },
    {
      asset_identifier: "SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM.token-wstx::wstx",
      balance: "777",
    },
  ],
};

const V3_NFT_PAGE = {
  total: 0,
  limit: 100,
  cursor: { next: null, previous: null, current: null },
  results: [],
};

const V3_NONCES = {
  next_nonce: 765,
  last_confirmed_nonce: 764,
  mempool: { last_nonce: null, pending_nonces: [], missing_nonces: [] },
};

const requestedUrls: string[] = [];

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function installFetchMock() {
  requestedUrls.length = 0;
  global.fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes(`/principals/${PRINCIPAL}/balances/stx`)) {
      return jsonResponse(V3_STX);
    }
    if (url.includes(`/principals/${PRINCIPAL}/balances/ft`)) {
      return jsonResponse(url.includes("cursor=") ? V3_FT_PAGE_2 : V3_FT_PAGE_1);
    }
    if (url.includes(`/principals/${PRINCIPAL}/balances/nft`)) {
      return jsonResponse(V3_NFT_PAGE);
    }
    if (url.includes(`/principals/${PRINCIPAL}/nonces`)) {
      return jsonResponse(V3_NONCES);
    }
    throw new Error(`unexpected URL in test: ${url}`);
  }) as unknown as typeof fetch;
}

describe("HiroApiService v3 principals migration", () => {
  const api = new HiroApiService("mainnet");
  const originalFetch = global.fetch;

  beforeEach(() => {
    installFetchMock();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("maps the v3 STX balance back to the v1 StxBalance shape", async () => {
    const stx = await api.getStxBalance(PRINCIPAL);
    expect(stx.balance).toBe("49623477");
    expect(stx.locked).toBe("0");
    expect(stx.lock_height).toBe(0);
    expect(stx.lock_tx_id).toBe("");
    expect(stx.burnchain_lock_height).toBe(0);
    expect(stx.burnchain_unlock_height).toBe(0);
  });

  it("walks the cursor-paginated v3 FT list to the end in getAccountBalances", async () => {
    const balances = await api.getAccountBalances(PRINCIPAL);
    expect(balances.stx.balance).toBe("49623477");
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(5);
    expect(
      balances.fungible_tokens[
        "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc_token"
      ].balance
    ).toBe("123456");
    expect(
      balances.fungible_tokens[
        "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin"
      ].balance
    ).toBe("10254761984");
    // Two FT pages were actually requested (cursor followed).
    const ftCalls = requestedUrls.filter((u) => u.includes("/balances/ft"));
    expect(ftCalls).toHaveLength(2);
    expect(ftCalls[1]).toContain("cursor=");
  });

  it("keeps the sBTC / token helper values callers rely on", async () => {
    await expect(
      api.getTokenBalance(
        PRINCIPAL,
        "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token"
      )
    ).resolves.toBe("123456");
    const tokens = await api.getUserTokens(PRINCIPAL);
    expect(tokens).toHaveLength(5);
    expect(tokens).toContainEqual({
      asset_identifier: "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx",
      balance: "4666268",
    });
  });

  it("maps the v3 nonce response back to the v1 NonceInfo shape", async () => {
    const nonces = await api.getNonceInfo(PRINCIPAL);
    expect(nonces).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 764,
      possible_next_nonce: 765,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
  });

  it("never calls the retired v1 address endpoints", async () => {
    await api.getAccountBalances(PRINCIPAL);
    await api.getNonceInfo(PRINCIPAL);
    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      expect(url).not.toContain("extended/v1/address");
      expect(url).toContain("/extended/v3/principals/");
    }
  });
});
