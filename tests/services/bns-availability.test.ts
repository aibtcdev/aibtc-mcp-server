import { describe, it, expect, vi, afterEach } from "vitest";
import { BnsService } from "../../src/services/bns.service.js";

const ACTIVE = {
  current_burn_block: 979085,
  status: "active",
  is_managed: false,
  data: {
    name_string: "satoshi",
    namespace_string: "btc",
    full_name: "satoshi.btc",
    owner: "SP3BB8XZ049ECNX2VRAFPD67SQRXGVZX0TM9MS2S0",
    registered_at: "158691",
    renewal_height: "1126084",
    stx_burn: "2000000",
    revoked: false,
    imported_at: "none",
    preordered_by: "none",
    is_valid: true,
  },
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status })
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("BnsService name checks use only the BNS V2 API", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a registered name as unavailable", async () => {
    const fetchFn = mockFetch(200, ACTIVE);
    expect(await new BnsService("mainnet").checkAvailability("satoshi")).toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toBe("https://api.bnsv2.com/names/satoshi.btc");
  });

  it("reports an unregistered name as available without calling Hiro", async () => {
    const fetchFn = mockFetch(404, { error: "Name not found" });
    expect(await new BnsService("mainnet").checkAvailability("zzqqxx991337")).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(String(fetchFn.mock.calls[0][0])).toContain("api.bnsv2.com");
  });

  it("surfaces a BNS V2 outage instead of guessing", async () => {
    mockFetch(500, "boom");
    await expect(new BnsService("mainnet").checkAvailability("satoshi")).rejects.toThrow(/500/);
  });

  it("lookupName and reverseLookup do not throw for unknown names / empty addresses", async () => {
    mockFetch(404, { error: "Name not found" });
    const svc = new BnsService("mainnet");
    expect(await svc.lookupName("zzqqxx991337.btc")).toBeNull();
    expect(await svc.getNameInfo("zzqqxx991337")).toBeNull();
    expect(await svc.reverseLookup("SP3BB8XZ049ECNX2VRAFPD67SQRXGVZX0TM9MS2S0")).toEqual([]);
  });
});
