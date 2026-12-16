import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";

describe("tool audit regression fixes", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...savedEnv };
  });

  it("UnisatIndexer includes UNISAT_API_KEY .env hint on 429 when unset", async () => {
    delete process.env.UNISAT_API_KEY;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rate limit exceeded", { status: 429, statusText: "Too Many Requests" }))
    );

    const { UnisatIndexer } = await import("../../src/services/unisat-indexer.js");
    const indexer = new UnisatIndexer("mainnet");
    await expect(indexer.getRuneBalances("bc1qtest")).rejects.toThrow(/UNISAT_API_KEY/);
  });

  it("tenero-api formats TimeoutError into a clear timeout message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
      })
    );

    const { getMarketStats } = await import("../../src/services/tenero-api.js");
    await expect(getMarketStats()).rejects.toThrow(/Tenero API request timed out/);
  });

  it("tenero-api sends x-api-key, adds TENERO_API_KEY hint on 429, and uses updated OpenAPI routes", async () => {
    delete process.env.TENERO_API_KEY;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rate limit", { status: 429 }))
    );
    const tenero = await import("../../src/services/tenero-api.js");
    await expect(tenero.getMarketStats()).rejects.toThrow(/TENERO_API_KEY/);

    process.env.TENERO_API_KEY = "test-tenero-key";
    const seen: Array<{ url: string; apiKey?: string }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seen.push({ url, apiKey: headers["x-api-key"] });
        if (url.includes("/holders")) {
          return new Response(
            JSON.stringify({ statusCode: 200, message: "Success", data: { rows: [{ wallet_address: "SP1" }], next: null } }),
            { status: 200 }
          );
        }
        if (url.includes("/pools/?token_address=")) {
          return new Response(
            JSON.stringify({ statusCode: 200, message: "Success", data: { rows: [{ pool_id: "p1" }] } }),
            { status: 200 }
          );
        }
        if (url.includes("/tokens/?search=")) {
          return new Response(
            JSON.stringify({ statusCode: 200, message: "Success", data: { rows: [{ symbol: "sBTC" }] } }),
            { status: 200 }
          );
        }
        if (url.includes("/pools/?search=")) {
          return new Response(
            JSON.stringify({ statusCode: 200, message: "Success", data: { rows: [{ pool_id: "p-sbtc" }] } }),
            { status: 200 }
          );
        }
        if (url.includes("/wallets/search?q=")) {
          return new Response(
            JSON.stringify({ statusCode: 200, message: "Success", data: [{ wallet_address: "SP2", name: "sbtc.btc" }] }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            statusCode: 200,
            message: "Success",
            data: { address: "SP1.tok", holder_count: 42, top10_holders_pct: 55.2, price_usd: 1.5 },
          }),
          { status: 200 }
        );
      })
    );

    const summary = (await tenero.getMarketSummary("SP1.tok")) as Record<string, unknown>;
    expect(summary.price_usd).toBe(1.5);
    expect(Array.isArray(summary.pools)).toBe(true);

    const holders = (await tenero.getHolderStats("SP1.tok")) as Record<string, unknown>;
    expect(holders.holder_count).toBe(42);
    expect((holders.holders as unknown[]).length).toBe(1);

    const search = (await tenero.searchTokens("sbtc")) as Record<string, unknown>;
    expect((search.tokens as unknown[]).length).toBe(1);
    expect((search.pools as unknown[]).length).toBe(1);
    expect((search.wallets as unknown[]).length).toBe(1);

    expect(seen.every((s) => s.url.startsWith("https://beta-api.tenero.io/v1/stacks/"))).toBe(true);
    expect(seen.every((s) => s.apiKey === "test-tenero-key")).toBe(true);
  });

  it("ordinals_get_listings explains Magic Eden Bitcoin API discontinuation on 503", async () => {
    delete process.env.MAGIC_EDEN_API_KEY;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no healthy upstream", { status: 503 }))
    );

    const { registerOrdinalsMarketplaceTools } = await import(
      "../../src/tools/ordinals-marketplace.tools.js"
    );
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    const fakeServer = {
      registerTool: (name: string, _cfg: any, cb: (...args: any[]) => Promise<any>) => {
        handlers.set(name, cb);
      },
    } as unknown as McpServer;
    registerOrdinalsMarketplaceTools(fakeServer);

    const res = await handlers.get("ordinals_get_listings")!({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/discontinued its Bitcoin Ordinals marketplace/i);
    expect(res.content[0].text).toMatch(/ordinals_p2p_\*/);
  });

  it("stacks_market_list surfaces clear unreachable message mentioning on-chain tools", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const cause = new Error("getaddrinfo ENOTFOUND api.stacksmarket.app");
        const err = new TypeError("fetch failed");
        (err as any).cause = cause;
        throw err;
      })
    );

    const { registerStacksMarketTools } = await import(
      "../../src/tools/stacks-market.tools.js"
    );
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    const fakeServer = {
      registerTool: (name: string, _cfg: any, cb: (...args: any[]) => Promise<any>) => {
        handlers.set(name, cb);
      },
    } as unknown as McpServer;
    registerStacksMarketTools(fakeServer);

    const res = await handlers.get("stacks_market_list")!({ limit: 5 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/api\.stacksmarket\.app.*unreachable/i);
    expect(res.content[0].text).toMatch(/stacks_market_get_position/);
  });

  it("get_stx_balance formats fractional STX without truncating decimals", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            balance: "49610647",
            locked: {
              amount: "1250000",
              lock_tx_id: "",
              stacks_lock_height: 0,
              burn_lock_height: 0,
              burn_unlock_height: 0,
            },
            mempool: null,
          }),
          { status: 200 }
        )
      )
    );

    const { registerWalletTools } = await import("../../src/tools/wallet.tools.js");
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    const fakeServer = {
      registerTool: (name: string, _cfg: any, cb: (...args: any[]) => Promise<any>) => {
        handlers.set(name, cb);
      },
    } as unknown as McpServer;
    registerWalletTools(fakeServer);

    const res = await handlers.get("get_stx_balance")!({
      address: "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1",
    });
    expect(res.isError).toBeUndefined();
    const body = JSON.parse(res.content[0].text);
    expect(body.balance.stx).toBe("49.610647 STX");
    expect(body.locked.stx).toBe("1.25 STX");
  });

  it("stacks_market_quote_buy and quote_sell call quote-buy/sell-yes/no and unwrap tuple response", async () => {
    const { responseOkCV, tupleCV, uintCV, serializeCV } = await import("@stacks/transactions");
    const buyHex =
      "0x" +
      serializeCV(
        responseOkCV(
          tupleCV({
            cost: uintCV(1_000_000n),
            total: uintCV(1_040_000n),
            feeLP: uintCV(10_000n),
            feeProtocol: uintCV(30_000n),
          })
        )
      );
    const sellHex =
      "0x" +
      serializeCV(
        responseOkCV(
          tupleCV({
            proceeds: uintCV(500_000n),
            total: uintCV(480_000n),
            feeLP: uintCV(5_000n),
            feeProtocol: uintCV(15_000n),
          })
        )
      );

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        const resultHex = url.includes("quote-sell-") ? sellHex : buyHex;
        return new Response(JSON.stringify({ okay: true, result: resultHex }), { status: 200 });
      })
    );

    const { registerStacksMarketTools } = await import("../../src/tools/stacks-market.tools.js");
    const handlers = new Map<string, (...args: any[]) => Promise<any>>();
    const fakeServer = {
      registerTool: (name: string, _cfg: any, cb: (...args: any[]) => Promise<any>) => {
        handlers.set(name, cb);
      },
    } as unknown as McpServer;
    registerStacksMarketTools(fakeServer);

    const buyRes = await handlers.get("stacks_market_quote_buy")!({
      market_id: "1770756779995",
      shares: "1",
      side: 0,
    });
    expect(buyRes.isError).toBeUndefined();
    const buyBody = JSON.parse(buyRes.content[0].text);
    expect(buyBody.cost_ustx).toBe(1_000_000);
    expect(buyBody.cost_stx).toBe(1);
    expect(buyBody.total_ustx).toBe(1_040_000);
    expect(buyBody.fee_lp_ustx).toBe(10_000);
    expect(buyBody.fee_protocol_ustx).toBe(30_000);

    const sellRes = await handlers.get("stacks_market_quote_sell")!({
      market_id: "1770756779995",
      shares: "1",
      side: 1,
    });
    expect(sellRes.isError).toBeUndefined();
    const sellBody = JSON.parse(sellRes.content[0].text);
    expect(sellBody.side).toBe("NO");
    expect(sellBody.proceeds_ustx).toBe(500_000);
    expect(sellBody.total_ustx).toBe(480_000);

    expect(calledUrls.some((u) => u.includes("/quote-buy-yes"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("/quote-sell-no"))).toBe(true);
  });

  it("BitflowService Keeper uses /getKeeperContracts and signed /cancelOrder requests", async () => {
    const { randomPrivateKey, getAddressFromPrivateKey } = await import("@stacks/transactions");
    const priv = randomPrivateKey();
    const addr = getAddressFromPrivateKey(priv, "mainnet");

    const calls: Array<{ url: string; method?: string; body?: Record<string, unknown> }> = [];
    let contractsCallCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method: init?.method, body });
        if (url.includes("/getKeeperContracts")) {
          contractsCallCount++;
          if (contractsCallCount === 1) {
            return new Response(
              JSON.stringify({
                keeperContracts: [
                  {
                    contractIdentifier: `${addr}.keeper-1`,
                    contractStatus: "contractDeploymentSuccess",
                    keeperType: "MULTI_ACTION_V1",
                  },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ keeperContracts: [] }), { status: 200 });
        }
        if (url.includes("/createKeeperContract")) {
          return new Response(
            JSON.stringify({
              keeperContract: {
                contractIdentifier: `${addr}.keeper-new`,
                contractStatus: "contractDeploymentNotStarted",
              },
            }),
            { status: 200 }
          );
        }
        if (url.includes("/cancelOrder")) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      })
    );

    const { BitflowService } = await import("../../src/services/bitflow.service.js");
    const svc = new BitflowService("mainnet");

    const contract = await svc.getOrCreateKeeperContract(addr);
    expect(contract.contractIdentifier).toBe(`${addr}.keeper-1`);
    expect(contract.status).toBe("contractDeploymentSuccess");

    const created = await svc.getOrCreateKeeperContract(addr, undefined, {
      address: addr,
      privateKey: priv,
      network: "mainnet",
    });
    expect(created.contractIdentifier).toBe(`${addr}.keeper-new`);
    const createCall = calls.find((c) => c.url.includes("/createKeeperContract"));
    expect(createCall?.body?.allActionsApproved).toBe("false");
    expect(createCall?.body?.deployContract).toBe("false");
    expect(typeof createCall?.body?.signature).toBe("string");

    const cancel = await svc.cancelKeeperOrder("order-123", {
      address: addr,
      privateKey: priv,
      network: "mainnet",
    });
    expect(cancel.success).toBe(true);

    const cancelCall = calls.find((c) => c.url.includes("/cancelOrder"));
    expect(cancelCall?.method).toBe("POST");
    expect(cancelCall?.body?.orderId).toBe("order-123");
    expect(cancelCall?.body?.stacksAddress).toBe(addr);
    expect(typeof cancelCall?.body?.timestamp).toBe("number");
    expect(typeof cancelCall?.body?.signature).toBe("string");
    expect(typeof cancelCall?.body?.publicKey).toBe("string");
  });

  it("ZestProtocolService.getUserPosition queries v0-5-data.get-user-position with (account, none)", async () => {
    const { responseOkCV, tupleCV, listCV, uintCV, principalCV, serializeCV } =
      await import("@stacks/transactions");
    const okHex =
      "0x" +
      serializeCV(
        responseOkCV(
          tupleCV({
            account: principalCV("SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1"),
            collateral: listCV([tupleCV({ aid: uintCV(3n), amount: uintCV(499n) })]),
            debt: listCV([]),
            "health-factor": uintCV(100000000n),
          })
        )
      );

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calledUrls.push(String(input));
        return new Response(JSON.stringify({ okay: true, result: okHex }), { status: 200 });
      })
    );

    const { ZestProtocolService } = await import("../../src/services/zest.service.js");
    const zest = new ZestProtocolService("mainnet");
    const pos = await zest.getUserPosition("sBTC", "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1");
    expect(pos).not.toBeNull();
    expect(pos?.suppliedShares).toBe("499");
    expect(pos?.borrowed).toBe("0");
    expect(pos?.healthFactor).toBe("100000000");
    expect(calledUrls.some((u) => u.includes("/v0-5-data/get-user-position"))).toBe(true);
  });

  it("ZestProtocolService sends PYTH_API_KEY Bearer header and skips Hermes when withdraw has zero debt", async () => {
    const { responseOkCV, tupleCV, listCV, uintCV, principalCV, serializeCV, randomPrivateKey, getAddressFromPrivateKey } =
      await import("@stacks/transactions");
    const priv = randomPrivateKey();
    const addr = getAddressFromPrivateKey(priv, "mainnet");

    process.env.PYTH_API_KEY = "test-pyth-key";
    const hermesAuthHeaders: Array<string | undefined> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url.includes("hermes.pyth.network")) {
          hermesAuthHeaders.push(headers.Authorization);
          return new Response(JSON.stringify({ binary: { data: ["aabb"] } }), { status: 200 });
        }
        return new Response("unexpected", { status: 500 });
      })
    );

    const { ZestProtocolService, ZestPythUnavailableError } = await import(
      "../../src/services/zest.service.js"
    );
    const zest = new ZestProtocolService("mainnet");
    await (zest as any).fetchZestPriceFeeds();
    expect(hermesAuthHeaders).toEqual([
      "Bearer test-pyth-key",
      "Bearer test-pyth-key",
      "Bearer test-pyth-key",
    ]);

    // Without PYTH_API_KEY on 401 -> error includes PYTH_API_KEY guidance
    delete process.env.PYTH_API_KEY;
    const zestNoKey = new ZestProtocolService("mainnet");
    const noDebtVaultHex =
      "0x" +
      serializeCV(
        responseOkCV(
          tupleCV({
            account: principalCV(addr),
            collateral: listCV([tupleCV({ aid: uintCV(3n), amount: uintCV(100n) })]),
            debt: listCV([]),
          })
        )
      );
    const withDebtVaultHex =
      "0x" +
      serializeCV(
        responseOkCV(
          tupleCV({
            account: principalCV(addr),
            collateral: listCV([tupleCV({ aid: uintCV(3n), amount: uintCV(100n) })]),
            debt: listCV([tupleCV({ aid: uintCV(0n), scaled: uintCV(50n) })]),
          })
        )
      );

    let debtMode = true;
    let hermesCalled = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("hermes.pyth.network")) {
          hermesCalled++;
          return new Response("unauthorized", { status: 401 });
        }
        if (url.includes("/convert-to-assets")) {
          return new Response(
            JSON.stringify({ okay: true, result: "0x" + serializeCV(responseOkCV(uintCV(100n))) }),
            { status: 200 }
          );
        }
        if (url.includes("/v0-market-vault/get-position")) {
          return new Response(
            JSON.stringify({ okay: true, result: debtMode ? withDebtVaultHex : noDebtVaultHex }),
            { status: 200 }
          );
        }
        return new Response("unexpected " + url, { status: 500 });
      })
    );

    // Indebted user must hit Hermes and surface PYTH_API_KEY hint on 401
    await expect(
      zestNoKey.withdraw({ address: addr, privateKey: priv, network: "mainnet" }, "sBTC", 50n)
    ).rejects.toThrow(/PYTH_API_KEY/);
    expect(hermesCalled).toBe(3);

    // Zero-debt user skips Hermes completely (no 401 failure) — fails only at broadcast mock if reached
    debtMode = false;
    hermesCalled = 0;
    const err = await zestNoKey
      .withdraw({ address: addr, privateKey: priv, network: "mainnet" }, "sBTC", 50n)
      .catch((e) => e);
    expect(err).not.toBeInstanceOf(ZestPythUnavailableError);
    expect(hermesCalled).toBe(0);
  });
});
