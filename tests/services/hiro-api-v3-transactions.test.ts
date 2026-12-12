import { describe, it, expect, vi, afterEach } from "vitest";

// Hiro is retiring /extended/v1/tx/* in favour of /extended/v3/transactions/*
// and /extended/v3/mempool/transactions
// (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
// These responses were recorded from api.hiro.so on 2026-12-10 and are fed
// through HiroApiService to check that callers still get the v1-shaped values.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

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

  it("reports an unknown txid as pending via getTransactionStatus", async () => {
    stubHiro();
    const status = await new HiroApiService("mainnet").getTransactionStatus(
      "0x0000000000000000000000000000000000000000000000000000000000000001"
    );
    expect(status).toEqual({ status: "pending" });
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
