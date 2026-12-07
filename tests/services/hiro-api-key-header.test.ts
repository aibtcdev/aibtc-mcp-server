import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// Hiro reads the API key from `x-api-key`
// (https://docs.hiro.so/en/resources/guides/api-keys) and refuses an invalid
// key with 403. The key goes only to hiro.so hosts. (#854)
const storage = vi.hoisted(() => ({
  key: "test-key" as string | null,
  url: "" as string,
}));
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn(async () => storage.key),
  getStacksApiUrl: vi.fn(async () => storage.url),
}));

const { HiroApiService, HiroApiError } = await import("../../src/services/hiro-api.js");
const { NftService } = await import("../../src/services/nft.service.js");
const { registerRunesTools } = await import("../../src/tools/runes.tools.js");

const ADDR = "SP000000000000000000002Q6VF78";

function okFetch() {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ balance: "0", results: [], total: 0 }), { status: 200 })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function forbiddenFetch() {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string> {
  return (fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1]
    .headers;
}

describe("Hiro API key header (#854)", () => {
  beforeEach(() => {
    storage.key = "test-key";
    storage.url = "";
    delete process.env.HIRO_API_KEY;
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the configured key as x-api-key", async () => {
    const fetchMock = okFetch();
    await new HiroApiService("mainnet").getAccountInfo(ADDR);
    const headers = sentHeaders(fetchMock);
    expect(headers["x-api-key"]).toBe("test-key");
    expect(headers["x-hiro-api-key"]).toBeUndefined();
  });

  it("does not send the key to a custom Stacks API URL", async () => {
    storage.url = "https://stacks-node.example.com";
    const fetchMock = okFetch();
    await new HiroApiService("mainnet").getAccountInfo(ADDR);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^https:\/\/stacks-node\.example\.com/);
    expect(sentHeaders(fetchMock)["x-api-key"]).toBeUndefined();
  });

  it("does not treat a hiro.so lookalike host as Hiro", async () => {
    storage.url = "https://api.hiro.so.example.com";
    const fetchMock = okFetch();
    await new HiroApiService("mainnet").getAccountInfo(ADDR);
    expect(sentHeaders(fetchMock)["x-api-key"]).toBeUndefined();
  });

  it("names the stored key and the fix tools when Hiro rejects it", async () => {
    forbiddenFetch();
    const err = await new HiroApiService("mainnet").getAccountInfo(ADDR).catch((e) => e);
    expect(err).toBeInstanceOf(HiroApiError);
    expect(err.status).toBe(403);
    expect(err.message).toMatch(/Hiro rejected the API key/);
    expect(err.message).toMatch(/set_hiro_api_key/);
    expect(err.message).toMatch(/delete_hiro_api_key/);
  });

  it("names HIRO_API_KEY when the env key is the one rejected", async () => {
    storage.key = null;
    process.env.HIRO_API_KEY = "env-key";
    const fetchMock = forbiddenFetch();
    const err = await new HiroApiService("mainnet").getAccountInfo(ADDR).catch((e) => e);
    expect(sentHeaders(fetchMock)["x-api-key"]).toBe("env-key");
    expect(err.message).toMatch(/HIRO_API_KEY environment variable/);
  });

  it("keeps the plain error for a 403 sent without a key", async () => {
    storage.key = null;
    forbiddenFetch();
    const err = await new HiroApiService("mainnet").getAccountInfo(ADDR).catch((e) => e);
    expect(err.message).toBe('Hiro API error (403): {"message":"Forbidden"}');
  });

  it("NFT owner lookup surfaces a rejected key instead of reporting no owner", async () => {
    forbiddenFetch();
    const err = await new NftService("mainnet")
      .getOwner(`${ADDR}.some-nft`, 1, ADDR)
      .catch((e) => e);
    expect(err).toBeInstanceOf(HiroApiError);
    expect(err.status).toBe(403);
  });

  it("runes tools send the key as x-api-key", async () => {
    const fetchMock = okFetch();
    const tools = new Map<string, (a: Record<string, unknown>) => Promise<unknown>>();
    registerRunesTools({
      registerTool: (name: string, _c: unknown, h: (a: Record<string, unknown>) => Promise<unknown>) =>
        tools.set(name, h),
    } as never);
    await tools.get("runes_list_etchings")!({ limit: 1, offset: 0 });
    const headers = sentHeaders(fetchMock);
    expect(headers["x-api-key"]).toBe("test-key");
    expect(headers["x-hiro-api-key"]).toBeUndefined();
  });
});
