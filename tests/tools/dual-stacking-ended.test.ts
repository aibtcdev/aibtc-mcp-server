import { describe, expect, it, vi } from "vitest";

// Dual Stacking ended at Bitcoin block 966,350 (#828). The write tools must refuse
// unconditionally: no wallet access, no signing, whatever arguments are passed.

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
  it.each([
    ["dual_stacking_enroll", {}],
    ["dual_stacking_enroll", { force: true, rewardAddress: ADDR }],
    ["dual_stacking_opt_out", {}],
    ["dual_stacking_opt_out", { force: true }],
  ])("%s %j refuses and sends nothing", async (name, args) => {
    mockCallContract.mockClear();
    mockGetAccount.mockClear();
    const res = await tools().get(name as string)!(args as Record<string, unknown>);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Dual Stacking has ended/);
    expect(res.content[0].text).toMatch(/966,350/);
    expect(res.content[0].text).toMatch(/nothing was sent/);
    expect(res.content[0].text).not.toMatch(/force/);
    expect(mockGetAccount).not.toHaveBeenCalled();
    expect(mockCallContract).not.toHaveBeenCalled();
  });
});
