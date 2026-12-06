import { describe, it, expect, vi, afterEach } from "vitest";

// Hiro reads the API key from `x-api-key`:
// https://docs.hiro.so/en/resources/guides/api-keys
vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn().mockResolvedValue("test-key"),
  getStacksApiUrl: vi.fn().mockResolvedValue(""),
}));

const { HiroApiService } = await import("../../src/services/hiro-api.js");

describe("Hiro API key header", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the configured key as x-api-key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ balance: "0" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await new HiroApiService("mainnet").getAccountInfo("SP000000000000000000002Q6VF78");

    const headers = fetchMock.mock.calls[0][1].headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("test-key");
    expect(headers["x-hiro-api-key"]).toBeUndefined();
  });
});
