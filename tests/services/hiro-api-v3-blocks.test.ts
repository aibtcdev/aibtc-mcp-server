import { describe, it, expect, vi, afterEach } from "vitest";

// Hiro is retiring /extended/v1/block* and /extended/v1/status in favour of
// /extended/v3/blocks* and /extended
// (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration).
// These responses were recorded from api.hiro.so on 2026-12-10 and are fed
// through HiroApiService to check that callers still get the v1-shaped values.
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => null),
  getStacksApiUrl: vi.fn(async () => ""),
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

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
