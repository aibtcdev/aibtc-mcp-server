import { describe, expect, it, vi } from "vitest";

// Dual Stacking ended at Bitcoin block 966,350 (#828). The write tools must refuse
// without building a transaction unless the caller passes force: true, and the
// status tool must say the program has ended.

const ADDR = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";

const mockCallContract = vi.fn();
vi.mock("../../src/transactions/builder.js", () => ({
  callContract: (...args: unknown[]) => mockCallContract(...args),
}));

const mockGetAccount = vi.fn(() => ({ address: ADDR }));
vi.mock("../../src/services/x402.service.js", () => ({
  getWalletAddress: async () => ADDR,
  getAccount: () => mockGetAccount(),
  NETWORK: "mainnet",
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({ callReadOnlyFunction: vi.fn().mockRejectedValue(new Error("offline")) }),
}));

const { registerDualStackingTools } = await import("../../src/tools/dual-stacking.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function tools() {
  const map = new Map<string, Handler>();
  registerDualStackingTools({
    registerTool: (name: string, _c: unknown, h: Handler) => map.set(name, h),
  } as never);
  return map;
}

describe("dual stacking ended (#828)", () => {
  it.each(["dual_stacking_enroll", "dual_stacking_opt_out"])("%s refuses without force and sends nothing", async (name) => {
    mockCallContract.mockClear();
    mockGetAccount.mockClear();
    const res = await tools().get(name)!({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Dual Stacking has ended/);
    expect(res.content[0].text).toMatch(/966350|966,350/);
    expect(mockGetAccount).not.toHaveBeenCalled();
    expect(mockCallContract).not.toHaveBeenCalled();
  });

  it("enroll with force: true still builds the call", async () => {
    mockCallContract.mockClear();
    mockCallContract.mockResolvedValueOnce({ txid: "ab".repeat(32) });
    const res = await tools().get("dual_stacking_enroll")!({ force: true });
    expect(res.isError).toBeFalsy();
    expect(mockCallContract).toHaveBeenCalledTimes(1);
  });

  it("status reports the program as ended", async () => {
    const res = await tools().get("dual_stacking_status")!({ address: ADDR });
    const body = JSON.parse(res.content[0].text);
    expect(body.program).toMatchObject({ ended: true, endedAtBurnHeight: 966350 });
  });
});
