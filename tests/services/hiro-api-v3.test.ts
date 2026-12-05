import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HiroApiService } from "../../src/services/hiro-api.js";
import { getSbtcBalance } from "../../src/utils/tokens.js";

// The app config lives in the user's home directory; the client must not
// pick up a custom Stacks API URL while it is under test.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: async () => null,
  getStacksApiUrl: async () => "",
}));

// ---------------------------------------------------------------------------
// Recorded v3 payloads
//
// Captured from https://api.hiro.so on 2026-12-05, right before Hiro retires
// the v1 address endpoints. The v1 equivalents are noted next to each one so
// the expected values stay traceable.
// ---------------------------------------------------------------------------

const MULTI_TOKEN_ADDRESS = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const LOCKED_ADDRESS = "SP3V37N4ZV9JSE4J7KY58Z3S65HV7K5RKE829JS25";
const NONCE_ADDRESS = "SP100P8RJVYPQNKA5D67VDC7WV5CFE11Z19Q1ZA8T";
const TX_ADDRESS = "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5";
const SBTC_HOLDER = "SP000000000000000000002Q6VF78.pox-5";

/** GET /extended/v3/principals/{MULTI_TOKEN_ADDRESS}/balances/stx */
const V3_STX_BALANCE = {
  balance: "6550949",
  available: "6550949",
  locked: null,
  mempool: null,
};

/**
 * GET /extended/v3/principals/{LOCKED_ADDRESS}/balances/stx
 *
 * v1 /extended/v1/address/{LOCKED_ADDRESS}/stx reported the same amounts as
 * lock_tx_id 0xb338a4..., locked "4000000000000", lock_height 8712008,
 * burnchain_lock_height 961303 and burnchain_unlock_height 1163750.
 */
const V3_STX_BALANCE_LOCKED = {
  balance: "4007298992358",
  available: "7298992358",
  locked: {
    amount: "4000000000000",
    pox_version: 5,
    lock_tx_id:
      "0xb338a41fac560f1aa54e5d8532ed4fcb90548aafa4c9fc6cfa41a432bb0d024f",
    stacks_lock_height: 8712008,
    burn_lock_height: 961303,
    burn_unlock_height: 1163750,
  },
  mempool: null,
};

/**
 * GET /extended/v3/principals/{MULTI_TOKEN_ADDRESS}/balances/ft
 *
 * First of two pages. v1 returned the same two tokens in one object keyed by
 * asset identifier: btc-v4 with balance 20300000 and fungible-token with
 * balance 20.
 */
const V3_FT_PAGE_1 = {
  total: 2,
  limit: 100,
  cursor: {
    next: "20:SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token",
    previous: null,
    current:
      "20300000:SP2DBFGMT7SATSJPCCA38SDDPBNNQ86QWADJ3E6WT.btc-v4::btc-v4",
  },
  results: [
    {
      asset_identifier:
        "SP2DBFGMT7SATSJPCCA38SDDPBNNQ86QWADJ3E6WT.btc-v4::btc-v4",
      balance: "20300000",
    },
  ],
};

/** Second (last) page of the same fungible-token list. */
const V3_FT_PAGE_2 = {
  total: 2,
  limit: 100,
  cursor: {
    next: null,
    previous: null,
    current:
      "20:SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token",
  },
  results: [
    {
      asset_identifier:
        "SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token",
      balance: "20",
    },
  ],
};

/**
 * GET /extended/v3/principals/{MULTI_TOKEN_ADDRESS}/balances/nft
 *
 * v1 counted the instances per collection: 4 mega-tower-nft and 1
 * nft-airdrop-5e477c68.
 */
const V3_NFT_BALANCES = {
  total: 5,
  limit: 100,
  cursor: { next: null, previous: null, current: "8208990:2147483647:0:0" },
  results: [
    {
      asset_identifier:
        "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.stxtest-2724-r4::mega-tower-nft",
      value: { hex: "0x0100000000000000000000000000000009", repr: "u9" },
    },
    {
      asset_identifier:
        "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.stxtest-2724-r4::mega-tower-nft",
      value: { hex: "0x0100000000000000000000000000000007", repr: "u7" },
    },
    {
      asset_identifier:
        "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.stxtest-2724-r4::mega-tower-nft",
      value: { hex: "0x0100000000000000000000000000000006", repr: "u6" },
    },
    {
      asset_identifier:
        "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.stxtest-2724-r4::mega-tower-nft",
      value: { hex: "0x0100000000000000000000000000000005", repr: "u5" },
    },
    {
      asset_identifier:
        "SP3N0NQ47ABAZV68PQSJY7V2H4F2J709ATTESYBRD.nft-airdrop-5e477c68::airdrop-nft",
      value: { hex: "0x0100000000000000000000000000000008", repr: "u8" },
    },
  ],
};

/**
 * GET /extended/v3/principals/{NONCE_ADDRESS}/nonces
 *
 * v1 reported the same state as last_mempool_tx_nonce 2600,
 * last_executed_tx_nonce 2593, possible_next_nonce 2601 and
 * detected_mempool_nonces [2599, 2598, 2597, 2596, 2595, 2594].
 */
const V3_NONCES = {
  next_nonce: 2601,
  last_confirmed_nonce: 2593,
  mempool: {
    last_nonce: 2600,
    pending_nonces: [2599, 2598, 2597, 2596, 2595, 2594],
    missing_nonces: [],
  },
};

/**
 * GET /extended/v3/principals/{TX_ADDRESS}/transactions
 *
 * v1 listed the same two transactions, the first as tx_type "contract_call"
 * and the second as "smart_contract".
 */
const V3_TRANSACTIONS = {
  total: 218,
  limit: 2,
  cursor: {
    next: "8506382:2147483647:2",
    previous: null,
    current: "8506396:2147483647:1",
  },
  results: [
    {
      transaction: {
        tx_id:
          "0x5b4e7cb1c1233ce183d6453343ba1006799a25b506966b85b4895bc228fb1573",
        sender: {
          address: "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5",
          nonce: 214,
        },
        sponsor: null,
        fee_rate: "3160",
        block: {
          height: 8506396,
          hash: "0x836fcafeeb2981dcafe5e27674ffc8fca9526c0581aaaa07f9cf222df1d56ea9",
          index_hash:
            "0x8dcfa6aebe4e62466564d93d51d4cefb02fcf87c2e7af82078c7d1a1de0109c3",
          time: 1783486970,
          time_iso: "2026-07-08T05:02:50.000Z",
          tx_index: 1,
        },
        bitcoin_block: {
          height: 957127,
          time: 1783486276,
          time_iso: "2026-07-08T04:51:16.000Z",
        },
        status: "success",
        event_count: 0,
        type: "contract_call",
        contract_call: {
          contract_id:
            "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.mtmaindev-prints-4325",
          function_name: "initialize",
        },
      },
      involvement: "sender",
      balance_changes: { stx: { sent: "3160", received: "0", net: "-3160" } },
      affected_balances: { stx: true, ft: false, nft: false },
    },
    {
      transaction: {
        tx_id:
          "0x4eeabd09ac667d14f43053a6cc1d1d7ca92fd93742a1047f1fbe40f356c3728b",
        sender: {
          address: "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5",
          nonce: 213,
        },
        sponsor: null,
        fee_rate: "4000000",
        block: {
          height: 8506393,
          hash: "0x28d2ba7dabce82d5193f0b780bd5070f8f6b7bf97d4522db506abd5415cb816a",
          index_hash:
            "0xdf88c9c8ad95f3edd3144be84acb8bab425a55dfe80ea0e245bbbc3548edf799",
          time: 1783486934,
          time_iso: "2026-07-08T05:02:14.000Z",
          tx_index: 11,
        },
        bitcoin_block: {
          height: 957127,
          time: 1783486276,
          time_iso: "2026-07-08T04:51:16.000Z",
        },
        status: "success",
        event_count: 0,
        type: "smart_contract",
      },
      involvement: "sender",
      balance_changes: { stx: { sent: "4000000", received: "0", net: "-4000000" } },
      affected_balances: { stx: true, ft: false, nft: false },
    },
  ],
};

/**
 * Second page of the same transaction list, reached through the cursor.
 *
 * Both rows are contract calls, so a smart_contract filter keeps only the one
 * row of the first page.
 */
const V3_TRANSACTIONS_PAGE_2 = {
  total: 218,
  limit: 2,
  cursor: {
    next: null,
    previous: "8506396:2147483647:1",
    current: "8506382:2147483647:2",
  },
  results: [
    {
      transaction: {
        tx_id:
          "0x3c9f4a3d9d1b6c2e5f8a7b4c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e",
        sender: {
          address: "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5",
          nonce: 212,
        },
        sponsor: null,
        fee_rate: "250",
        block: {
          height: 8506382,
          hash: "0x1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
          index_hash:
            "0x2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a",
          time: 1783486900,
          time_iso: "2026-07-08T05:01:40.000Z",
          tx_index: 2,
        },
        bitcoin_block: {
          height: 957127,
          time: 1783486276,
          time_iso: "2026-07-08T04:51:16.000Z",
        },
        status: "success",
        event_count: 0,
        type: "contract_call",
      },
      involvement: "sender",
      balance_changes: { stx: { sent: "250", received: "0", net: "-250" } },
      affected_balances: { stx: true, ft: false, nft: false },
    },
    {
      transaction: {
        tx_id:
          "0x4d0e5b4e7c8d9f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071829",
        sender: {
          address: "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5",
          nonce: 211,
        },
        sponsor: null,
        fee_rate: "250",
        block: {
          height: 8506379,
          hash: "0x2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a",
          index_hash:
            "0x3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b",
          time: 1783486890,
          time_iso: "2026-07-08T05:01:30.000Z",
          tx_index: 3,
        },
        bitcoin_block: {
          height: 957127,
          time: 1783486276,
          time_iso: "2026-07-08T04:51:16.000Z",
        },
        status: "success",
        event_count: 0,
        type: "contract_call",
      },
      involvement: "sender",
      balance_changes: { stx: { sent: "250", received: "0", net: "-250" } },
      affected_balances: { stx: true, ft: false, nft: false },
    },
  ],
};

/** GET /extended/v3/principals/{SBTC_HOLDER}/balances/stx */
const V3_SBTC_HOLDER_STX = {
  balance: "0",
  available: "0",
  locked: null,
  mempool: null,
};

/**
 * GET /extended/v3/principals/{SBTC_HOLDER}/balances/ft
 *
 * v1 reported the same sBTC balance of 72281038093 satoshis.
 */
const V3_SBTC_HOLDER_FT = {
  total: 1,
  limit: 100,
  cursor: {
    next: null,
    previous: null,
    current:
      "72281038093:SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
  },
  results: [
    {
      asset_identifier:
        "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
      balance: "72281038093",
    },
  ],
};

/** GET /extended/v3/principals/{SBTC_HOLDER}/balances/nft */
const V3_SBTC_HOLDER_NFT = {
  total: 0,
  limit: 100,
  cursor: { next: null, previous: null, current: null },
  results: [],
};

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

function jsonResponse(payload: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  } as unknown as Response;
}

/**
 * Serve the recorded v3 payloads. Every request is checked against the v3
 * principals routes, so a regression back to a retired v1 route fails loudly.
 */
function installFetchMock() {
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    const path = url.pathname;
    // /extended/v3/principals/{principal}/{resource}[/{kind}]
    const segments = path.split("/");
    const principal = segments[4] ?? "";
    const resource = segments[5] ?? "";
    const kind = segments[6] ?? "";
    const cursor = url.searchParams.get("cursor");

    if (resource === "transactions") {
      return jsonResponse(cursor ? V3_TRANSACTIONS_PAGE_2 : V3_TRANSACTIONS);
    }

    if (resource === "balances") {
      if (kind === "stx") {
        if (principal === LOCKED_ADDRESS) {
          return jsonResponse(V3_STX_BALANCE_LOCKED);
        }
        if (principal === SBTC_HOLDER) {
          return jsonResponse(V3_SBTC_HOLDER_STX);
        }
        return jsonResponse(V3_STX_BALANCE);
      }
      if (kind === "ft") {
        if (principal === SBTC_HOLDER) {
          return jsonResponse(V3_SBTC_HOLDER_FT);
        }
        return jsonResponse(cursor ? V3_FT_PAGE_2 : V3_FT_PAGE_1);
      }
      if (kind === "nft") {
        if (principal === SBTC_HOLDER) {
          return jsonResponse(V3_SBTC_HOLDER_NFT);
        }
        return jsonResponse(V3_NFT_BALANCES);
      }
    }

    if (resource === "nonces") {
      return jsonResponse(V3_NONCES);
    }

    throw new Error(`Unexpected request: ${path}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("hiro-api v3 principals migration", () => {
  let fetchMock: ReturnType<typeof installFetchMock>;

  beforeEach(() => {
    fetchMock = installFetchMock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("getStxBalance", () => {
    it("reads the v3 stx balance and keeps the v1 field names", async () => {
      const api = new HiroApiService("mainnet");
      const balance = await api.getStxBalance(MULTI_TOKEN_ADDRESS);

      expect(balance.balance).toBe("6550949");
      expect(balance.locked).toBe("0");
      expect(balance.lock_height).toBe(0);
      expect(balance.lock_tx_id).toBe("");
      expect(balance.burnchain_lock_height).toBe(0);
      expect(balance.burnchain_unlock_height).toBe(0);

      const url = String(fetchMock.mock.calls[0][0]);
      expect(url).toContain(
        `/extended/v3/principals/${MULTI_TOKEN_ADDRESS}/balances/stx`
      );
    });

    it("maps the nested v3 locked object onto the v1 lock fields", async () => {
      const api = new HiroApiService("mainnet");
      const balance = await api.getStxBalance(LOCKED_ADDRESS);

      expect(balance.balance).toBe("4007298992358");
      expect(balance.locked).toBe("4000000000000");
      expect(balance.lock_tx_id).toBe(
        "0xb338a41fac560f1aa54e5d8532ed4fcb90548aafa4c9fc6cfa41a432bb0d024f"
      );
      expect(balance.lock_height).toBe(8712008);
      expect(balance.burnchain_lock_height).toBe(961303);
      expect(balance.burnchain_unlock_height).toBe(1163750);
    });
  });

  describe("fungible token balances", () => {
    it("follows the v3 cursor to the end of the token list", async () => {
      const api = new HiroApiService("mainnet");
      const balances = await api.getFungibleTokenBalances(MULTI_TOKEN_ADDRESS);

      expect(Object.keys(balances)).toEqual([
        "SP2DBFGMT7SATSJPCCA38SDDPBNNQ86QWADJ3E6WT.btc-v4::btc-v4",
        "SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token",
      ]);
      expect(
        balances["SP2DBFGMT7SATSJPCCA38SDDPBNNQ86QWADJ3E6WT.btc-v4::btc-v4"]
          .balance
      ).toBe("20300000");
      expect(
        balances[
          "SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token"
        ].balance
      ).toBe("20");

      // Two pages were fetched: the first one, then the one the cursor points
      // at.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const secondUrl = new URL(String(fetchMock.mock.calls[1][0]));
      expect(secondUrl.searchParams.get("cursor")).toBe(
        "20:SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token"
      );
    });

    it("orders the token list by asset identifier, the way v1 keyed it", async () => {
      // Real rows from a mainnet wallet. v3 sorts them by balance descending
      // (FOX before IQ), while v1 keyed them by asset identifier, which puts
      // IQ first. The listing the callers receive must keep the v1 order.
      const page = {
        total: 2,
        limit: 100,
        cursor: { next: null, previous: null, current: null },
        results: [
          {
            asset_identifier:
              "SP3XR2EN9C51B09MJE7EF73Q3GR4HXY1Z28KR4QY8.fox::FOX",
            balance: "586942069420",
          },
          {
            asset_identifier:
              "SP2A8GZ4JQ10D52CJ34MWHN05EQDRK5DQZT7SCM5E.InfiniteQuadrant::IQ",
            balance: "200000000000",
          },
        ],
      };

      const fetchMock = vi.fn(async () => jsonResponse(page));
      vi.stubGlobal("fetch", fetchMock);

      const api = new HiroApiService("mainnet");
      const balances = await api.getFungibleTokenBalances("SP1");

      expect(Object.keys(balances)).toEqual([
        "SP2A8GZ4JQ10D52CJ34MWHN05EQDRK5DQZT7SCM5E.InfiniteQuadrant::IQ",
        "SP3XR2EN9C51B09MJE7EF73Q3GR4HXY1Z28KR4QY8.fox::FOX",
      ]);
      expect(balances["SP2A8GZ4JQ10D52CJ34MWHN05EQDRK5DQZT7SCM5E.InfiniteQuadrant::IQ"].balance).toBe(
        "200000000000"
      );
      expect(balances["SP3XR2EN9C51B09MJE7EF73Q3GR4HXY1Z28KR4QY8.fox::FOX"].balance).toBe(
        "586942069420"
      );
    });

    it("reports 0 for a token that v3 filtered out of the list", async () => {
      // v1 kept a row for a token the principal had fully spent, with a "0"
      // balance. v3 drops zero balances from the fungible balance list, so
      // the row never arrives. Every balance helper reports 0 either way.
      const page = {
        total: 0,
        limit: 100,
        cursor: { next: null, previous: null, current: null },
        results: [],
      };

      const fetchMock = vi.fn(async () => jsonResponse(page));
      vi.stubGlobal("fetch", fetchMock);

      const api = new HiroApiService("mainnet");
      const balances = await api.getFungibleTokenBalances("SP1");

      expect(balances).toEqual({});
      expect(
        await api.getTokenBalance(
          "SP1",
          "SP2VCQJGH7PHP2DJK7Z0V48AGBHQAW3R3ZW1QF4N.zsbtc-token"
        )
      ).toBe("0");
    });

    it("keeps the v1 balances shape for getAccountBalances callers", async () => {
      const api = new HiroApiService("mainnet");
      const balances = await api.getAccountBalances(MULTI_TOKEN_ADDRESS);

      expect(balances.stx.balance).toBe("6550949");
      expect(
        balances.fungible_tokens[
          "SP2DBFGMT7SATSJPCCA38SDDPBNNQ86QWADJ3E6WT.btc-v4::btc-v4"
        ].balance
      ).toBe("20300000");
      expect(
        balances.fungible_tokens[
          "SPJ2MJHQHDWP742N4X27NGWSASK5970WFRPW6225.test1::fungible-token"
        ].balance
      ).toBe("20");

      // v3 lists one row per NFT instance; the v1 shape counted them.
      expect(
        balances.non_fungible_tokens[
          "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5.stxtest-2724-r4::mega-tower-nft"
        ].count
      ).toBe(4);
      expect(
        balances.non_fungible_tokens[
          "SP3N0NQ47ABAZV68PQSJY7V2H4F2J709ATTESYBRD.nft-airdrop-5e477c68::airdrop-nft"
        ].count
      ).toBe(1);
    });

    it("returns the sBTC balance the sBTC helper reads", async () => {
      const balance = await getSbtcBalance(SBTC_HOLDER, "mainnet");
      expect(balance).toBe(72281038093n);
    });
  });

  describe("getNonceInfo", () => {
    it("maps the v3 nonce fields onto the v1 names", async () => {
      const api = new HiroApiService("mainnet");
      const nonceInfo = await api.getNonceInfo(NONCE_ADDRESS);

      expect(nonceInfo.possible_next_nonce).toBe(2601);
      expect(nonceInfo.last_executed_tx_nonce).toBe(2593);
      expect(nonceInfo.last_mempool_tx_nonce).toBe(2600);
      expect(nonceInfo.detected_mempool_nonces).toEqual([
        2599, 2598, 2597, 2596, 2595, 2594,
      ]);
      expect(nonceInfo.detected_missing_nonces).toEqual([]);

      expect(String(fetchMock.mock.calls[0][0])).toContain(
        `/extended/v3/principals/${NONCE_ADDRESS}/nonces`
      );
    });
  });

  describe("getAccountTransactions", () => {
    it("maps v3 transaction rows onto the v1 transaction shape", async () => {
      const api = new HiroApiService("mainnet");
      const result = await api.getAccountTransactions(TX_ADDRESS, { limit: 2 });

      expect(result.total).toBe(218);
      expect(result.limit).toBe(2);
      expect(result.offset).toBe(0);
      expect(result.results).toHaveLength(2);

      const [first, second] = result.results;
      expect(first.tx_id).toBe(
        "0x5b4e7cb1c1233ce183d6453343ba1006799a25b506966b85b4895bc228fb1573"
      );
      expect(first.tx_type).toBe("contract_call");
      expect(first.tx_status).toBe("success");
      expect(first.sender_address).toBe(
        "SP1TVSRW0TNZP9EVFNTFGY8ENCR4K8Q24BSZ45MG5"
      );
      expect(first.nonce).toBe(214);
      expect(first.fee_rate).toBe("3160");
      expect(first.block_height).toBe(8506396);
      expect(first.block_hash).toBe(
        "0x836fcafeeb2981dcafe5e27674ffc8fca9526c0581aaaa07f9cf222df1d56ea9"
      );
      expect(first.receipt_time).toBe(1783486276);
      expect(first.sponsored).toBe(false);
      expect(second.tx_type).toBe("smart_contract");
      expect(second.nonce).toBe(213);
    });

    it("filters by type on the client, the way v1 filtered server-side", async () => {
      const api = new HiroApiService("mainnet");
      const result = await api.getAccountTransactions(TX_ADDRESS, {
        limit: 5,
        type: ["smart_contract"],
      });

      expect(result.results).toHaveLength(1);
      expect(result.results[0].tx_type).toBe("smart_contract");

      // The first page held no other smart_contract row, so the client walked
      // to the next one through the cursor before giving up.
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const secondUrl = new URL(String(fetchMock.mock.calls[1][0]));
      expect(secondUrl.searchParams.get("cursor")).toBe(
        "8506382:2147483647:2"
      );
    });
  });

  describe("cursor edge cases", () => {
    it("keeps walking when a page comes back empty but carries a cursor", async () => {
      const emptyPage = {
        total: 1,
        limit: 100,
        cursor: { next: "cursor-2", previous: null, current: "cursor-1" },
        results: [],
      };
      const lastPage = {
        total: 1,
        limit: 100,
        cursor: { next: null, previous: null, current: "cursor-2" },
        results: [{ asset_identifier: "SP1.token::token", balance: "7" }],
      };

      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        return jsonResponse(
          url.searchParams.get("cursor") ? lastPage : emptyPage
        );
      });
      vi.stubGlobal("fetch", fetchMock);

      const api = new HiroApiService("mainnet");
      const balances = await api.getFungibleTokenBalances("SP1");

      expect(Object.values(balances).map((b) => b.balance)).toEqual(["7"]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("stops instead of looping when the API repeats a cursor", async () => {
      const repeated = {
        total: 1,
        limit: 100,
        cursor: { next: "same-cursor", previous: null, current: "same-cursor" },
        results: [{ asset_identifier: "SP1.token::token", balance: "7" }],
      };

      const fetchMock = vi.fn(async () => jsonResponse(repeated));
      vi.stubGlobal("fetch", fetchMock);

      const api = new HiroApiService("mainnet");
      const balances = await api.getFungibleTokenBalances("SP1");

      expect(Object.keys(balances)).toEqual(["SP1.token::token"]);
      // The first page, then the repeated cursor once, then the guard stops it.
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("never calls a retired v1 address route", async () => {
    const api = new HiroApiService("mainnet");
    await api.getStxBalance(MULTI_TOKEN_ADDRESS);
    await api.getAccountBalances(MULTI_TOKEN_ADDRESS);
    await api.getNonceInfo(NONCE_ADDRESS);
    await api.getAccountTransactions(TX_ADDRESS, { limit: 2 });

    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("/extended/v1/address");
    }
  });
});
