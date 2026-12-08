import { describe, it, expect, vi, afterEach } from "vitest";

// Hiro is retiring /extended/v1/address/* in favour of /extended/v3/principals/*
// (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
// These responses were recorded from api.hiro.so on 2026-12-07 for ADDR and are
// fed through HiroApiService to check that callers still get the v1-shaped values.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

const ADDR = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";

const V3_STX = {
  "balance": "49623477",
  "available": "49623477",
  "locked": null,
  "mempool": null
};

// /balances/ft recorded with limit=3, so the five holdings span two pages.
const V3_FT_PAGE_1 = {
  "total": 5,
  "limit": 3,
  "cursor": {
    "next": "499278:SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC",
    "previous": null,
    "current": "10254761984:SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin"
  },
  "results": [
    {
      "asset_identifier": "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin",
      "balance": "10254761984"
    },
    {
      "asset_identifier": "SP1Y5YSTAHZ88XYK1VPDH24GY0HPX5J4JECTMY4A1.velar-token::velar",
      "balance": "3464288668"
    },
    {
      "asset_identifier": "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx",
      "balance": "4666268"
    }
  ]
};

const V3_FT_PAGE_2 = {
  "total": 5,
  "limit": 3,
  "cursor": {
    "next": null,
    "previous": "10254761984:SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token::welshcorgicoin",
    "current": "499278:SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC"
  },
  "results": [
    {
      "asset_identifier": "SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc::aeUSDC",
      "balance": "499278"
    },
    {
      "asset_identifier": "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
      "balance": "5078"
    }
  ]
};

const V3_NONCES = {
  "next_nonce": 765,
  "last_confirmed_nonce": 764,
  "mempool": {
    "last_nonce": null,
    "pending_nonces": [],
    "missing_nonces": []
  }
};

const V3_TRANSACTIONS = {
  "total": 841,
  "limit": 2,
  "cursor": {
    "next": "9648222:2147483647:1",
    "previous": null,
    "current": "9648846:2147483647:3"
  },
  "results": [
    {
      "transaction": {
        "tx_id": "0x633fdc33d228f0bba5b1ae0f12a5e67b231a97a514048d0e7ba110fe8e3b60a0",
        "sender": {
          "address": "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1",
          "nonce": 764
        },
        "sponsor": {
          "address": "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
          "nonce": 319
        },
        "fee_rate": "3000",
        "block": {
          "height": 9648846,
          "hash": "0xf58576d18d34472f6ad5e0086592920e93cf0bf43feeaa0c8c522a5b7602736b",
          "index_hash": "0x8cef3e8b17e478ad0575a27ff47369524ca63e708f43bd83c605a074fdf9da70",
          "time": 1796392292,
          "time_iso": "2026-12-04T13:51:32.000Z",
          "tx_index": 3
        },
        "bitcoin_block": {
          "height": 978754,
          "time": 1796390833,
          "time_iso": "2026-12-04T13:27:13.000Z"
        },
        "status": "success",
        "event_count": 2,
        "type": "contract_call",
        "contract_call": {
          "contract_id": "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
          "function_name": "transfer"
        }
      },
      "involvement": "sender",
      "balance_changes": {
        "stx": {
          "sent": "0",
          "received": "0",
          "net": "0"
        }
      },
      "affected_balances": {
        "stx": false,
        "ft": true,
        "nft": false
      }
    },
    {
      "transaction": {
        "tx_id": "0x7a0a4afaa868785cca0e0a08b6f01df0b6f9e24fe803b0f358014272d74dcbd0",
        "sender": {
          "address": "SP36KD8B9FXBQ30M7QV03PWAYR79TTRV9PEJTD1ZE",
          "nonce": 19
        },
        "sponsor": null,
        "fee_rate": "10000",
        "block": {
          "height": 9648247,
          "hash": "0x3a86a7da5757dd6c12c50a36d73a928227c25ab8f05577d1aa8b0426b33ab49d",
          "index_hash": "0x6532d81e1961aa022f1318049abee33f3ce8c7570185cdb4b184a607c9de55e5",
          "time": 1796383782,
          "time_iso": "2026-12-04T11:29:42.000Z",
          "tx_index": 0
        },
        "bitcoin_block": {
          "height": 978742,
          "time": 1796382607,
          "time_iso": "2026-12-04T11:10:07.000Z"
        },
        "status": "success",
        "event_count": 1,
        "type": "contract_call",
        "contract_call": {
          "contract_id": "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
          "function_name": "transfer"
        }
      },
      "involvement": "affected",
      "balance_changes": {
        "stx": {
          "sent": "0",
          "received": "0",
          "net": "0"
        }
      },
      "affected_balances": {
        "stx": false,
        "ft": true,
        "nft": false
      }
    }
  ]
};

/** Serves the recorded responses by path and cursor, and records every URL asked for. */
function stubHiro() {
  const urls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    urls.push(url.toString());
    const base = `/extended/v3/principals/${ADDR}`;
    let body: unknown;
    switch (url.pathname) {
      case `${base}/balances/stx`:
        body = V3_STX;
        break;
      case `${base}/balances/ft`:
        body = url.searchParams.get("cursor") === V3_FT_PAGE_1.cursor.next ? V3_FT_PAGE_2 : V3_FT_PAGE_1;
        break;
      case `${base}/nonces`:
        body = V3_NONCES;
        break;
      case `${base}/transactions`:
        body = V3_TRANSACTIONS;
        break;
      default:
        return new Response(JSON.stringify({ message: "unexpected path" }), { status: 404 });
    }
    return new Response(JSON.stringify(body), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return urls;
}

describe("HiroApiService on the v3 principals endpoints", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps /balances/stx to the v1 StxBalance shape", async () => {
    const urls = stubHiro();
    const stx = await new HiroApiService("mainnet").getStxBalance(ADDR);

    expect(urls.map((u) => new URL(u).pathname)).toEqual([`/extended/v3/principals/${ADDR}/balances/stx`]);
    expect(stx.balance).toBe("49623477");
    expect(stx.locked).toBe("0");
    expect(stx.lock_height).toBe(0);
    expect(stx.lock_tx_id).toBe("");
    expect(stx.burnchain_unlock_height).toBe(0);
  });

  it("maps a locked v3 balance onto the v1 lock fields", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            balance: "1500",
            available: "500",
            locked: {
              amount: "1000",
              lock_tx_id: "0xabc",
              stacks_lock_height: 123,
              burn_lock_height: 800000,
              burn_unlock_height: 802100,
              pox_version: 4,
            },
            mempool: null,
          }),
          { status: 200 }
        )
      )
    );
    const stx = await new HiroApiService("mainnet").getStxBalance(ADDR);

    expect(stx).toMatchObject({
      balance: "1500",
      locked: "1000",
      lock_tx_id: "0xabc",
      lock_height: 123,
      burnchain_lock_height: 800000,
      burnchain_unlock_height: 802100,
    });
  });

  it("follows the FT cursor across both pages", async () => {
    const urls = stubHiro();
    const tokens = await new HiroApiService("mainnet").getUserTokens(ADDR);

    const ftUrls = urls.filter((u) => u.includes("/balances/ft"));
    expect(ftUrls).toHaveLength(2);
    expect(new URL(ftUrls[1]).searchParams.get("cursor")).toBe(V3_FT_PAGE_1.cursor.next);
    expect(tokens).toEqual([...V3_FT_PAGE_1.results, ...V3_FT_PAGE_2.results]);
  });

  it("builds getAccountBalances from /balances/stx and every /balances/ft page", async () => {
    stubHiro();
    const balances = await new HiroApiService("mainnet").getAccountBalances(ADDR);

    expect(balances.stx.balance).toBe("49623477");
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(5);
    // sBTC sits on the second page.
    expect(balances.fungible_tokens[`${SBTC}::sbtc-token`].balance).toBe("5078");
  });

  it("finds token and sBTC balances that are on a later FT page", async () => {
    stubHiro();
    const hiro = new HiroApiService("mainnet");

    expect(await hiro.getTokenBalance(ADDR, SBTC)).toBe("5078");
    expect(
      await hiro.getTokenBalance(ADDR, "SP3NE50GEXFG9SZGTT51P40X2CKYSZ5CC4ZTZ7A2G.welshcorgicoin-token")
    ).toBe("10254761984");
    expect(await hiro.getTokenBalance(ADDR, "SP000000000000000000002Q6VF78.not-held")).toBe("0");
  });

  it("maps /nonces to the v1 NonceInfo field names", async () => {
    stubHiro();
    const nonces = await new HiroApiService("mainnet").getNonceInfo(ADDR);

    expect(nonces).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 764,
      possible_next_nonce: 765,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });
  });

  it("maps /transactions rows to the fields get_account_transactions reads", async () => {
    stubHiro();
    const result = await new HiroApiService("mainnet").getAccountTransactions(ADDR, { limit: 2 });

    const first = V3_TRANSACTIONS.results[0].transaction;
    expect(result.total).toBe(V3_TRANSACTIONS.total);
    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({
      tx_id: first.tx_id,
      tx_type: first.type,
      tx_status: first.status,
      sender_address: first.sender.address,
      block_height: first.block.height,
      fee_rate: first.fee_rate,
      nonce: first.sender.nonce,
      sponsored: first.sponsor !== null,
    });
  });
});
