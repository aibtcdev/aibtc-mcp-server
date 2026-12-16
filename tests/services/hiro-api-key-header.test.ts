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

  it("includes HIRO_API_KEY / set_hiro_api_key guidance on 429 when no key is set", async () => {
    storage.key = null;
    vi.useFakeTimers();
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "0" } }))
      );
      const promise = new HiroApiService("mainnet").getAccountInfo(ADDR).catch((e) => e);
      await vi.runAllTimersAsync();
      const err = await promise;
      expect(err.message).toMatch(/HIRO_API_KEY/);
      expect(err.message).toMatch(/set_hiro_api_key/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns a long Retry-After at once instead of sleeping through it", async () => {
    const fetchMock = vi.fn(
      async () => new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "60" } })
    );
    vi.stubGlobal("fetch", fetchMock);
    const started = Date.now();
    const err = await new HiroApiService("mainnet").getAccountInfo(ADDR).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err.message).toMatch(/Retry after 60s/);
  });
  it("retries a 429 that has no Retry-After with the backoff", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Too Many Requests", { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ balance: "0x0", nonce: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    try {
      const pending = new HiroApiService("mainnet").getAccountInfo(ADDR);
      await vi.advanceTimersByTimeAsync(1_500);
      await expect(pending).resolves.toMatchObject({ nonce: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a server error on a txid containing 404 as the error, not as not_found", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("upstream error", { status: 502 })));
    const txid = "0x" + "404".padEnd(64, "0");
    await expect(new HiroApiService("mainnet").getTransactionStatus(txid)).rejects.toThrow("502");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not found", { status: 404 })));
    await expect(new HiroApiService("mainnet").getTransactionStatus(txid)).resolves.toEqual({ status: "not_found" });
  });
});
