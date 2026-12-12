import { describe, it, expect, vi, afterEach } from "vitest";

// Token routes moved to v3 (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
// v1 /tokens/ft/{contract}/holders returned an empty list for a bare contract id,
// and v1 /tokens/nft/history 400s without a token `value`. Response bodies below
// follow api.hiro.so as checked on 2026-12-08.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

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
