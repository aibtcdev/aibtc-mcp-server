import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn().mockResolvedValue(null),
  getStacksApiUrl: vi.fn().mockResolvedValue(null),
}));

import { HiroApiService } from "../../src/services/hiro-api.js";
import { getSbtcBalance } from "../../src/utils/tokens.js";

// ============================================================================
// Recorded Hiro Stacks API v3 fixtures (captured from api.hiro.so, 2026-12-04)
// ============================================================================

const PRINCIPAL = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const LOCKED_PRINCIPAL = "SP2H5QN8M6JG3QKNM1T938MXGTFEWZDT8FQE01TD0";
const MEMPOOL_PRINCIPAL = "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9";
const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";

const RECORDED_STX_UNLOCKED = {
  balance: "49623477",
  available: "49623477",
  locked: null,
  mempool: null,
};

const RECORDED_STX_LOCKED = {
  balance: "384461735",
  available: "14461735",
  locked: {
    amount: "370000000",
    pox_version: 5,
    lock_tx_id:
      "0xe97ec0edd1e4397799ff134e669ceb7d2d303a126a9bc1a302f67e3f38c47cc4",
    stacks_lock_height: 8682283,
    burn_lock_height: 960563,
    burn_unlock_height: 1062950,
  },
  mempool: null,
};

const FT_PAGE2_CURSOR =
  "499278:SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC";

const RECORDED_FT_PAGE_1 = {
  total: 5,
  limit: 3,
  cursor: {
    next: FT_PAGE2_CURSOR,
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
      asset_identifier:
        "SP1Y5YSTAHZ88XYK1VPDH24GY0HPX5J4JECTMY4A1.velar-token::velar",
      balance: "3464288668",
    },
    {
      asset_identifier:
        "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx",
      balance: "4666268",
    },
  ],
};

const RECORDED_FT_PAGE_2 = {
  total: 5,
  limit: 3,
  cursor: {
    next: null,
    previous:
      "10254761984:SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin",
    current: FT_PAGE2_CURSOR,
  },
  results: [
    {
      asset_identifier:
        "SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC",
      balance: "499278",
    },
    {
      asset_identifier: `${SBTC_CONTRACT}::sbtc-token`,
      balance: "5078",
    },
  ],
};

const RECORDED_NONCES_IDLE = {
  next_nonce: 765,
  last_confirmed_nonce: 764,
  mempool: {
    last_nonce: null,
    pending_nonces: [],
    missing_nonces: [],
  },
};

const RECORDED_NONCES_MEMPOOL = {
  next_nonce: 4883,
  last_confirmed_nonce: 4872,
  mempool: {
    last_nonce: 4882,
    pending_nonces: [4881, 4880, 4879, 4878, 4877, 4876, 4875, 4874, 4873],
    missing_nonces: [],
  },
};

const RECORDED_NONCES_FRESH = {
  next_nonce: 0,
  last_confirmed_nonce: null,
  mempool: {
    last_nonce: null,
    pending_nonces: [],
    missing_nonces: [],
  },
};

const TX_PAGE2_CURSOR = "9648222:2147483647:1";

const RECORDED_TXS_PAGE_1 = {
  total: 841,
  limit: 2,
  cursor: {
    next: TX_PAGE2_CURSOR,
    previous: null,
    current: "9648846:2147483647:3",
  },
  results: [
    {
      transaction: {
        tx_id:
          "0x633fdc33d228f0bba5b1ae0f12a5e67b231a97a514048d0e7ba110fe8e3b60a0",
        sender: {
          address: PRINCIPAL,
          nonce: 764,
        },
        sponsor: {
          address: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
          nonce: 319,
        },
        fee_rate: "3000",
        block: {
          height: 9648846,
          hash: "0xf58576d18d34472f6ad5e0086592920e93cf0bf43feeaa0c8c522a5b7602736b",
          index_hash:
            "0x8cef3e8b17e478ad0575a27ff47369524ca63e708f43bd83c605a074fdf9da70",
          time: 1796392292,
          time_iso: "2026-12-04T13:51:32.000Z",
          tx_index: 3,
        },
        bitcoin_block: {
          height: 978754,
          time: 1796390833,
          time_iso: "2026-12-04T13:27:13.000Z",
        },
        status: "success",
        event_count: 2,
        type: "contract_call",
      },
      involvement: "sender",
    },
    {
      transaction: {
        tx_id:
          "0x7a0a4afaa868785cca0e0a08b6f01df0b6f9e24fe803b0f358014272d74dcbd0",
        sender: {
          address: "SP36KD8B9FXBQ30M7QV03PWAYR79TTRV9PEJTD1ZE",
          nonce: 19,
        },
        sponsor: null,
        fee_rate: "10000",
        block: {
          height: 9648247,
          hash: "0x3a86a7da5757dd6c12c50a36d73a928227c25ab8f05577d1aa8b0426b33ab49d",
          index_hash:
            "0x6532d81e1961aa022f1318049abee33f3ce8c7570185cdb4b184a607c9de55e5",
          time: 1796383782,
          time_iso: "2026-12-04T11:29:42.000Z",
          tx_index: 0,
        },
        bitcoin_block: {
          height: 978742,
          time: 1796382607,
          time_iso: "2026-12-04T11:10:07.000Z",
        },
        status: "success",
        event_count: 1,
        type: "contract_call",
      },
      involvement: "affected",
    },
  ],
};

const RECORDED_TXS_PAGE_2 = {
  total: 841,
  limit: 2,
  cursor: {
    next: null,
    previous: "9648846:2147483647:3",
    current: TX_PAGE2_CURSOR,
  },
  results: [
    {
      transaction: {
        tx_id:
          "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sender: {
          address: PRINCIPAL,
          nonce: 763,
        },
        sponsor: null,
        fee_rate: "2500",
        block: {
          height: 9648222,
          hash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          index_hash:
            "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          time: 1796383000,
          time_iso: "2026-12-04T11:16:40.000Z",
          tx_index: 1,
        },
        bitcoin_block: {
          height: 978741,
          time: 1796382000,
          time_iso: "2026-12-04T11:00:00.000Z",
        },
        status: "success",
        event_count: 1,
        type: "token_transfer",
      },
      involvement: "sender",
    },
  ],
};

const RECORDED_STX_INBOUND = {
  total: 7,
  limit: 2,
  cursor: {
    next: "7930714:2147483647:1:5",
    previous: null,
    current: "9401022:2147483647:0:0",
  },
  results: [
    {
      sender: "SP2KEWKGB0Y6EADTMQRQW2JGWQBPV355JAMZZ53QZ",
      recipient: PRINCIPAL,
      amount: "50000000",
      memo: {
        hex: "0x00000000000000000000000000000000000000000000000000000000000000000000",
        repr: "",
      },
      transaction: {
        tx_id:
          "0x219e23265e7f3ea4f396cb3395aa01d64f770e6c41d1cab3711de4e9946df797",
        event_index: 0,
      },
      block: {
        height: 9401022,
        hash: "0x52abea43a00427b50fe5a7352d9868cc1a50847bfea701c39f8f8ae2ae841739",
        index_hash:
          "0xa9e16daa823dc0ba3a925d4e6bce3af902e2aa6de3b4244a252dc952eec6a8a7",
        time: 1793677253,
        time_iso: "2026-11-03T03:40:53.000Z",
        tx_index: 0,
      },
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HiroApiService v3 principal endpoints", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const requestedUrls: string[] = [];

  beforeEach(() => {
    requestedUrls.length = 0;
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);

      // Guard: fail immediately if any deprecated v1 address endpoint is hit
      if (url.includes("/extended/v1/address/")) {
        throw new Error(`Deprecated v1 address endpoint requested: ${url}`);
      }

      const parsed = new URL(url);
      const { pathname, searchParams } = parsed;

      if (pathname === `/extended/v3/principals/${PRINCIPAL}/balances/stx`) {
        return jsonResponse(RECORDED_STX_UNLOCKED);
      }
      if (
        pathname === `/extended/v3/principals/${LOCKED_PRINCIPAL}/balances/stx`
      ) {
        return jsonResponse(RECORDED_STX_LOCKED);
      }
      if (pathname === `/extended/v3/principals/${PRINCIPAL}/balances/ft`) {
        const cursor = searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse(RECORDED_FT_PAGE_1);
        }
        if (cursor === FT_PAGE2_CURSOR) {
          return jsonResponse(RECORDED_FT_PAGE_2);
        }
        return jsonResponse({ message: `Unexpected FT cursor: ${cursor}` }, 400);
      }
      if (pathname === `/extended/v3/principals/${PRINCIPAL}/nonces`) {
        return jsonResponse(RECORDED_NONCES_IDLE);
      }
      if (pathname === `/extended/v3/principals/${MEMPOOL_PRINCIPAL}/nonces`) {
        return jsonResponse(RECORDED_NONCES_MEMPOOL);
      }
      if (pathname === `/extended/v3/principals/SPFRESH/nonces`) {
        return jsonResponse(RECORDED_NONCES_FRESH);
      }
      if (pathname === `/extended/v3/principals/SPGAP/nonces`) {
        return jsonResponse({
          next_nonce: 12,
          last_confirmed_nonce: 8,
          mempool: {
            last_nonce: 11,
            pending_nonces: [10, 11],
            missing_nonces: [9],
          },
        });
      }
      if (pathname === `/extended/v3/principals/${PRINCIPAL}/transactions`) {
        const cursor = searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse(RECORDED_TXS_PAGE_1);
        }
        if (cursor === TX_PAGE2_CURSOR) {
          return jsonResponse(RECORDED_TXS_PAGE_2);
        }
        return jsonResponse({ message: `Unexpected tx cursor: ${cursor}` }, 400);
      }
      if (
        pathname ===
        `/extended/v3/principals/${PRINCIPAL}/transfers/stx/inbound`
      ) {
        return jsonResponse(RECORDED_STX_INBOUND);
      }

      return jsonResponse({ message: `Unhandled URL: ${url}` }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps unlocked and locked STX balances from v3 /balances/stx", async () => {
    const hiro = new HiroApiService("mainnet");

    const unlocked = await hiro.getStxBalance(PRINCIPAL);
    expect(unlocked).toEqual({
      balance: "49623477",
      total_sent: "0",
      total_received: "0",
      locked: "0",
      lock_height: 0,
      lock_tx_id: "",
      burnchain_lock_height: 0,
      burnchain_unlock_height: 0,
    });

    const locked = await hiro.getStxBalance(LOCKED_PRINCIPAL);
    expect(locked).toEqual({
      balance: "384461735",
      total_sent: "0",
      total_received: "0",
      locked: "370000000",
      lock_height: 8682283,
      lock_tx_id:
        "0xe97ec0edd1e4397799ff134e669ceb7d2d303a126a9bc1a302f67e3f38c47cc4",
      burnchain_lock_height: 960563,
      burnchain_unlock_height: 1062950,
    });
  });

  it("walks two FT cursor pages in getAccountBalances and preserves caller balance shapes", async () => {
    const hiro = new HiroApiService("mainnet");

    const balances = await hiro.getAccountBalances(PRINCIPAL);

    expect(balances.stx.balance).toBe("49623477");
    expect(balances.stx.locked).toBe("0");
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(5);
    expect(
      balances.fungible_tokens[
        "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin"
      ].balance
    ).toBe("10254761984");
    expect(
      balances.fungible_tokens[`${SBTC_CONTRACT}::sbtc-token`].balance
    ).toBe("5078");
    expect(balances.non_fungible_tokens).toEqual({});

    // Verify page 2 was fetched with the encoded cursor from page 1
    const ftCalls = requestedUrls.filter((u) => u.includes("/balances/ft"));
    expect(ftCalls).toHaveLength(2);
    expect(new URL(ftCalls[0]).searchParams.get("cursor")).toBeNull();
    expect(new URL(ftCalls[1]).searchParams.get("cursor")).toBe(FT_PAGE2_CURSOR);
  });

  it("returns page-2 sBTC balance via getSbtcBalance, getTokenBalance, and getUserTokens", async () => {
    const hiro = new HiroApiService("mainnet");

    const sbtcFromUtil = await getSbtcBalance(PRINCIPAL, "mainnet");
    expect(sbtcFromUtil).toBe(5078n);

    const sbtcFromClient = await hiro.getTokenBalance(PRINCIPAL, SBTC_CONTRACT);
    expect(sbtcFromClient).toBe("5078");

    const missingToken = await hiro.getTokenBalance(
      PRINCIPAL,
      "SP000000000000000000002Q6VF78.nonexistent"
    );
    expect(missingToken).toBe("0");

    const tokens = await hiro.getUserTokens(PRINCIPAL);
    expect(tokens).toHaveLength(5);
    expect(tokens.find((t) => t.asset_identifier.startsWith(SBTC_CONTRACT))).toEqual({
      asset_identifier: `${SBTC_CONTRACT}::sbtc-token`,
      balance: "5078",
    });
  });

  it("maps idle, active-mempool, gapped, and fresh nonces from v3 /nonces", async () => {
    const hiro = new HiroApiService("mainnet");

    expect(await hiro.getNonceInfo(PRINCIPAL)).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 764,
      possible_next_nonce: 765,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });

    expect(await hiro.getNonceInfo(MEMPOOL_PRINCIPAL)).toEqual({
      last_mempool_tx_nonce: 4882,
      last_executed_tx_nonce: 4872,
      possible_next_nonce: 4883,
      detected_missing_nonces: [],
      detected_mempool_nonces: [
        4881, 4880, 4879, 4878, 4877, 4876, 4875, 4874, 4873,
      ],
    });

    expect(await hiro.getNonceInfo("SPGAP")).toEqual({
      last_mempool_tx_nonce: 11,
      last_executed_tx_nonce: 8,
      possible_next_nonce: 12,
      detected_missing_nonces: [9],
      detected_mempool_nonces: [10, 11],
    });

    expect(await hiro.getNonceInfo("SPFRESH")).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: null,
      possible_next_nonce: 0,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
  });

  it("maps principal transactions from v3 /transactions and handles cursor offset + type filters", async () => {
    const hiro = new HiroApiService("mainnet");

    const page1 = await hiro.getAccountTransactions(PRINCIPAL, {
      limit: 2,
      offset: 0,
      type: ["contract_call"],
    });

    expect(page1.total).toBe(841);
    expect(page1.limit).toBe(2);
    expect(page1.offset).toBe(0);
    expect(page1.results).toHaveLength(2);
    expect(page1.results[0]).toMatchObject({
      tx_id:
        "0x633fdc33d228f0bba5b1ae0f12a5e67b231a97a514048d0e7ba110fe8e3b60a0",
      nonce: 764,
      fee_rate: "3000",
      sender_address: PRINCIPAL,
      sponsored: true,
      tx_status: "success",
      tx_type: "contract_call",
      block_height: 9648846,
      burn_block_time: 1796390833,
      canonical: true,
    });
    expect(page1.results[1].sponsored).toBe(false);
    expect(new URL(requestedUrls[0]).searchParams.getAll("type")).toEqual([
      "contract_call",
    ]);

    // Offset across two v3 cursor pages
    const shifted = await hiro.getAccountTransactions(PRINCIPAL, {
      limit: 2,
      offset: 1,
    });
    expect(shifted.offset).toBe(1);
    expect(shifted.results).toHaveLength(2);
    expect(shifted.results[0].tx_id).toBe(
      "0x7a0a4afaa868785cca0e0a08b6f01df0b6f9e24fe803b0f358014272d74dcbd0"
    );
    expect(shifted.results[1].tx_id).toBe(
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    );
  });

  it("maps inbound STX transfers from v3 /transfers/stx/inbound", async () => {
    const hiro = new HiroApiService("mainnet");

    const inbound = (await hiro.getStackerInfo(PRINCIPAL)) as {
      limit: number;
      offset: number;
      total: number;
      results: Array<{
        sender: string;
        amount: string;
        memo: string;
        block_height: number;
        tx_id: string;
        tx_index: number;
      }>;
    };

    expect(inbound.total).toBe(7);
    expect(inbound.offset).toBe(0);
    expect(inbound.results).toEqual([
      {
        sender: "SP2KEWKGB0Y6EADTMQRQW2JGWQBPV355JAMZZ53QZ",
        amount: "50000000",
        memo: "0x00000000000000000000000000000000000000000000000000000000000000000000",
        block_height: 9401022,
        tx_id:
          "0x219e23265e7f3ea4f396cb3395aa01d64f770e6c41d1cab3711de4e9946df797",
        tx_index: 0,
      },
    ]);
  });
});
