import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  HiroApiService,
  mapV3StxBalance,
  mapV3Nonces,
  mapV3PrincipalTransaction,
} from "../../src/services/hiro-api.js";

/**
 * Hiro v1 -> v3 principal migration tests.
 *
 * Fixtures below are responses RECORDED LIVE from api.hiro.so on 2026-12-04
 * for principal SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4 (the sBTC token
 * deployer). The matching v1 responses for the same principal were recorded
 * at the same time and the expected values below are the v1 values, so these
 * tests prove callers get the same values from v3 as they did from v1.
 *
 * Known lossy fields (documented in the migration guide, no v3 equivalent):
 * per-token and STX total_sent / total_received counters, and the STX
 * total_fees_sent counter. The mappers default them to "0". No caller in
 * this repo reads them (only `balance` and `locked` are used).
 *
 * One exception: no live principal with locked STX could be found for the
 * `locked` branch (pox-5 locks no longer surface on balances/stx for the
 * principals probed), so the locked-STX case uses the recorded response with
 * its `locked` object filled in per the guide's documented field names.
 */

const PRINCIPAL = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4";

// --- recorded v3 fixtures -------------------------------------------------

const v3Stx = {
  balance: "1965379994",
  available: "1965379994",
  locked: null,
  mempool: null,
};

const v3FtPage1 = {
  total: 4,
  limit: 2,
  cursor: {
    next: "154000:SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX",
    previous: null,
    current:
      "999000000:SP14XEKF7G8Q4WFYBSE77XSDMM67GTVF95R4V680.pixelstacks::PXS",
  },
  results: [
    {
      asset_identifier:
        "SP14XEKF7G8Q4WFYBSE77XSDMM67GTVF95R4V680.pixelstacks::PXS",
      balance: "999000000",
    },
    {
      asset_identifier:
        "SP1T0VY3DNXRVP6HBM75DFWW0199CR0X15PC1D81B.teiko-token-stxcity::Teiko",
      balance: "10000000",
    },
  ],
};

const v3FtPage2 = {
  total: 4,
  limit: 2,
  cursor: {
    next: null,
    previous:
      "999000000:SP14XEKF7G8Q4WFYBSE77XSDMM67GTVF95R4V680.pixelstacks::PXS",
    current:
      "154000:SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX",
  },
  results: [
    {
      asset_identifier:
        "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX",
      balance: "154000",
    },
    {
      asset_identifier:
        "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
      balance: "129",
    },
  ],
};

const v3Nft = {
  total: 2,
  limit: 5,
  cursor: { next: null, previous: null, current: "1371375:2147483647:1:866" },
  results: [
    {
      asset_identifier:
        "SP2KGVFHAQDQPS95ZSF9Y4KN2C04V859C8Z76VW99.stdao::ststx",
      value: { hex: "0x0100000000000000000000000000000363", repr: "u867" },
    },
    {
      asset_identifier:
        "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.ALEX-voucher::ALEX-voucher",
      value: { hex: "0x010000000000000000000000000000fd83", repr: "u64899" },
    },
  ],
};

const v3Nonces = {
  next_nonce: 3833,
  last_confirmed_nonce: 3832,
  mempool: { last_nonce: null, pending_nonces: [], missing_nonces: [] },
};

const v3Txs = {
  total: 3861,
  limit: 2,
  cursor: {
    next: "6483048:2147483647:3",
    previous: null,
    current: "8681937:2147483647:0",
  },
  results: [
    {
      transaction: {
        tx_id:
          "0xc2f1cefb6e463507fcdd00d8cf9f13a3c2166bdf3471735b62d45542152009f8",
        sender: {
          address: "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9",
          nonce: 44486,
        },
        sponsor: null,
        fee_rate: "300000",
        block: {
          height: 8681937,
          hash: "0x26518e777534bd0db335548be9bd7e9451f832fb7d7ac8df6b56134a92ccfc30",
          index_hash:
            "0x64285d8034199c0d39717e310fd2774ca5592f6913b8c76dfb381f3c64b909aa",
          time: 1785585728,
          time_iso: "2026-08-01T12:02:08.000Z",
          tx_index: 0,
        },
        bitcoin_block: {
          height: 960559,
          time: 1785585383,
          time_iso: "2026-08-01T11:56:23.000Z",
        },
        status: "success",
        event_count: 1,
        type: "token_transfer",
        token_transfer: {
          recipient: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4",
          amount: "385513100",
          memo: {
            hex: "0x00000000000000000000000000000000000000000000000000000000000000000000",
            repr: "",
          },
        },
      },
      involvement: "affected",
      balance_changes: {
        stx: { sent: "0", received: "385513100", net: "385513100" },
      },
      affected_balances: { stx: true, ft: false, nft: false },
    },
    {
      transaction: {
        tx_id:
          "0x577a7cfac2e54b0f5c29832730234a28dcfcce0b610c393baba5e3971c4c60c9",
        sender: {
          address: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4",
          nonce: 3832,
        },
        sponsor: null,
        fee_rate: "1512",
        block: {
          height: 6483838,
          hash: "0xf48e2676cb72c3b6924a4e79003366e3a21009561d9fa4710f698370697ba471",
          index_hash:
            "0x7d60072aec9a1823462f47208a9c5961d8ca696e0fbd3736ef08388d9bde61b3",
          time: 1770820783,
          time_iso: "2026-02-11T14:39:43.000Z",
          tx_index: 0,
        },
        bitcoin_block: {
          height: 936060,
          time: 1770820672,
          time_iso: "2026-02-11T14:37:52.000Z",
        },
        status: "success",
        event_count: 1,
        type: "contract_call",
        contract_call: {
          contract_id:
            "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-bootstrap-signers",
          function_name: "rotate-keys-wrapper",
        },
      },
      involvement: "sender",
      balance_changes: {},
      affected_balances: { stx: false, ft: false, nft: false },
    },
  ],
};

const v3Inbound = {
  total: 10,
  limit: 2,
  cursor: {
    next: "2869893:2147483647:0:0",
    previous: null,
    current: "8681937:2147483647:0:0",
  },
  results: [
    {
      sender: "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9",
      recipient: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4",
      amount: "385513100",
      memo: {
        hex: "0x00000000000000000000000000000000000000000000000000000000000000000000",
        repr: "",
      },
      transaction: {
        tx_id:
          "0xc2f1cefb6e463507fcdd00d8cf9f13a3c2166bdf3471735b62d45542152009f8",
        event_index: 0,
      },
      block: {
        height: 8681937,
        hash: "0x26518e777534bd0db335548be9bd7e9451f832fb7d7ac8df6b56134a92ccfc30",
        index_hash:
          "0x64285d8034199c0d39717e310fd2774ca5592f6913b8c76dfb381f3c64b909aa",
        time: 1785585728,
        time_iso: "2026-08-01T12:02:08.000Z",
        tx_index: 0,
      },
    },
    {
      sender: "SP3N7TT3EBHAH2976ZBCMGF8H62DJ9AXXW9XE5S80",
      recipient: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4",
      amount: "100",
      memo: {
        hex: "0x61697264726f70737461636b732e636f6d202d2041697264726f70202331",
        repr: "airdropstacks.com - Airdrop #1",
      },
      transaction: {
        tx_id:
          "0x9cd4aee98686d4f4ad80d0eb658ceb2916ba866a46ef29f969abe52b4bd9c9f7",
        event_index: 370,
      },
      block: {
        height: 3547903,
        hash: "0x3590b8b155f813db5a6eb7a137b8a639ff6fe4b68ba1ef206cade1d2f33658cb",
        index_hash:
          "0xa70adee29b3c4f28f7d6d65a1c3a43aa26dca1a536531ceef05c1e0f0c3941ef",
        time: 1757970185,
        time_iso: "2025-09-15T21:03:05.000Z",
        tx_index: 0,
      },
    },
  ],
};

// --- recorded v1 values for the same principal, same day (expected values) --

const v1StxBalance = "1965379994";
const v1FtBalances: Record<string, string> = {
  "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token": "129",
  "SP14XEKF7G8Q4WFYBSE77XSDMM67GTVF95R4V680.pixelstacks::PXS": "999000000",
  "SP1T0VY3DNXRVP6HBM75DFWW0199CR0X15PC1D81B.teiko-token-stxcity::Teiko":
    "10000000",
  "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.RALEX::rALEX": "154000",
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("hiro-api v3 principal migration", () => {
  const requestedUrls: string[] = [];
  let api: HiroApiService;

  beforeEach(() => {
    requestedUrls.length = 0;
    api = new HiroApiService("mainnet");
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/balances/stx")) return jsonResponse(v3Stx);
      if (url.includes("/balances/ft")) {
        return jsonResponse(url.includes("cursor=") ? v3FtPage2 : v3FtPage1);
      }
      if (url.includes("/balances/nft")) return jsonResponse(v3Nft);
      if (url.includes("/nonces")) return jsonResponse(v3Nonces);
      if (url.includes("/transactions")) return jsonResponse(v3Txs);
      if (url.includes("/transfers/stx/inbound")) return jsonResponse(v3Inbound);
      throw new Error(`unexpected fetch URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls only v3 principals endpoints, never the v1 address endpoints", async () => {
    await api.getAccountBalances(PRINCIPAL);
    await api.getStxBalance(PRINCIPAL);
    await api.getNonceInfo(PRINCIPAL);
    await api.getAccountTransactions(PRINCIPAL, { limit: 1 });
    await api.getStackerInfo(PRINCIPAL);
    expect(requestedUrls.length).toBeGreaterThan(0);
    for (const url of requestedUrls) {
      expect(url).toContain("/extended/v3/principals/");
      expect(url).not.toContain("extended/v1/address");
    }
  });

  it("getStxBalance returns the same balance as v1 (locked null -> zero lock)", async () => {
    const balance = await api.getStxBalance(PRINCIPAL);
    expect(balance.balance).toBe(v1StxBalance);
    expect(balance.locked).toBe("0");
    expect(balance.lock_height).toBe(0);
    expect(balance.lock_tx_id).toBe("");
    expect(balance.burnchain_lock_height).toBe(0);
    expect(balance.burnchain_unlock_height).toBe(0);
  });

  it("mapV3StxBalance maps a locked PoX balance to the v1 fields", () => {
    const locked = mapV3StxBalance({
      ...v3Stx,
      locked: {
        amount: "5000000000000",
        lock_tx_id:
          "0x1111111111111111111111111111111111111111111111111111111111111111",
        stacks_lock_height: 8500000,
        burn_lock_height: 950000,
        burn_unlock_height: 960000,
        pox_version: "pox5",
      },
    });
    expect(locked.balance).toBe(v1StxBalance);
    expect(locked.locked).toBe("5000000000000");
    expect(locked.lock_height).toBe(8500000);
    expect(locked.lock_tx_id).toBe(
      "0x1111111111111111111111111111111111111111111111111111111111111111"
    );
    expect(locked.burnchain_lock_height).toBe(950000);
    expect(locked.burnchain_unlock_height).toBe(960000);
  });

  it("getAccountBalances rebuilds the v1 map from stx + two FT pages + NFT counts", async () => {
    const balances = await api.getAccountBalances(PRINCIPAL);

    // STX matches the v1 value for the same principal.
    expect(balances.stx.balance).toBe(v1StxBalance);

    // All four FTs found across the two cursor pages, same balances as v1.
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(4);
    for (const [asset, balance] of Object.entries(v1FtBalances)) {
      expect(balances.fungible_tokens[asset]?.balance).toBe(balance);
    }

    // NFT: one row per instance in v3 -> per-collection count of 1, as in v1.
    expect(balances.non_fungible_tokens).toEqual({
      "SP2KGVFHAQDQPS95ZSF9Y4KN2C04V859C8Z76VW99.stdao::ststx": {
        count: 1,
        total_sent: 0,
        total_received: 0,
      },
      "SP37WN2BYHKZ90T1ATHTCNG8EFYHS3B49KNGS02ZK.ALEX-voucher::ALEX-voucher":
        {
          count: 1,
          total_sent: 0,
          total_received: 0,
        },
    });

    // The FT walk followed the cursor to the second page.
    expect(
      requestedUrls.some(
        (u) => u.includes("/balances/ft") && u.includes("cursor=")
      )
    ).toBe(true);
  });

  it("getNonceInfo returns the same nonces as v1", async () => {
    const nonces = await api.getNonceInfo(PRINCIPAL);
    expect(nonces.possible_next_nonce).toBe(3833);
    expect(nonces.last_executed_tx_nonce).toBe(3832);
    expect(nonces.last_mempool_tx_nonce).toBeNull();
    expect(nonces.detected_mempool_nonces).toEqual([]);
    expect(nonces.detected_missing_nonces).toEqual([]);
  });

  it("mapV3Nonces maps a mempool with pending and missing nonces", () => {
    const nonces = mapV3Nonces({
      next_nonce: 42,
      last_confirmed_nonce: 40,
      mempool: {
        last_nonce: 41,
        pending_nonces: [41],
        missing_nonces: [39],
      },
    });
    expect(nonces.possible_next_nonce).toBe(42);
    expect(nonces.last_executed_tx_nonce).toBe(40);
    expect(nonces.last_mempool_tx_nonce).toBe(41);
    expect(nonces.detected_mempool_nonces).toEqual([41]);
    expect(nonces.detected_missing_nonces).toEqual([39]);
  });

  it("getAccountTransactions maps v3 rows to the v1 shape with the same values", async () => {
    const page = await api.getAccountTransactions(PRINCIPAL, { limit: 2 });
    expect(page.total).toBe(3861);
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.results).toHaveLength(2);

    const [first, second] = page.results;
    expect(first.tx_id).toBe(
      "0xc2f1cefb6e463507fcdd00d8cf9f13a3c2166bdf3471735b62d45542152009f8"
    );
    expect(first.sender_address).toBe(
      "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9"
    );
    expect(first.nonce).toBe(44486);
    expect(first.fee_rate).toBe("300000");
    expect(first.tx_status).toBe("success");
    expect(first.tx_type).toBe("token_transfer");
    expect(first.block_height).toBe(8681937);
    expect(first.sponsored).toBe(false);
    expect(first.receipt_time).toBe(1785585728);

    expect(second.tx_type).toBe("contract_call");
    expect(second.sender_address).toBe(PRINCIPAL);
    expect(second.nonce).toBe(3832);
  });

  it("getAccountTransactions honours offset by skipping rows client-side", async () => {
    const page = await api.getAccountTransactions(PRINCIPAL, {
      limit: 1,
      offset: 1,
    });
    expect(page.total).toBe(3861);
    expect(page.offset).toBe(1);
    expect(page.results).toHaveLength(1);
    expect(page.results[0].tx_id).toBe(
      "0x577a7cfac2e54b0f5c29832730234a28dcfcce0b610c393baba5e3971c4c60c9"
    );
  });

  it("mapV3PrincipalTransaction marks a sponsored transaction", () => {
    const sponsored = mapV3PrincipalTransaction({
      ...v3Txs.results[0],
      transaction: {
        ...v3Txs.results[0].transaction,
        sponsor: { address: "SP000000000000000000002Q6VF78", nonce: 1 },
      },
    });
    expect(sponsored.sponsored).toBe(true);
    expect(sponsored.tx_id).toBe(v3Txs.results[0].transaction.tx_id);
  });

  it("getStackerInfo returns the v3 inbound transfer page", async () => {
    const inbound = (await api.getStackerInfo(PRINCIPAL)) as typeof v3Inbound;
    expect(inbound.total).toBe(10);
    expect(inbound.results).toHaveLength(2);
    expect(inbound.results[0].sender).toBe(
      "SP2ADT4TAV92SPBNP3WE9GPJ12F6CKGWMEJ1H1BB9"
    );
    expect(inbound.results[0].amount).toBe("385513100");
    expect(inbound.results[1].amount).toBe("100");
  });
});
