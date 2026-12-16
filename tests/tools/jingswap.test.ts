import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uintCV } from "@stacks/transactions";

// Confirmation waits on the chain; these tests cover the tool wiring up to broadcast.
vi.mock("../../src/services/tx-outcome.js", async () => {
  const { createJsonResponse } = await import("../../src/utils/index.js");
  return {
    confirmedTxResponse: async (txid: string, body: Record<string, unknown>) => {
      const { success: _s, ...rest } = body;
      return createJsonResponse({ success: true, confirmed: true, txid, ...rest });
    },
  };
});

const getAccount = vi.hoisted(() => vi.fn());
const callContract = vi.hoisted(() => vi.fn());

vi.mock("../../src/services/x402.service.js", () => ({
  getAccount,
  NETWORK: "mainnet",
}));

vi.mock("../../src/transactions/builder.js", () => ({
  callContract,
}));

// Pre-sign chain reads: deposit phase (every uint read returns u0), not paused.
vi.mock("../../src/services/hiro-api.js", async () => {
  const { serializeCV, uintCV: u, falseCV } = await import("@stacks/transactions");
  const hex = (cv: Parameters<typeof serializeCV>[0]) => {
    const out = serializeCV(cv);
    return typeof out === "string" ? `0x${out}` : `0x${Buffer.from(out).toString("hex")}`;
  };
  return {
    getHiroApi: () => ({
      getDataVar: async () => ({ data: hex(falseCV()) }),
      callReadOnlyFunction: async () => ({ okay: true, result: hex(u(0)) }),
    }),
  };
});

const { registerJingswapTools, humanToBaseUnits } = await import(
  "../../src/tools/jingswap.tools.js"
);

const GOOD = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const TRAVERSAL = "x/../../../../some/route?";
const CONTRACT = `${GOOD}.pillar-wallet`;
const MAINNET_MULTISIG = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4";
const TESTNET_MULTISIG = "SN20GPDS5RYB2DV03KG4W08EG6HD11KYPJ891HMS"; // c32address(21, hash160 of GOOD): version 21 = TestnetMultiSig

interface RegisteredTool {
  schema: { safeParse: (v: unknown) => { success: boolean } };
  handler: (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
}

function getJingswapTools() {
  const tools = new Map<string, RegisteredTool>();
  const server = {
    registerTool: vi.fn(
      (
        name: string,
        config: { description: string; inputSchema: RegisteredTool["schema"] },
        handler: RegisteredTool["handler"]
      ) => {
        tools.set(name, { schema: config.inputSchema, handler });
      }
    ),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerJingswapTools(server as any);
  return tools;
}

describe("jingswap address inputs (aibtcdev/aibtc-mcp-server#807)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("rejects a non-address in the input schema of both tools", () => {
    const tools = getJingswapTools();
    const deposit = tools.get("jingswap_get_user_deposit")!;
    const activity = tools.get("jingswap_get_user_activity")!;
    expect(deposit.schema.safeParse({ cycle: 1, address: TRAVERSAL }).success).toBe(false);
    expect(activity.schema.safeParse({ address: TRAVERSAL }).success).toBe(false);
    expect(activity.schema.safeParse({ address: "SP123/../x" }).success).toBe(false);
    expect(deposit.schema.safeParse({ cycle: 1, address: GOOD }).success).toBe(true);
    expect(activity.schema.safeParse({ address: GOOD }).success).toBe(true);
  });

  it("accepts contract principals and SN/SM multisig addresses", () => {
    const tools = getJingswapTools();
    const activity = tools.get("jingswap_get_user_activity")!;
    for (const ok of [CONTRACT, TESTNET_MULTISIG, MAINNET_MULTISIG, `${TESTNET_MULTISIG}.my_vault-2`]) {
      expect(activity.schema.safeParse({ address: ok }).success, ok).toBe(true);
    }
    for (const bad of [`${GOOD}.`, `${GOOD}.1abc`, `${GOOD}.a/b`, `${GOOD}.a?b`, `${GOOD}..x`, "SX" + GOOD.slice(2)]) {
      expect(activity.schema.safeParse({ address: bad }).success, bad).toBe(false);
    }
  });

  it("does not call SM addresses contracts in the validation message", () => {
    const tools = getJingswapTools();
    const res = tools.get("jingswap_get_user_activity")!.schema.safeParse({ address: "nope" }) as unknown as {
      error: { issues: { message: string }[] };
    };
    const msg = res.error.issues[0].message;
    expect(msg).toContain("SN");
    expect(msg).not.toMatch(/SM… contract/);
  });

  it("puts a contract principal in one path segment", async () => {
    const tools = getJingswapTools();
    await tools.get("jingswap_get_user_activity")!.handler({ address: CONTRACT });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe(`/api/auction/activity/${CONTRACT}`);
  });

  for (const bypass of [TRAVERSAL, ".", "..", "", `${GOOD}/../x`, `${GOOD}#frag`]) {
    it(`refuses ${JSON.stringify(bypass)} in both handlers even if the schema is bypassed`, async () => {
      const tools = getJingswapTools();
      const a = await tools.get("jingswap_get_user_activity")!.handler({ address: bypass });
      const d = await tools.get("jingswap_get_user_deposit")!.handler({ cycle: 7, address: bypass });
      expect(a.isError).toBe(true);
      expect(d.isError).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
});

describe("jingswap_deposit_stx decimal conversion (#821)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAccount.mockResolvedValue({ address: GOOD, network: "mainnet" });
    callContract.mockResolvedValue({ txid: "0xabc123" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ success: true, data: { phase: 0 } }),
        text: async () => JSON.stringify({ success: true, data: { phase: 0 } }),
      }))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("deposits exact micro-STX for IEEE-754 boundary floats (2.01, 1.005, 10, 0.000001)", async () => {
    const depositStx = getJingswapTools().get("jingswap_deposit_stx")!;
    const cases: Array<[number, bigint]> = [
      [2.01, 2_010_000n],
      [2.03, 2_030_000n],
      [2.05, 2_050_000n],
      [1.005, 1_005_000n],
      [10, 10_000_000n],
      [0.000001, 1n],
    ];

    for (const [amount, expectedMicro] of cases) {
      callContract.mockClear();
      const res = await depositStx.handler({ amount, market: "sbtc-stx" });
      expect(res.isError).toBeUndefined();
      expect(callContract).toHaveBeenCalledTimes(1);
      const callOpts = callContract.mock.calls[0][1];
      expect(callOpts.functionArgs).toEqual([uintCV(expectedMicro)]);
      expect(BigInt(callOpts.postConditions[0].amount)).toBe(expectedMicro);
    }
  });

  it("deposits exact micro-USDCx on sbtc-usdcx market for 2.01 USDCx", async () => {
    const depositStx = getJingswapTools().get("jingswap_deposit_stx")!;
    const res = await depositStx.handler({ amount: 2.01, market: "sbtc-usdcx" });
    expect(res.isError).toBeUndefined();
    expect(callContract).toHaveBeenCalledTimes(1);
    const callOpts = callContract.mock.calls[0][1];
    expect(callOpts.functionArgs).toEqual([uintCV(2_010_000n)]);
    expect(BigInt(callOpts.postConditions[0].amount)).toBe(2_010_000n);
  });

  it("refuses an amount below one base unit before signing", async () => {
    const depositStx = getJingswapTools().get("jingswap_deposit_stx")!;
    const res = await depositStx.handler({ amount: 0.0000004, market: "sbtc-stx" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/below the smallest unit/);
    expect(callContract).not.toHaveBeenCalled();
  });
});

describe("humanToBaseUnits", () => {
  it("truncates exponent-notation numbers instead of rounding", () => {
    expect(humanToBaseUnits(9.9e-7, 6)).toBe(0n);
    expect(humanToBaseUnits(1e-6, 6)).toBe(1n);
    expect(humanToBaseUnits(1.5e-6, 6)).toBe(1n);
    expect(humanToBaseUnits(1e-7, 8)).toBe(10n);
  });

  it("expands large numbers written in exponent notation", () => {
    expect(humanToBaseUnits(1e21, 6)).toBe(10n ** 27n);
    expect(humanToBaseUnits(1.5e21, 0)).toBe(1_500_000_000_000_000_000_000n);
  });

  it("truncates extra decimals in string input", () => {
    expect(humanToBaseUnits("1.2345678", 6)).toBe(1_234_567n);
    expect(humanToBaseUnits(" 2 ", 6)).toBe(2_000_000n);
  });

  it("rejects non-finite, negative and malformed input", () => {
    for (const bad of [NaN, Infinity, -1, -0.5, "-0.5", "1.2.3", "", "abc", "1e5", ".5", "5."]) {
      expect(() => humanToBaseUnits(bad as number | string, 6)).toThrow();
    }
  });
});
