import { describe, it, expect, vi, afterEach } from "vitest";
import { cvToHex, responseOkCV, uintCV } from "@stacks/transactions";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService, isNotFoundError } = await import("../../src/services/hiro-api.js");

// Formerly hiro-api-v3-blocks.test.ts
describe("hiro-api-v3-blocks", () => {
  // Hiro is retiring /extended/v1/block* and /extended/v1/status in favour of
  // /extended/v3/blocks* and /extended
  // (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
  // These responses were recorded from api.hiro.so on 2026-12-10 and are fed
  // through HiroApiService to check that callers still get the v1-shaped values.


  const BLOCK_HASH = "0x4a73e8e987d1dd659229282f9f2a0733434094ba450aaf56cd84a67f458068b1";

  // /extended/v3/blocks/120000, recorded live.
  const V3_BLOCK = {
    height: 120000,
    hash: BLOCK_HASH,
    index_hash: "0x7946d9f5ec9f9cb11c39a22f7f2aaa0760313eb4285272e6c5ecd462dc5b34b0",
    time: 1694111809,
    time_iso: "2023-09-07T18:36:49.000Z",
    tenure_height: 120000,
    tx_count: 67,
    bitcoin_block: {
      height: 806632,
      hash: "0x000000000000000000012e80618aa4de0e8100433835ffff3560acbb5fcb2758",
      time: 1694111809,
      time_iso: "2023-09-07T18:36:49.000Z",
    },
    parent_block: {
      hash: "0x5c72dfbdebd3a8af3e1d6eb5bf2f97b8c324b151b3e81a740bbeb962c9fc53d6",
      index_hash: "0xb98fd4a5102f565fd7cc33bda23ceb04f3ad8a34dc3f24fc55aaff4e8f5f6dae",
    },
    size: 25273,
    execution_cost: {
      read_count: 14873,
      read_length: 37214110,
      runtime: 323878677,
      write_count: 1632,
      write_length: 197167,
    },
  };

  // /extended/v3/blocks list rows omit parent_block and execution_cost, and
  // their bitcoin_block carries no time.
  const V3_BLOCK_LIST_ROW = {
    height: 9686057,
    hash: "0x73a7e4225bb602c7fb452ee9147013ba6a4d7e4ba5f22c7242e59d48d000f14f",
    index_hash: "0xa1f40297ae49c49eede25dd6e62bd40be77269e53fbe2317e43990f62482d641",
    time: 1796870153,
    time_iso: "2026-12-10T02:35:53.000Z",
    tenure_height: 264888,
    tx_count: 3,
    bitcoin_block: {
      height: 979497,
      hash: "0x00000000000000000000b5f885d875c1c7a00b6fcf4b4f988e1420bbe0e6a28e",
    },
  };

  const V3_STATUS = {
    server_version: "stacks-blockchain-api v9.10.2 (HEAD:fbc7c20)",
    status: "ready",
    chain_tip: {
      block_height: 9686060,
      block_hash: "0x572addc7a92c6b8226b496fc378bb4b395a7064dffe043a6085b94850bf63a8a",
      index_block_hash: "0x26305d8dbe173a7c3c928468e53a34cf754aab9641a3eeb7f3f87d61a9be1458",
      burn_block_height: 979497,
    },
  };

  function stubHiro() {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      urls.push(url);
      const path = new URL(url).pathname;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status });

      if (path === "/extended/v3/blocks/120000" || path === `/extended/v3/blocks/${BLOCK_HASH}`) {
        return json(V3_BLOCK);
      }
      if (path === "/extended/v3/blocks/9686057") {
        return json({ ...V3_BLOCK_LIST_ROW, parent_block: V3_BLOCK.parent_block, execution_cost: V3_BLOCK.execution_cost });
      }
      if (path === "/extended/v3/blocks") {
        return json({
          total: 9686057,
          limit: 1,
          cursor: { next: "9686056", previous: null, current: "9686057" },
          results: [V3_BLOCK_LIST_ROW],
        });
      }
      if (path === "/extended") return json(V3_STATUS);
      throw new Error(`Unexpected URL in test stub: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return urls;
  }

  describe("HiroApiService on the v3 block and status endpoints", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("maps a v3 block onto BlockInfo with one request", async () => {
      const urls = stubHiro();
      const block = await new HiroApiService("mainnet").getBlockByHeight(120000);

      expect(urls.map((u) => new URL(u).pathname)).toEqual(["/extended/v3/blocks/120000"]);
      expect(block).toMatchObject({
        hash: BLOCK_HASH,
        height: 120000,
        canonical: true,
        burn_block_hash: "0x000000000000000000012e80618aa4de0e8100433835ffff3560acbb5fcb2758",
        burn_block_height: 806632,
        burn_block_time: 1694111809,
        parent_block_hash: "0x5c72dfbdebd3a8af3e1d6eb5bf2f97b8c324b151b3e81a740bbeb962c9fc53d6",
        tx_count: 67,
        execution_cost_read_count: 14873,
        execution_cost_runtime: 323878677,
        execution_cost_write_length: 197167,
      });
    });

    it("reads a block by hash through the same v3 route", async () => {
      const urls = stubHiro();
      const block = await new HiroApiService("mainnet").getBlockByHash(BLOCK_HASH);
      expect(urls.map((u) => new URL(u).pathname)).toEqual([`/extended/v3/blocks/${BLOCK_HASH}`]);
      expect(block.height).toBe(120000);
      expect(block.tx_count).toBe(67);
    });

    it("leaves fields that list rows omit undefined", async () => {
      stubHiro();
      const page = await new HiroApiService("mainnet").getBlocks({ limit: 1 });

      expect(page.total).toBe(9686057);
      expect(page.results[0]).toMatchObject({
        height: 9686057,
        tx_count: 3,
        burn_block_height: 979497,
      });
      expect(page.results[0].burn_block_time).toBeUndefined();
      expect(page.results[0].parent_block_hash).toBeUndefined();
      expect(page.results[0].execution_cost_runtime).toBeUndefined();
    });

    it("getLatestBlock follows the list head with a full block read", async () => {
      const urls = stubHiro();
      const block = await new HiroApiService("mainnet").getLatestBlock();

      expect(urls.map((u) => new URL(u).pathname)).toEqual([
        "/extended/v3/blocks",
        "/extended/v3/blocks/9686057",
      ]);
      expect(block.height).toBe(9686057);
      expect(block.execution_cost_runtime).toBe(323878677);
    });

    it("reads network status from /extended with burn_block_height on the tip", async () => {
      const urls = stubHiro();
      const status = await new HiroApiService("mainnet").getNetworkStatus();

      expect(new URL(urls[0]).pathname).toBe("/extended");
      expect(status.status).toBe("ready");
      expect(status.chain_tip).toEqual({
        block_height: 9686060,
        block_hash: "0x572addc7a92c6b8226b496fc378bb4b395a7064dffe043a6085b94850bf63a8a",
        index_block_hash: "0x26305d8dbe173a7c3c928468e53a34cf754aab9641a3eeb7f3f87d61a9be1458",
        burn_block_height: 979497,
      });
    });
  });
});

// Formerly hiro-api-v3-contracts.test.ts
describe("hiro-api-v3-contracts", () => {
  // Hiro is retiring /extended/v1/contract/* in favour of
  // /extended/v3/smart-contracts/* and /extended/v2/smart-contracts/{id}/logs
  // (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
  // These responses were recorded from api.hiro.so on 2026-12-10 and are fed
  // through HiroApiService to check that callers still get the v1-shaped values.


  const BNS = "SP000000000000000000002Q6VF78.bns";

  // /extended/v3/smart-contracts/{id} for the BNS contract.
  const V3_CONTRACT = {
    contract_id: BNS,
    clarity_version: 1,
    tx_id: "0xd8a9a4528ae833e1894eee676af8d218f8facbf95e166472df2c1a64219b5dfb",
    block: {
      height: 1,
      hash: "0x6b2c809627f2fd19991d8eb6ae034cb4cce1e1fc714aa77351506b5af1f8248e",
      index_hash: "0x918697ef63f9d8bdf844c3312b299e72a231cde542f3173f7755bb8c1cdaf3a7",
      time: 1610643248,
      time_iso: "2021-01-14T16:54:08.000Z",
      tx_index: 5,
    },
    bitcoin_block: { height: 666053, time: 1610645304, time_iso: "2021-01-14T17:28:24.000Z" },
  };

  const INTERFACE = {
    functions: [
      { name: "name-register", access: "public", args: [], outputs: { type: "(response bool uint)" } },
    ],
    variables: [],
    maps: [],
    fungible_tokens: [],
    non_fungible_tokens: [],
  };

  // /extended/v2/smart-contracts/{id}/logs?limit=2, first row trimmed.
  const V2_LOGS = {
    limit: 2,
    offset: 0,
    total: 477684,
    next_cursor: null,
    prev_cursor: "9347881:2147483647:1:0",
    cursor: "9348078:2147483647:2:0",
    results: [
      {
        event_index: 0,
        event_type: "smart_contract_log",
        tx_id: "0xe235d59db6c8cb58e74fca10277de051fe3f6829ee7a19492504facd24cf3fcc",
        contract_log: {
          contract_id: BNS,
          topic: "print",
          value: { hex: "0x0c000000010a6174746163686d656e74", repr: "(tuple (attachment u477610))" },
        },
      },
    ],
  };

  function stubHiro() {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      urls.push(url);
      const path = new URL(url).pathname;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status });

      if (path === `/extended/v3/smart-contracts/${BNS}`) return json(V3_CONTRACT);
      if (path.startsWith("/extended/v3/smart-contracts/")) {
        return json(
          { statusCode: 404, error: "Not Found", message: "Smart contract not found" },
          404
        );
      }
      if (path === "/v2/contracts/interface/SP000000000000000000002Q6VF78/bns") {
        return json(INTERFACE);
      }
      if (path === `/extended/v2/smart-contracts/${BNS}/logs`) return json(V2_LOGS);
      throw new Error(`Unexpected URL in test stub: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return urls;
  }

  describe("HiroApiService on the v3/v2 contract endpoints", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("maps a v3 smart-contract record onto ContractInfo with one request", async () => {
      const urls = stubHiro();
      const info = await new HiroApiService("mainnet").getContractInfo(BNS);

      expect(urls).toHaveLength(1);
      expect(new URL(urls[0]).pathname).toBe(`/extended/v3/smart-contracts/${BNS}`);
      expect(new URL(urls[0]).search).toBe("");
      expect(info).toEqual({
        tx_id: "0xd8a9a4528ae833e1894eee676af8d218f8facbf95e166472df2c1a64219b5dfb",
        contract_id: BNS,
        block_height: 1,
      });
    });

    it("reads the contract interface from the node's v2 route", async () => {
      const urls = stubHiro();
      const iface = await new HiroApiService("mainnet").getContractInterface(BNS);

      expect(urls.map((u) => new URL(u).pathname)).toEqual([
        "/v2/contracts/interface/SP000000000000000000002Q6VF78/bns",
      ]);
      expect(iface).toEqual(INTERFACE);
    });

    it("surfaces a 404 for a contract with no successful deploy", async () => {
      stubHiro();
      const api = new HiroApiService("mainnet");
      await expect(
        api.getContractInfo("SP38N9EPEH810N0EK98CEHE9SSJ4TQZP5H5YEM44W.nonexistent-contract-xyz")
      ).rejects.toSatisfy((error: unknown) => isNotFoundError(error));
    });

    it("reads contract events from the v2 logs route with limit/offset and total", async () => {
      const urls = stubHiro();
      const page = await new HiroApiService("mainnet").getContractEvents(BNS, {
        limit: 2,
        offset: 0,
      });

      const url = new URL(urls[0]);
      expect(url.pathname).toBe(`/extended/v2/smart-contracts/${BNS}/logs`);
      expect(url.searchParams.get("limit")).toBe("2");
      expect(page.total).toBe(477684);
      expect(page.results).toHaveLength(1);
      expect(page.results[0]).toMatchObject({
        event_type: "smart_contract_log",
        tx_id: "0xe235d59db6c8cb58e74fca10277de051fe3f6829ee7a19492504facd24cf3fcc",
      });
    });
  });
});

// Formerly hiro-api-v3-principals.test.ts
describe("hiro-api-v3-principals", () => {
  // Hiro is retiring /extended/v1/address/* in favour of /extended/v3/principals/*
  // (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
  // These responses were recorded from api.hiro.so on 2026-12-07 for ADDR and are
  // fed through HiroApiService to check that callers still get the v1-shaped values.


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
        default: {
          // SIP-010 get-balance on token-alex: (ok u2412565080).
          if (url.pathname.endsWith("/token-alex/get-balance")) {
            body = { okay: true, result: cvToHex(responseOkCV(uintCV(2412565080n))) };
            break;
          }
          // Contract interfaces: the fungible tokens each contract defines.
          const prefix = "/v2/contracts/interface/";
          if (url.pathname.startsWith(prefix)) {
            const contractName = url.pathname.slice(prefix.length).split("/")[1];
            const tokens: Record<string, string[]> = {
              "sbtc-token": ["sbtc-token", "sbtc-token-locked"],
              "welshcorgicoin-token": ["welshcorgicoin"],
              "not-held": ["not-held"],
              "token-alex": ["alex", "alex-locked"],
            };
            body = { fungible_tokens: (tokens[contractName] ?? []).map((name) => ({ name })) };
            break;
          }
          return new Response(JSON.stringify({ message: "unexpected path" }), { status: 404 });
        }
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

    it("asks a contract with several tokens and none named after it through get-balance", async () => {
      const urls = stubHiro();
      const balance = await new HiroApiService("mainnet").getTokenBalance(
        ADDR,
        "SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM.token-alex"
      );
      expect(balance).toBe("2412565080");
      expect(urls.some((u) => u.includes("/balances/ft"))).toBe(false);
    });

    it("returns the sBTC balance, not sbtc-token-locked listed before it", async () => {
      stubHiro();
      const fetchMock = vi.mocked(fetch);
      const inner = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/balances/ft")) {
          return new Response(
            JSON.stringify({
              total: 2,
              limit: 200,
              cursor: { next: null, previous: null, current: null },
              results: [
                { asset_identifier: `${SBTC}::sbtc-token-locked`, balance: "900000" },
                { asset_identifier: `${SBTC}::sbtc-token`, balance: "1000" },
              ],
            }),
            { status: 200 }
          );
        }
        return inner(input as never);
      });
      expect(await new HiroApiService("mainnet").getTokenBalance(ADDR, SBTC)).toBe("1000");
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
});

// Formerly hiro-api-v3-tokens.test.ts
describe("hiro-api-v3-tokens", () => {
  // Token routes moved to v3 (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
  // v1 /tokens/ft/{contract}/holders returned an empty list for a bare contract id,
  // and v1 /tokens/nft/history 400s without a token `value`. Response bodies below
  // follow api.hiro.so as checked on 2026-12-08.


  const ADDR = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
  const SBTC = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
  const EAGLES = "SP35A2J9JBTPSS9WA9XZAPRX8FB3245XXG7CZ0ZM2.early-eagles-v2";

  type Route = (url: URL) => unknown;

  function mockFetch(routes: Array<[RegExp, Route]>) {
    const calls: URL[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      calls.push(url);
      for (const [re, handler] of routes) {
        if (re.test(url.pathname)) {
          return new Response(JSON.stringify(handler(url)), { status: 200 });
        }
      }
      return new Response(`unexpected ${url.pathname}`, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    return calls;
  }

  function iface(ft: string[], nft: string[]) {
    return {
      functions: [],
      variables: [],
      maps: [],
      fungible_tokens: ft.map((name) => ({ name })),
      non_fungible_tokens: nft.map((name) => ({ name, type: "uint128" })),
    };
  }

  /** A v3 page cut from `rows` by the request's cursor (row index) and limit. */
  function pageOf<T>(rows: T[], url: URL) {
    const limit = Number(url.searchParams.get("limit"));
    const start = Number(url.searchParams.get("cursor") ?? 0);
    const end = Math.min(start + limit, rows.length);
    return {
      total: rows.length,
      limit,
      cursor: { next: end < rows.length ? String(end) : null, previous: null, current: String(start) },
      results: rows.slice(start, end),
    };
  }

  afterEach(() => vi.unstubAllGlobals());

  describe("getTokenHolders (v3)", () => {
    const holders = Array.from({ length: 450 }, (_, i) => ({
      principal: `SP${String(i).padStart(3, "0")}`,
      balance: String(1000 - i),
    }));

    it("resolves a bare contract id to contract::asset and maps principal to address", async () => {
      const calls = mockFetch([
        [/\/v2\/contracts\/interface\//, () => iface(["sbtc-token"], [])],
        [/\/extended\/v3\/tokens\/ft\/.+\/holders$/, (u) => pageOf(holders, u)],
      ]);
      const r = await new HiroApiService("mainnet").getTokenHolders(SBTC, { limit: 2 });
      expect(r.total).toBe(450);
      expect(r.results).toEqual([
        { address: "SP000", balance: "1000" },
        { address: "SP001", balance: "999" },
      ]);
      const holdersCall = calls.find((u) => u.pathname.includes("/holders"))!;
      expect(decodeURIComponent(holdersCall.pathname)).toBe(
        `/extended/v3/tokens/ft/${SBTC}::sbtc-token/holders`
      );
    });

    it("uses a full asset identifier as given, without reading the interface", async () => {
      const calls = mockFetch([[/\/holders$/, (u) => pageOf(holders, u)]]);
      await new HiroApiService("mainnet").getTokenHolders(`${SBTC}::sbtc-token`, { limit: 1 });
      expect(calls.some((u) => u.pathname.includes("/v2/contracts/interface/"))).toBe(false);
    });

    it("applies an offset across 200-row pages", async () => {
      const calls = mockFetch([
        [/\/v2\/contracts\/interface\//, () => iface(["sbtc-token"], [])],
        [/\/holders$/, (u) => pageOf(holders, u)],
      ]);
      const r = await new HiroApiService("mainnet").getTokenHolders(SBTC, { limit: 3, offset: 399 });
      expect(r.results.map((h) => h.address)).toEqual(["SP399", "SP400", "SP401"]);
      const sizes = calls.filter((u) => u.pathname.endsWith("/holders")).map((u) => u.searchParams.get("limit"));
      expect(sizes.every((s) => Number(s) <= 200)).toBe(true);
    });

    it("picks the token named like the contract when there are several (sBTC)", async () => {
      const calls = mockFetch([
        [/\/v2\/contracts\/interface\//, () => iface(["sbtc-token", "sbtc-token-locked"], [])],
        [/\/holders$/, (u) => pageOf(holders, u)],
      ]);
      await new HiroApiService("mainnet").getTokenHolders(SBTC, { limit: 1 });
      const holdersCall = calls.find((u) => u.pathname.includes("/holders"))!;
      expect(decodeURIComponent(holdersCall.pathname)).toContain(`${SBTC}::sbtc-token/holders`);
    });

    it("asks for the asset name when several tokens and none is named like the contract", async () => {
      mockFetch([[/\/v2\/contracts\/interface\//, () => iface(["a", "b"], [])]]);
      await expect(new HiroApiService("mainnet").getTokenHolders(SBTC)).rejects.toThrow(
        /defines 2 fungible tokens \(a, b\); pass one as .*::<name>/
      );
    });

    it("refuses a contract with no fungible token", async () => {
      mockFetch([[/\/v2\/contracts\/interface\//, () => iface([], ["x"])]]);
      await expect(new HiroApiService("mainnet").getTokenHolders(SBTC)).rejects.toThrow(
        /defines no fungible token/
      );
    });
  });

  describe("getNftHoldings (v3)", () => {
    const nfts = [
      { asset_identifier: `${EAGLES}::early-eagle`, value: { hex: "0x010000000000000000000000000000003f", repr: "u63" } },
    ];

    it("lists holdings without a filter", async () => {
      const calls = mockFetch([[/\/balances\/nft$/, (u) => pageOf(nfts, u)]]);
      const r = await new HiroApiService("mainnet").getNftHoldings(ADDR, { limit: 20 });
      expect(r.results).toEqual(nfts);
      const call = calls[0];
      expect(call.pathname).toBe(`/extended/v3/principals/${ADDR}/balances/nft`);
      expect(call.searchParams.has("asset_identifier")).toBe(false);
    });

    it("filters by collection with the resolved asset identifier", async () => {
      const calls = mockFetch([
        [/\/v2\/contracts\/interface\//, () => iface([], ["early-eagle"])],
        [/\/balances\/nft$/, (u) => pageOf(nfts, u)],
      ]);
      await new HiroApiService("mainnet").getNftHoldings(ADDR, { collection: EAGLES });
      const call = calls.find((u) => u.pathname.endsWith("/balances/nft"))!;
      expect(call.searchParams.get("asset_identifier")).toBe(`${EAGLES}::early-eagle`);
    });
  });

  describe("getNftHistory (v3)", () => {
    it("reads one token's history from the v3 route", async () => {
      const event = {
        sender: null,
        recipient: ADDR,
        transaction: { tx_id: "0xcff2ab2f", event_index: 0 },
        block: { height: 9447750, hash: "0xfeef", time: 1794221252, time_iso: "2026-11-09T10:47:32.000Z" },
      };
      const calls = mockFetch([
        [/\/v2\/contracts\/interface\//, () => iface([], ["early-eagle"])],
        [/\/history$/, (u) => pageOf([event], u)],
      ]);
      const r = await new HiroApiService("mainnet").getNftHistory(EAGLES, 63, { limit: 20 });
      expect(r.assetIdentifier).toBe(`${EAGLES}::early-eagle`);
      expect(r.total).toBe(1);
      expect(r.results[0].recipient).toBe(ADDR);
      const call = calls.find((u) => u.pathname.endsWith("/history"))!;
      expect(decodeURIComponent(call.pathname)).toBe(
        `/extended/v3/tokens/nft/${EAGLES}::early-eagle/63/history`
      );
    });
  });
});

// Formerly hiro-api-v3-transactions.test.ts
describe("hiro-api-v3-transactions", () => {
  // Hiro is retiring /extended/v1/tx/* in favour of /extended/v3/transactions/*
  // and /extended/v3/mempool/transactions
  // (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
  // These responses were recorded from api.hiro.so on 2026-12-10 and are fed
  // through HiroApiService to check that callers still get the v1-shaped values.


  const CONFIRMED_TXID = "0xbf94e8e05defeced20267ae4e665aa37c77cf1740ae2cbf64842b9b28e2dd3ff";
  const PENDING_TXID = "0x1768c9d4d8f0727e48c2a7f264525bc942a7628cf0e5d3cd4a6489d86ecf523f";
  const SENDER = "SP21EK0KSQG7HEHBGCVRJGPGFMV8SCA2B85X01DK2";

  // /extended/v3/transactions/{id}?include=result,post_conditions for a
  // confirmed contract call (block 120000), trimmed to the fields we read.
  const V3_CONFIRMED_TX = {
    tx_id: CONFIRMED_TXID,
    sender: { address: "SPA839TXE884PH36KPF1V9ZDBP08ZJZM2DD8YX2J", nonce: 0 },
    sponsor: null,
    fee_rate: "200",
    block: {
      height: 120000,
      hash: "0x4a73e8e987d1dd659229282f9f2a0733434094ba450aaf56cd84a67f458068b1",
      index_hash: "0x7946d9f5ec9f9cb11c39a22f7f2aaa0760313eb4285272e6c5ecd462dc5b34b0",
      time: 1694111809,
      time_iso: "2023-09-07T18:36:49.000Z",
      tx_index: 66,
    },
    bitcoin_block: { height: 806632, time: 1694111809, time_iso: "2023-09-07T18:36:49.000Z" },
    status: "success",
    event_count: 0,
    type: "contract_call",
    contract_call: {
      contract_id: "SP000000000000000000002Q6VF78.bns",
      function_name: "name-renewal",
    },
    post_condition_mode: "deny",
    post_conditions: [],
    result: { hex: "0x0703", repr: "(ok true)" },
  };

  // Same route for a transaction still in the mempool.
  const V3_PENDING_TX = {
    tx_id: PENDING_TXID,
    sender: { address: SENDER, nonce: 971544 },
    sponsor: null,
    fee_rate: "417",
    receipt_time: 1796870167,
    receipt_time_iso: "2026-12-10T02:36:07.000Z",
    receipt_block_height: 9686057,
    status: "pending",
    replaced_by_tx_id: null,
    type: "contract_call",
    contract_call: {
      contract_id: `${SENDER}.blocksurvey-proof-of-submission`,
      function_name: "proof-of-submission",
    },
    post_condition_mode: "deny",
    post_conditions: [],
  };

  const MEMPOOL_ROWS = [
    {
      tx_id: PENDING_TXID,
      sender: { address: SENDER, nonce: 971544 },
      sponsor: null,
      fee_rate: "417",
      receipt_time: 1796870167,
      receipt_time_iso: "2026-12-10T02:36:07.000Z",
      receipt_block_height: 9686057,
      status: "pending",
      type: "contract_call",
      contract_call: {
        contract_id: `${SENDER}.blocksurvey-proof-of-submission`,
        function_name: "proof-of-submission",
      },
    },
    {
      tx_id: "0xf5f3bbea0d69a68713f74b85c93d4e6545c6976dd54e48de2806f110378ba428",
      sender: { address: "SP3SBQ9PZEMBNBAWTR7FRPE3XK0EFW9JWVX4G80S2", nonce: 3788586 },
      sponsor: { address: "SP000013DA8672SJ8FMNDV50D6MNM0NMZT5BQE", nonce: 1044 },
      fee_rate: "180",
      receipt_time: 1796870163,
      receipt_time_iso: "2026-12-10T02:36:03.000Z",
      receipt_block_height: 9686057,
      status: "pending",
      type: "token_transfer",
      token_transfer: {
        recipient: "SP3XXK8BG5X7CRH7W07RRJK3JZJXJ799WX3Y0SMCR",
        amount: "1",
      },
    },
  ];

  // Two cursor pages of 2 rows each, so windowing has to walk.
  const MEMPOOL_PAGE_1 = {
    total: 4,
    limit: 50,
    cursor: { next: "1796870163:0xf5f3", previous: null, current: "1796870167:0x1768" },
    results: MEMPOOL_ROWS,
  };
  const MEMPOOL_PAGE_2 = {
    total: 4,
    limit: 50,
    cursor: { next: null, previous: "1796870167:0x1768", current: "1796870160:0xaaaa" },
    results: [
      {
        tx_id: "0xaaaa000000000000000000000000000000000000000000000000000000000001",
        sender: { address: "SP3XXK8BG5X7CRH7W07RRJK3JZJXJ799WX3Y0SMCR", nonce: 12 },
        sponsor: null,
        fee_rate: "250",
        receipt_time: 1796870160,
        receipt_time_iso: "2026-12-10T02:36:00.000Z",
        status: "pending",
        type: "token_transfer",
        token_transfer: { recipient: SENDER, amount: "5000" },
      },
      {
        tx_id: "0xbbbb000000000000000000000000000000000000000000000000000000000002",
        sender: { address: "SP3XXK8BG5X7CRH7W07RRJK3JZJXJ799WX3Y0SMCR", nonce: 13 },
        sponsor: null,
        fee_rate: "250",
        receipt_time: 1796870159,
        receipt_time_iso: "2026-12-10T02:35:59.000Z",
        status: "pending",
        type: "contract_call",
        contract_call: {
          contract_id: "SP000000000000000000002Q6VF78.bns",
          function_name: "name-register",
        },
      },
    ],
  };

  function stubHiro() {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      urls.push(url);
      const path = new URL(url).pathname;
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status });

      if (path === `/extended/v3/transactions/${CONFIRMED_TXID}`) return json(V3_CONFIRMED_TX);
      if (path === `/extended/v3/transactions/${PENDING_TXID}`) return json(V3_PENDING_TX);
      if (path.startsWith("/extended/v3/transactions/")) {
        return json({ statusCode: 404, error: "Not Found", message: "Transaction not found" }, 404);
      }
      if (path === "/extended/v3/mempool/transactions" || path.endsWith("/mempool/transactions")) {
        return json(new URL(url).searchParams.get("cursor") ? MEMPOOL_PAGE_2 : MEMPOOL_PAGE_1);
      }
      throw new Error(`Unexpected URL in test stub: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return urls;
  }

  describe("HiroApiService on the v3 transaction endpoints", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("maps a confirmed v3 transaction onto the v1 Transaction shape", async () => {
      const urls = stubHiro();
      const tx = await new HiroApiService("mainnet").getTransaction(CONFIRMED_TXID);

      expect(new URL(urls[0]).pathname).toBe(`/extended/v3/transactions/${CONFIRMED_TXID}`);
      expect(new URL(urls[0]).searchParams.get("include")).toBe("result,post_conditions");
      expect(tx).toMatchObject({
        tx_id: CONFIRMED_TXID,
        nonce: 0,
        fee_rate: "200",
        sender_address: "SPA839TXE884PH36KPF1V9ZDBP08ZJZM2DD8YX2J",
        sponsored: false,
        post_condition_mode: "deny",
        post_conditions: [],
        tx_status: "success",
        tx_type: "contract_call",
        block_height: 120000,
        burn_block_time: 1694111809,
        canonical: true,
        // Confirmed v3 transactions carry no receipt_time; block time stands in.
        receipt_time: 1694111809,
        receipt_time_iso: "2023-09-07T18:36:49.000Z",
        tx_result: { hex: "0x0703", repr: "(ok true)" },
      });
    });

    it("maps a pending v3 transaction, keeping its receipt time", async () => {
      stubHiro();
      const tx = await new HiroApiService("mainnet").getTransaction(PENDING_TXID);

      expect(tx.tx_status).toBe("pending");
      expect(tx.receipt_time).toBe(1796870167);
      expect(tx.block_height).toBeUndefined();
      expect(tx.tx_result).toBeUndefined();
    });

    it("accepts a txid without the 0x prefix", async () => {
      const urls = stubHiro();
      await new HiroApiService("mainnet").getTransaction(CONFIRMED_TXID.slice(2));
      expect(new URL(urls[0]).pathname).toBe(`/extended/v3/transactions/${CONFIRMED_TXID}`);
    });

    it("reports an unknown txid as not_found via getTransactionStatus", async () => {
      stubHiro();
      const status = await new HiroApiService("mainnet").getTransactionStatus(
        "0x0000000000000000000000000000000000000000000000000000000000000001"
      );
      expect(status).toEqual({ status: "not_found" });
    });

    it("maps mempool rows, including sponsor fields", async () => {
      stubHiro();
      const page = await new HiroApiService("mainnet").getMempoolTransactions({ limit: 2 });

      expect(page.total).toBe(4);
      expect(page.results).toHaveLength(2);
      expect(page.results[0]).toMatchObject({
        tx_id: PENDING_TXID,
        tx_status: "pending",
        tx_type: "contract_call",
        sender_address: SENDER,
        nonce: 971544,
        sponsored: false,
      });
      expect(page.results[1]).toMatchObject({
        tx_type: "token_transfer",
        sponsored: true,
        sponsor_address: "SP000013DA8672SJ8FMNDV50D6MNM0NMZT5BQE",
        sponsor_nonce: 1044,
      });
    });

    it("uses the per-principal mempool route for a sender filter", async () => {
      const urls = stubHiro();
      await new HiroApiService("mainnet").getMempoolTransactions({
        sender_address: SENDER,
        limit: 2,
      });
      expect(new URL(urls[0]).pathname).toBe(
        `/extended/v3/principals/${SENDER}/mempool/transactions`
      );
    });

    it("walks cursor pages to honour offset and limit", async () => {
      stubHiro();
      const page = await new HiroApiService("mainnet").getMempoolTransactions({
        limit: 2,
        offset: 3,
      });
      expect(page.results.map((tx) => tx.tx_id)).toEqual([
        "0xbbbb000000000000000000000000000000000000000000000000000000000002",
      ]);
    });

    it("keeps only the sender's own rows from the per-principal route", async () => {
      stubHiro();
      const api = new HiroApiService("mainnet");

      // The principal route also lists transfers the address receives: the
      // page-2 transfer from SP3XXK... to SENDER must not be reported as sent.
      const bySender = await api.getMempoolTransactions({ sender_address: SENDER });
      expect(bySender.total).toBe(1);
      expect(bySender.results.map((tx) => tx.tx_id)).toEqual([PENDING_TXID]);

      // SP3XXK... receives on page 1 and sends twice on page 2.
      const other = "SP3XXK8BG5X7CRH7W07RRJK3JZJXJ799WX3Y0SMCR";
      const byOther = await api.getMempoolTransactions({ sender_address: other, limit: 1, offset: 1 });
      expect(byOther.total).toBe(2);
      expect(byOther.results.map((tx) => tx.tx_id)).toEqual([
        "0xbbbb000000000000000000000000000000000000000000000000000000000002",
      ]);
      expect(byOther.results.every((tx) => tx.sender_address === other)).toBe(true);
    });

    it("keeps the rows a sponsor pays for, which other wallets send", async () => {
      stubHiro();
      const sponsor = "SP000013DA8672SJ8FMNDV50D6MNM0NMZT5BQE";
      const page = await new HiroApiService("mainnet").getMempoolTransactions({
        sponsor_address: sponsor,
      });
      expect(page.total).toBe(1);
      expect(page.results).toHaveLength(1);
      expect(page.results[0]).toMatchObject({ sponsored: true, sponsor_address: sponsor });
      expect(page.results[0].sender_address).not.toBe(sponsor);
    });

    it("stops after the first page when the offset is past the mempool total", async () => {
      const urls = stubHiro();
      const page = await new HiroApiService("mainnet").getMempoolTransactions({ offset: 10 });
      expect(urls).toHaveLength(1);
      expect(page).toEqual({ limit: 20, offset: 10, total: 4, results: [] });
    });

    it("throws instead of walking past the page bound", async () => {
      let calls = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          calls++;
          return new Response(
            JSON.stringify({
              total: 100000,
              limit: 50,
              cursor: { next: `c${calls}`, previous: null, current: `c${calls - 1}` },
              results: MEMPOOL_ROWS,
            }),
            { status: 200 }
          );
        })
      );
      const api = new HiroApiService("mainnet");

      await expect(api.getMempoolTransactions({ offset: 5000 })).rejects.toThrow(/more than 20 pages/);
      expect(calls).toBe(20);

      calls = 0;
      await expect(api.getMempoolTransactions({ sender_address: SENDER })).rejects.toThrow(
        /more than 20 pages/
      );
      expect(calls).toBe(20);
    });
  });
});
