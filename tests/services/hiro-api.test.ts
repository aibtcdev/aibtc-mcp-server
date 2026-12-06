import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn().mockResolvedValue(undefined),
  getStacksApiUrl: vi.fn().mockResolvedValue(undefined),
}));

import {
  HiroApiError,
  HiroApiService,
  getHiroApi,
  getStxBalance,
} from "../../src/services/hiro-api.js";
import { getSbtcBalance } from "../../src/utils/tokens.js";

// Mainnet principal from which the tests/fixtures/hiro-v3/*.json payloads were recorded.
const RECORDED_PRINCIPAL = "SM3WXM7T41Q3WD7A1JW9RW31VHG2PA9PJTQCMPBX7";
const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
const SBTC_ASSET_ID = `${SBTC_CONTRACT}::sbtc-token`;

function loadFixture<T>(filename: string): T {
  const url = new URL(`../fixtures/hiro-v3/${filename}`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HiroApiService v3 principals migration", () => {
  const recordedStx = loadFixture<Record<string, unknown>>("stx.json");
  const recordedFtPage1 = loadFixture<{
    total: number;
    cursor: { next: string | null };
    results: Array<{ asset_identifier: string; balance: string }>;
  }>("ft-page1.json");
  const recordedFtPage2 = loadFixture<{
    total: number;
    cursor: { next: string | null };
    results: Array<{ asset_identifier: string; balance: string }>;
  }>("ft-page2.json");
  const recordedNonces = loadFixture<Record<string, unknown>>("nonces.json");
  const recordedTransactions = loadFixture<{
    total: number;
    results: Array<Record<string, unknown>>;
  }>("transactions.json");
  const recordedInbound = loadFixture<Record<string, unknown>>("stx-inbound.json");

  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete process.env.HIRO_API_KEY;
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl = String(input);
      if (rawUrl.includes("/extended/v1/address")) {
        throw new Error(`Retired v1 address endpoint called: ${rawUrl}`);
      }

      const parsed = new URL(rawUrl);
      const { pathname, searchParams } = parsed;
      const base = `/extended/v3/principals/${RECORDED_PRINCIPAL}`;

      if (pathname === `${base}/balances/stx`) {
        return jsonResponse(recordedStx);
      }

      if (pathname === `${base}/balances/ft`) {
        const cursor = searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse(recordedFtPage1);
        }
        if (cursor === recordedFtPage1.cursor.next) {
          return jsonResponse(recordedFtPage2);
        }
        throw new Error(`Unexpected FT cursor: ${cursor}`);
      }

      if (pathname === `${base}/nonces`) {
        return jsonResponse(recordedNonces);
      }

      if (pathname === `${base}/transactions`) {
        return jsonResponse(recordedTransactions);
      }

      if (pathname === `${base}/transfers/stx/inbound`) {
        return jsonResponse(recordedInbound);
      }

      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("maps recorded v3 STX balance (with PoX-5 lock) and unlocked STX onto StxBalance", async () => {
    const api = new HiroApiService("mainnet");

    const lockedBalance = await api.getStxBalance(RECORDED_PRINCIPAL);
    expect(lockedBalance).toEqual({
      balance: "14291998401381",
      total_sent: "0",
      total_received: "0",
      locked: "14291997701381",
      lock_height: 8739142,
      lock_tx_id: "0x3ffe0e70032631b16dcd317d4198826c2e0a9dcebd10ec4567140870f24458da",
      burnchain_lock_height: 962018,
      burnchain_unlock_height: 1163750,
    });

    const helperBalance = await getStxBalance(RECORDED_PRINCIPAL, "mainnet");
    expect(helperBalance).toEqual({
      stx: "14291998401381",
      stxLocked: "14291997701381",
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        balance: "313000",
        available: "313000",
        locked: null,
        mempool: null,
      })
    );
    const unlockedBalance = await api.getStxBalance("SP1HGSY7EYQMQVWJPEQ2WY0A9RDBCP9KVAZ2CFFWX");
    expect(unlockedBalance).toEqual({
      balance: "313000",
      total_sent: "0",
      total_received: "0",
      locked: "0",
      lock_height: 0,
      lock_tx_id: "",
      burnchain_lock_height: 0,
      burnchain_unlock_height: 0,
    });
  });

  it("splits getAccountBalances across /balances/stx and two-page cursor /balances/ft for all balance callers", async () => {
    const api = getHiroApi("mainnet");

    // sbtc-token sits on page 2 of the recorded FT response, so callers only see it if cursor.next is followed.
    const balances = await api.getAccountBalances(RECORDED_PRINCIPAL);

    expect(balances.stx.balance).toBe("14291998401381");
    expect(balances.stx.locked).toBe("14291997701381");
    expect(Object.keys(balances.fungible_tokens)).toHaveLength(17);
    expect(balances.fungible_tokens[SBTC_ASSET_ID]).toEqual({
      balance: "1779254295",
      total_sent: "0",
      total_received: "0",
    });
    expect(
      balances.fungible_tokens["SM26NBC8SFHNW4P1Y4DFH27974P56WN86C92HPEHH.token-lqstx::lqstx"]
        .balance
    ).toBe("1");
    expect(balances.non_fungible_tokens).toEqual({});

    const ftCalls = fetchMock.mock.calls
      .map(([u]) => new URL(String(u)))
      .filter((u) => u.pathname.endsWith("/balances/ft"));
    expect(ftCalls).toHaveLength(2);
    expect(ftCalls[0].searchParams.get("limit")).toBe("200");
    expect(ftCalls[0].searchParams.get("cursor")).toBeNull();
    expect(ftCalls[1].searchParams.get("cursor")).toBe(recordedFtPage1.cursor.next);

    // Downstream sBTC and token balance helpers must return identical values.
    await expect(getSbtcBalance(RECORDED_PRINCIPAL, "mainnet")).resolves.toBe(1779254295n);
    await expect(api.getTokenBalance(RECORDED_PRINCIPAL, SBTC_CONTRACT)).resolves.toBe("1779254295");
    await expect(api.getTokenBalance(RECORDED_PRINCIPAL, SBTC_ASSET_ID)).resolves.toBe("1779254295");
    await expect(
      api.getTokenBalance(RECORDED_PRINCIPAL, "SP000000000000000000002Q6VF78.missing-token")
    ).resolves.toBe("0");

    const userTokens = await api.getUserTokens(RECORDED_PRINCIPAL);
    expect(userTokens).toHaveLength(17);
    expect(userTokens.find((t) => t.asset_identifier === SBTC_ASSET_ID)).toEqual({
      asset_identifier: SBTC_ASSET_ID,
      balance: "1779254295",
    });
  });

  it("handles empty FT holdings and terminates safely if a cursor repeats", async () => {
    const api = new HiroApiService("mainnet");

    fetchMock.mockImplementationOnce(async () =>
      jsonResponse({
        total: 0,
        limit: 200,
        cursor: { next: null, previous: null, current: null },
        results: [],
      })
    );
    await expect(api.getUserTokens("SP000000000000000000002Q6VF78")).resolves.toEqual([]);

    let calls = 0;
    fetchMock.mockImplementation(async () => {
      calls += 1;
      return jsonResponse({
        total: 2,
        limit: 200,
        cursor: { next: "stuck-cursor", previous: null, current: "stuck-cursor" },
        results: [{ asset_identifier: SBTC_ASSET_ID, balance: "500" }],
      });
    });
    const stuckResult = await api.getUserTokens(RECORDED_PRINCIPAL);
    expect(calls).toBe(2);
    expect(stuckResult).toHaveLength(2);
  });

  it("maps recorded v3 nonces, pending/missing mempool nonces, and zero-tx null nonces", async () => {
    const api = new HiroApiService("mainnet");

    const recorded = await api.getNonceInfo(RECORDED_PRINCIPAL);
    expect(recorded).toEqual({
      last_mempool_tx_nonce: null,
      last_executed_tx_nonce: 17,
      possible_next_nonce: 18,
      detected_missing_nonces: [],
      detected_mempool_nonces: [],
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        next_nonce: 12,
        last_confirmed_nonce: 8,
        mempool: {
          last_nonce: 11,
          pending_nonces: [10, 11],
          missing_nonces: [9],
        },
      })
    );
    const withGaps = await api.getNonceInfo(RECORDED_PRINCIPAL);
    expect(withGaps).toEqual({
      last_mempool_tx_nonce: 11,
      last_executed_tx_nonce: 8,
      possible_next_nonce: 12,
      detected_missing_nonces: [9],
      detected_mempool_nonces: [10, 11],
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        next_nonce: 0,
        last_confirmed_nonce: null,
        mempool: {
          last_nonce: null,
          pending_nonces: [],
          missing_nonces: [],
        },
      })
    );
    const freshAccount = await api.getNonceInfo("SP1VYN8P2JKMPCV5FMBBDPJHZ8BGCW7GYHDVADH6X");
    expect(freshAccount.possible_next_nonce).toBe(0);
    expect(freshAccount.last_executed_tx_nonce).toBeNull();
    expect(freshAccount.last_mempool_tx_nonce).toBeNull();
  });

  it("maps principal transactions, respects Hiro v3 limit <= 50, and emulates offset + type filters across cursor pages", async () => {
    const api = new HiroApiService("mainnet");

    const firstPage = await api.getAccountTransactions(RECORDED_PRINCIPAL, {
      limit: 3,
      offset: 0,
    });
    expect(firstPage.total).toBe(75);
    expect(firstPage.limit).toBe(3);
    expect(firstPage.offset).toBe(0);
    expect(firstPage.results).toHaveLength(3);
    expect(firstPage.results[0]).toMatchObject({
      tx_id: "0xbef761896ae4e8ee8e34ab702148b51695f5a2fd7ab4c5ae2607f9cde594e0c3",
      nonce: 17,
      fee_rate: "100000",
      sender_address: RECORDED_PRINCIPAL,
      sponsored: false,
      tx_status: "success",
      tx_type: "contract_call",
      block_height: 9125741,
      block_hash: "0xef21dd9110127c824e8cdcbcbe7bc1dd38cbe9bdfada74785244534927503538",
      burn_block_time: 1791186770,
      canonical: true,
    });

    // Multi-page offset + limit > 50 must cap each request's `limit` parameter at 50.
    const makeTxRow = (i: number, type: string, sponsored = false) => ({
      transaction: {
        tx_id: `0xtx${i}`,
        sender: { address: RECORDED_PRINCIPAL, nonce: i },
        sponsor: sponsored ? { address: "SP000000000000000000002Q6VF78", nonce: i } : null,
        fee_rate: "2500",
        block: {
          height: 9000000 + i,
          hash: `0xblock${i}`,
          time: 1790000000 + i,
          time_iso: "2026-10-01T00:00:00.000Z",
        },
        bitcoin_block: {
          height: 969000,
          time: 1790000000,
          time_iso: "2026-10-01T00:00:00.000Z",
        },
        status: "success",
        type,
      },
      involvement: "sender",
    });

    const requestedLimits: number[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const lim = Number(url.searchParams.get("limit"));
      requestedLimits.push(lim);
      if (lim > 50) {
        return jsonResponse({ message: "querystring/limit must be <= 50" }, 400);
      }
      const cursor = url.searchParams.get("cursor");
      if (!cursor) {
        return jsonResponse({
          total: 65,
          limit: lim,
          cursor: { next: "cursor-p2", previous: null, current: "cursor-p1" },
          results: Array.from({ length: 50 }, (_, idx) =>
            makeTxRow(idx, idx % 2 === 0 ? "token_transfer" : "contract_call", idx === 42)
          ),
        });
      }
      return jsonResponse({
        total: 65,
        limit: lim,
        cursor: { next: null, previous: "cursor-p1", current: "cursor-p2" },
        results: Array.from({ length: 15 }, (_, idx) =>
          makeTxRow(50 + idx, "token_transfer")
        ),
      });
    });

    const paged = await api.getAccountTransactions(RECORDED_PRINCIPAL, {
      offset: 40,
      limit: 20,
    });
    expect(requestedLimits.every((n) => n >= 1 && n <= 50)).toBe(true);
    expect(paged.results).toHaveLength(20);
    expect(paged.results[0].tx_id).toBe("0xtx40");
    expect(paged.results[2].sponsored).toBe(true);
    expect(paged.results[19].tx_id).toBe("0xtx59");

    const filtered = await api.getAccountTransactions(RECORDED_PRINCIPAL, {
      offset: 1,
      limit: 3,
      type: ["contract_call"],
    });
    expect(filtered.results.map((t) => t.tx_id)).toEqual(["0xtx3", "0xtx5", "0xtx7"]);
  });

  it("reads inbound STX transfers from /extended/v3/principals/{principal}/transfers/stx/inbound and surfaces HiroApiError on failure", async () => {
    const api = new HiroApiService("mainnet");

    const inbound = await api.getStackerInfo(RECORDED_PRINCIPAL);
    expect(inbound).toEqual(recordedInbound);

    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(
      calledUrls.some((u) =>
        u.endsWith(`/extended/v3/principals/${RECORDED_PRINCIPAL}/transfers/stx/inbound`)
      )
    ).toBe(true);
    expect(calledUrls.every((u) => !u.includes("/extended/v1/address"))).toBe(true);

    fetchMock.mockResolvedValueOnce(new Response("Upstream unavailable", { status: 503 }));
    await expect(api.getStxBalance(RECORDED_PRINCIPAL)).rejects.toBeInstanceOf(HiroApiError);
  });
});
