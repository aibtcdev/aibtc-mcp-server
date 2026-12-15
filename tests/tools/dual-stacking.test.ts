import { beforeEach, describe, expect, it, vi } from "vitest";

// Read-path and end-of-program guard tests for Dual Stacking (#611, #828).

const ADDR = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";

// Clarity hex fixtures (serialized ClarityValues), captured from mainnet
// `/v2/contracts/call-read` responses.
// (tuple (cycle-id u7) (snapshot-index u13) (snapshots-per-cycle u14))
const CV_OVERVIEW_TUPLE =
  "0c00000003086379636c652d696401000000000000000000000000000000070e736e617073686f742d696e646578010000000000000000000000000000000d13736e617073686f74732d7065722d6379636c65010000000000000000000000000000000e";

const mockCallContract = vi.fn();
vi.mock("../../src/transactions/builder.js", () => ({
  callContract: (...args: unknown[]) => mockCallContract(...args),
}));

const mockCallReadOnly = vi.fn();
vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({ callReadOnlyFunction: mockCallReadOnly }),
}));

const mockGetAccount = vi.fn(() => ({ address: ADDR }));
vi.mock("../../src/services/x402.service.js", () => ({
  getWalletAddress: async () => ADDR,
  getAccount: () => mockGetAccount(),
  NETWORK: "mainnet",
}));

const { registerDualStackingTools } = await import(
  "../../src/tools/dual-stacking.tools.js"
);

interface RegisteredTool {
  handler: (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
}

function createTrackingServer() {
  const tools = new Map<string, RegisteredTool>();
  const server = {
    registerTool: vi.fn(
      (name: string, _c: unknown, handler: RegisteredTool["handler"]) => {
        tools.set(name, { handler });
      }
    ),
  };
  registerDualStackingTools(server as never);
  return tools;
}

// Dual Stacking ended (#828): status reads only the last cycle id, from the
// overview tuple (cvToJSON nests tuple fields under `.value`, #611).
describe("dual_stacking_status after the program ended (#828)", () => {
  let statusTool: RegisteredTool;

  beforeEach(() => {
    vi.clearAllMocks();
    statusTool = createTrackingServer().get("dual_stacking_status")!;
  });

  it("returns the ended record and the last cycle id, and no APR or enrollment fields", async () => {
    mockCallReadOnly.mockResolvedValue({ okay: true, result: `0x${CV_OVERVIEW_TUPLE}` });
    const res = await statusTool.handler({});
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0].text);
    expect(body.program).toMatchObject({ ended: true, endedAtBurnHeight: 966350 });
    expect(body.lastCycleId).toBe(7);
    expect(body.apr).toBeUndefined();
    expect(body.enrolledNextCycle).toBeUndefined();
    expect(body.minimumEnrollmentSats).toBeUndefined();
    expect(mockCallReadOnly).toHaveBeenCalledTimes(1);
    expect(mockCallReadOnly.mock.calls[0][1]).toBe("current-overview-data");
  });

  it("errors on an undecodable overview tuple instead of reporting a cycle", async () => {
    // (tuple (WRONG_KEY u1))
    const CV_WRONG_TUPLE =
      "0c0000000109" + "57524f4e475f4b45590100000000000000000000000000000001";
    mockCallReadOnly.mockResolvedValue({ okay: true, result: `0x${CV_WRONG_TUPLE}` });
    const res = await statusTool.handler({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/cycle-id/);
  });

  it("surfaces a failed read as an error", async () => {
    mockCallReadOnly.mockResolvedValue({ okay: false, cause: "RuntimeCheck(AtBlockUnavailable)" });
    const res = await statusTool.handler({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/AtBlockUnavailable/);
  });
});

describe("dual_stacking_get_rewards optional decoding (#611)", () => {
  // (some u45385) — the contract returns `(optional uint)`, so the payload sits
  // one envelope deeper than a bare uint.
  const CV_SOME_45385 = "0a010000000000000000000000000000b149";
  const CV_NONE = "09";

  beforeEach(() => vi.clearAllMocks());

  it("unwraps (some uint) instead of yielding NaN", async () => {
    mockCallReadOnly.mockResolvedValue({ okay: true, result: `0x${CV_SOME_45385}` });
    const rewardsTool = createTrackingServer().get("dual_stacking_get_rewards")!;
    const body = JSON.parse((await rewardsTool.handler({ cycle: 7 })).content[0].text);
    expect(body.rewardSats).toBe(45385);
    expect(body.rewardBtc).toBeCloseTo(0.00045385, 10);
  });

  it("reports none as null rather than a zero reward", async () => {
    mockCallReadOnly.mockResolvedValue({ okay: true, result: `0x${CV_NONE}` });
    const rewardsTool = createTrackingServer().get("dual_stacking_get_rewards")!;
    const body = JSON.parse((await rewardsTool.handler({ cycle: 7 })).content[0].text);
    expect(body.rewardSats).toBeNull();
    expect(body.rewardBtc).toBeNull();
  });
});

describe("dual stacking ended (#828)", () => {
  it.each([
    ["dual_stacking_enroll", {}],
    ["dual_stacking_enroll", { force: true, rewardAddress: ADDR }],
    ["dual_stacking_opt_out", {}],
    ["dual_stacking_opt_out", { force: true }],
  ])("%s %j refuses and sends nothing", async (name, args) => {
    mockCallContract.mockClear();
    mockGetAccount.mockClear();
    const res = await createTrackingServer().get(name as string)!.handler(args as Record<string, unknown>);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/Dual Stacking has ended/);
    expect(res.content[0].text).toMatch(/966,350/);
    expect(res.content[0].text).toMatch(/nothing was sent/);
    expect(res.content[0].text).not.toMatch(/force/);
    expect(mockGetAccount).not.toHaveBeenCalled();
    expect(mockCallContract).not.toHaveBeenCalled();
  });
});
