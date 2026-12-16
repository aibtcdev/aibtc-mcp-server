import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";

function hexOf(cv: unknown, serializeCV: (v: any) => string | Uint8Array): string {
  const s = serializeCV(cv);
  return typeof s === "string" ? (s.startsWith("0x") ? s : `0x${s}`) : `0x${Buffer.from(s).toString("hex")}`;
}

describe("errors surface instead of being swallowed", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tenero getMarketSummary rejects when the pools request fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/pools/")) return new Response("boom", { status: 500 });
        return new Response(
          JSON.stringify({ statusCode: 200, message: "Success", data: { price_usd: 1 } }),
          { status: 200 }
        );
      })
    );
    const tenero = await import("../../src/services/tenero-api.js");
    await expect(tenero.getMarketSummary("SP1.tok")).rejects.toThrow(/Tenero API error 500/);
  });

  it("Bitflow Keeper rejects a non-JSON 200 body and an unconfirmed cancel", async () => {
    const { randomPrivateKey, getAddressFromPrivateKey } = await import("@stacks/transactions");
    const priv = randomPrivateKey();
    const account = { address: getAddressFromPrivateKey(priv, "mainnet"), privateKey: priv, network: "mainnet" } as any;

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>gateway</html>", { status: 200 })));
    const { BitflowService } = await import("../../src/services/bitflow.service.js");
    const svc = new BitflowService("mainnet");
    await expect(svc.getOrCreateKeeperContract(account.address)).rejects.toThrow(/invalid JSON/);

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
    await expect(svc.cancelKeeperOrder("order-1", account)).rejects.toThrow(/did not confirm/);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "Invalid signature" }), { status: 401 }))
    );
    await expect(svc.cancelKeeperOrder("order-1", account)).rejects.toThrow(/HTTP 401.*Invalid signature/);
  });

  it("Bitflow Keeper does not return a contract of another keeper type", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            keeperContracts: [{ contractIdentifier: "SP1.other", contractStatus: "ok", keeperType: "OTHER" }],
          }),
          { status: 200 }
        )
      )
    );
    const { BitflowService } = await import("../../src/services/bitflow.service.js");
    const svc = new BitflowService("mainnet");
    await expect(svc.getOrCreateKeeperContract("SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1")).rejects.toThrow(
      /No existing Bitflow Keeper contract/
    );
  });

  it("stacks_market_quote_buy errors when the quote tuple is missing a field", async () => {
    const { responseOkCV, tupleCV, uintCV, serializeCV } = await import("@stacks/transactions");
    const hex = hexOf(responseOkCV(tupleCV({ cost: uintCV(1n) })), serializeCV);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ okay: true, result: hex }), { status: 200 }))
    );
    const { registerStacksMarketTools } = await import("../../src/tools/stacks-market.tools.js");
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    registerStacksMarketTools({
      registerTool: (name: string, _cfg: any, cb: (...args: any[]) => Promise<any>) => handlers.set(name, cb),
    } as unknown as McpServer);
    const res = await handlers.get("stacks_market_quote_buy")!({ market_id: "1", shares: "1", side: 0 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/missing "total"/);
  });

  it("Zest getUserPosition throws on a failed read or a contract error", async () => {
    const { responseErrorCV, uintCV, serializeCV } = await import("@stacks/transactions");
    const { ZestProtocolService } = await import("../../src/services/zest.service.js");
    const zest = new ZestProtocolService("mainnet");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ okay: false, cause: "Runtime error" }), { status: 200 }))
    );
    await expect(zest.getUserPosition("sBTC", "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1")).rejects.toThrow(
      /Runtime error/
    );

    const errHex = hexOf(responseErrorCV(uintCV(900003n)), serializeCV);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ okay: true, result: errHex }), { status: 200 }))
    );
    await expect(zest.getUserPosition("sBTC", "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1")).rejects.toThrow(
      /err u900003/
    );
  });

  it("base64ContentSchema rejects strings Node would silently decode", async () => {
    const { base64ContentSchema } = await import("../../src/utils/base64.js");
    expect(base64ContentSchema.safeParse("!!!not-base64!!!").success).toBe(false);
    expect(base64ContentSchema.safeParse("aGVsbG8").success).toBe(false);
    expect(base64ContentSchema.safeParse("").success).toBe(false);
    expect(base64ContentSchema.safeParse("aGVsbG8=").success).toBe(true);
    expect(base64ContentSchema.safeParse("not+base6w==").success).toBe(true);
  });
});
