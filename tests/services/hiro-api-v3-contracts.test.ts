import { describe, it, expect, vi, afterEach } from "vitest";

// Hiro is retiring /extended/v1/contract/* in favour of
// /extended/v3/smart-contracts/* and /extended/v2/smart-contracts/{id}/logs
// (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
// These responses were recorded from api.hiro.so on 2026-12-10 and are fed
// through HiroApiService to check that callers still get the v1-shaped values.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService, isNotFoundError } = await import("../../src/services/hiro-api.js");

const BNS = "SP000000000000000000002Q6VF78.bns";

// /extended/v3/smart-contracts/{id}?include=source_code for the BNS contract,
// with the source trimmed to its first lines.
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
  source_code: ";;;; Errors\n(define-constant ERR_PANIC 0)\n",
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

function stubHiro(interfaceStatus = 200) {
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
      return interfaceStatus === 200
        ? json(INTERFACE)
        : json({ error: "interface unavailable" }, interfaceStatus);
    }
    if (path === `/extended/v2/smart-contracts/${BNS}/logs`) return json(V2_LOGS);
    throw new Error(`Unexpected URL in test stub: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return urls;
}

describe("HiroApiService on the v3/v2 contract endpoints", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("maps a v3 smart-contract record onto the v1 ContractInfo shape", async () => {
    const urls = stubHiro();
    const info = await new HiroApiService("mainnet").getContractInfo(BNS);

    expect(new URL(urls[0]).pathname).toBe(`/extended/v3/smart-contracts/${BNS}`);
    expect(new URL(urls[0]).searchParams.get("include")).toBe("source_code");
    expect(info).toEqual({
      tx_id: "0xd8a9a4528ae833e1894eee676af8d218f8facbf95e166472df2c1a64219b5dfb",
      contract_id: BNS,
      block_height: 1,
      source_code: ";;;; Errors\n(define-constant ERR_PANIC 0)\n",
      abi: JSON.stringify(INTERFACE),
    });
  });

  it("leaves abi empty when the interface cannot be read", async () => {
    stubHiro(500);
    const info = await new HiroApiService("mainnet").getContractInfo(BNS);
    expect(info.contract_id).toBe(BNS);
    expect(info.abi).toBe("");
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
