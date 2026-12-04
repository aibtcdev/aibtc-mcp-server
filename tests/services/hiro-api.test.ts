import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mocks — set up before importing the module under test
// ---------------------------------------------------------------------------
const { mockFetch } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
}));

vi.stubGlobal("fetch", mockFetch);

// Keep the service off the local app config: no API key and no custom
// Stacks API URL, so requests go to the default Hiro base URL.
vi.mock("../../src/utils/storage.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/utils/storage.js")>();
  return {
    ...original,
    getHiroApiKey: async () => "",
    getStacksApiUrl: async () => "",
  };
});

import { HiroApiService } from "../../src/services/hiro-api.js";

// ---------------------------------------------------------------------------
// Recorded v3 responses
//
// These are the wire shapes the Hiro v3 principals endpoints return,
// recorded per the v1-to-v3 migration guide:
// https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration
// ---------------------------------------------------------------------------

const ADDRESS = "SP2PBP2HFCY1HQ6HF0HETJ2R504Y9VTCEYGR67WN9";
const SBTC_CONTRACT =
  "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const SBTC_ASSET = `${SBTC_CONTRACT}::sbtc`;

// GET /extended/v3/principals/{principal}/balances/stx
const V3_STX_BALANCE = {
  balance: "1005000",
  available: "905000",
  locked: {
    amount: "100000",
    lock_tx_id:
      "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    stacks_lock_height: 150000,
    burn_lock_height: 860000,
    burn_unlock_height: 866000,
    pox_version: 5,
  },
  mempool: {
    estimated_balance: "900000",
    inbound: "0",
    outbound: "5000",
  },
};

const V3_STX_BALANCE_UNLOCKED = {
  balance: "42000",
  available: "42000",
  locked: null,
  mempool: null,
};

// GET /extended/v3/principals/{principal}/balances/ft — two pages.
// The sBTC entry only appears on the second page, so a caller that
// stops after page one would report a zero sBTC balance.
const V3_FT_PAGE_1 = {
  limit: 2,
  total: 3,
  cursor: { next: "ft-page-2", previous: null, current: null },
  results: [
    {
      asset_identifier: `${ADDRESS}.token-one::one`,
      balance: "777",
    },
    {
      asset_identifier: "SP000000000000000000002Q6VF78.some-token::some",
      balance: "5",
    },
  ],
};

const V3_FT_PAGE_2 = {
  limit: 2,
  total: 3,
  cursor: { next: null, previous: "ft-page-1", current: "ft-page-2" },
  results: [{ asset_identifier: SBTC_ASSET, balance: "250000" }],
};

// GET /extended/v3/principals/{principal}/balances/nft — one entry per
// token instance: two of one collection, one of another.
const V3_NFT_PAGE = {
  limit: 100,
  total: 3,
  cursor: { next: null, previous: null, current: null },
  results: [
    {
      asset_identifier: "SP000000000000000000002Q6VF78.art::art",
      value: { hex: "0x0100000000000000000000000000000001", repr: "u1" },
    },
    {
      asset_identifier: "SP000000000000000000002Q6VF78.art::art",
      value: { hex: "0x0100000000000000000000000000000002", repr: "u2" },
    },
    {
      asset_identifier: "SP000000000000000000002Q6VF78.other::other",
      value: { hex: "0x0100000000000000000000000000000009", repr: "u9" },
    },
  ],
};

// GET /extended/v3/principals/{principal}/nonces
const V3_NONCES = {
  next_nonce: 42,
  last_confirmed_nonce: 40,
  mempool: {
    last_nonce: 41,
    pending_nonces: [41],
    missing_nonces: [],
  },
};

const V3_NONCES_NO_MEMPOOL = {
  next_nonce: 7,
  last_confirmed_nonce: 6,
  mempool: null,
};

// ---------------------------------------------------------------------------
// Fetch routing
// ---------------------------------------------------------------------------

let stxFixture: unknown = V3_STX_BALANCE;
let noncesFixture: unknown = V3_NONCES;

function makeOkResponse(data: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function routeFetch(rawUrl: string) {
  const url = new URL(rawUrl);
  const path = url.pathname;
  if (path.endsWith("/balances/stx")) return makeOkResponse(stxFixture);
  if (path.endsWith("/balances/ft")) {
    return makeOkResponse(
      url.searchParams.get("cursor") === "ft-page-2"
        ? V3_FT_PAGE_2
        : V3_FT_PAGE_1
    );
  }
  if (path.endsWith("/balances/nft")) return makeOkResponse(V3_NFT_PAGE);
  if (path.endsWith("/nonces")) return makeOkResponse(noncesFixture);
  throw new Error(`Unexpected fetch in test: ${rawUrl}`);
}

function calledPaths(): string[] {
  return mockFetch.mock.calls.map((call) => new URL(call[0] as string).pathname);
}

function makeService(): HiroApiService {
  return new HiroApiService("mainnet");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("hiro-api v3 principals migration", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    stxFixture = V3_STX_BALANCE;
    noncesFixture = V3_NONCES;
    mockFetch.mockImplementation(async (url: string) => routeFetch(url));
  });

  it("getStxBalance maps the v3 stx response onto the old shape", async () => {
    const balance = await makeService().getStxBalance(ADDRESS);

    expect(balance).toEqual({
      balance: "1005000",
      total_sent: "0",
      total_received: "0",
      locked: "100000",
      lock_height: 150000,
      lock_tx_id:
        "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
      burnchain_lock_height: 860000,
      burnchain_unlock_height: 866000,
    });
    expect(calledPaths()).toEqual([
      `/extended/v3/principals/${ADDRESS}/balances/stx`,
    ]);
  });

  it("getStxBalance reports zeros when v3 has no lock entry", async () => {
    stxFixture = V3_STX_BALANCE_UNLOCKED;

    const balance = await makeService().getStxBalance(ADDRESS);

    expect(balance.balance).toBe("42000");
    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("");
    expect(balance.burnchain_lock_height).toBe(0);
    expect(balance.burnchain_unlock_height).toBe(0);
  });

  it("getAccountBalances merges every FT page and counts NFT instances", async () => {
    const balances = await makeService().getAccountBalances(ADDRESS);

    expect(balances.stx.balance).toBe("1005000");
    expect(balances.stx.locked).toBe("100000");

    // All three tokens across both pages are present, keyed by asset id.
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(3);
    expect(balances.fungible_tokens[`${ADDRESS}.token-one::one`].balance).toBe(
      "777"
    );
    // sBTC only exists on page two of the recorded FT response.
    expect(balances.fungible_tokens[SBTC_ASSET].balance).toBe("250000");

    // The FT endpoint was walked to the end of its cursor chain.
    const ftCalls = mockFetch.mock.calls.filter((call) =>
      (call[0] as string).includes("/balances/ft")
    );
    expect(ftCalls).toHaveLength(2);
    expect(ftCalls[1][0] as string).toContain("cursor=ft-page-2");

    // v3 lists one NFT entry per instance; callers get the old counts.
    expect(
      balances.non_fungible_tokens["SP000000000000000000002Q6VF78.art::art"]
        .count
    ).toBe(2);
    expect(
      balances.non_fungible_tokens["SP000000000000000000002Q6VF78.other::other"]
        .count
    ).toBe(1);

    for (const path of calledPaths()) {
      expect(path.startsWith("/extended/v3/principals/")).toBe(true);
    }
  });

  it("getTokenBalance finds sBTC on the second FT page", async () => {
    const balance = await makeService().getTokenBalance(ADDRESS, SBTC_CONTRACT);
    expect(balance).toBe("250000");
  });

  it("getUserTokens returns holdings from all FT pages", async () => {
    const tokens = await makeService().getUserTokens(ADDRESS);
    expect(tokens).toHaveLength(3);
    expect(tokens).toContainEqual({
      asset_identifier: SBTC_ASSET,
      balance: "250000",
    });
  });

  it("getNonceInfo maps the v3 nonces response onto the old fields", async () => {
    const info = await makeService().getNonceInfo(ADDRESS);

    expect(info).toEqual({
      last_mempool_tx_nonce: 41,
      last_executed_tx_nonce: 40,
      possible_next_nonce: 42,
      detected_missing_nonces: [],
      detected_mempool_nonces: [41],
    });
    expect(calledPaths()).toEqual([
      `/extended/v3/principals/${ADDRESS}/nonces`,
    ]);
  });

  it("getNonceInfo tolerates a null mempool section", async () => {
    noncesFixture = V3_NONCES_NO_MEMPOOL;

    const info = await makeService().getNonceInfo(ADDRESS);

    expect(info).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 6,
      possible_next_nonce: 7,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
  });
});
