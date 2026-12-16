import { afterEach, describe, expect, it, vi } from "vitest";
import { bnsFullName } from "../../src/services/bns.service.js";
import { BnsV2ApiService } from "../../src/services/bnsv2-api.js";

describe("bnsFullName", () => {
  it("keeps a name's own namespace and adds .btc only to a bare label", () => {
    expect(bnsFullName("muneeb.id")).toBe("muneeb.id");
    expect(bnsFullName("alice.btc")).toBe("alice.btc");
    expect(bnsFullName("alice")).toBe("alice.btc");
  });
});

describe("BnsV2ApiService", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks the API for the name as given, on the network's base url", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ status: "active", data: {} }), { status: 200 });
    });
    await new BnsV2ApiService("mainnet").getNameInfo("muneeb.id");
    await new BnsV2ApiService("testnet").getNameInfo("test.btc");
    expect(urls).toEqual([
      "https://api.bnsv2.com/names/muneeb.id",
      "https://api.bnsv2.com/testnet/names/test.btc",
    ]);
  });
});
