import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PRINCIPAL = "SM3WXM7T41Q3WD7A1JW9RW31VHG2PA9PJTQCMPBX7";

vi.mock("../../src/utils/storage.js", () => ({
  getHiroApiKey: vi.fn().mockResolvedValue(undefined),
  getStacksApiUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("child_process", () => ({
  exec: vi.fn((_cmd: string, cb?: (err: Error | null) => void) => {
    cb?.(null);
  }),
}));

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn(async (target: Parameters<typeof actual.readFile>[0], encoding?: BufferEncoding) => {
      if (String(target).endsWith("pillar-session.json")) {
        return JSON.stringify({
          walletAddress: PRINCIPAL,
          walletName: "main-smart-wallet",
          connectedAt: 1700000000000,
        });
      }
      return actual.readFile(target, encoding);
    }),
  };
});

vi.mock("../../src/services/x402.service.js", () => ({
  NETWORK: "mainnet",
  getWalletAddress: vi.fn().mockResolvedValue(PRINCIPAL),
}));

vi.mock("../../src/services/stacking.service.js", () => ({
  getStackingService: () => ({
    getStakerInfo: vi.fn().mockResolvedValue(null),
  }),
}));

const { registerPillarTools } = await import("../../src/tools/pillar.tools.js");
const { registerYieldDashboardTools } = await import("../../src/tools/yield-dashboard.tools.js");

interface ToolResponse {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

function createTrackingServer() {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<ToolResponse>>();
  const server = {
    registerTool: vi.fn(
      (
        name: string,
        _config: unknown,
        handler: (args: Record<string, unknown>) => Promise<ToolResponse>
      ) => {
        handlers.set(name, handler);
      }
    ),
  };
  return { server, handlers };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("pillar_position and yield_dashboard_overview v3 balance reads", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const rawUrl = String(input);
      if (rawUrl.includes("/extended/v1/address")) {
        throw new Error(`Retired v1 address endpoint called: ${rawUrl}`);
      }

      const url = new URL(rawUrl);
      if (url.hostname === "api.coingecko.com") {
        return jsonResponse({ bitcoin: { usd: 100000 } });
      }
      if (url.pathname === `/extended/v3/principals/${PRINCIPAL}/balances/stx`) {
        return jsonResponse({
          balance: "5000000",
          available: "5000000",
          locked: null,
          mempool: null,
        });
      }
      if (url.pathname === `/extended/v3/principals/${PRINCIPAL}/balances/ft`) {
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse({
            total: 3,
            limit: 1,
            cursor: { next: "cursor-page-2", previous: null, current: "cursor-page-1" },
            results: [
              {
                asset_identifier: "SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM.token-alex::alex",
                balance: "900000000",
              },
            ],
          });
        }
        return jsonResponse({
          total: 3,
          limit: 2,
          cursor: { next: null, previous: "cursor-page-1", current: "cursor-page-2" },
          results: [
            {
              asset_identifier: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token::sbtc-token",
              balance: "125000",
            },
            {
              asset_identifier: "SP2VCQJGH7PHP2DJK7Z0V48AGBHQAW3R3ZW1QF4N.zsbtc-v2-0::zsbtc",
              balance: "250000",
            },
          ],
        });
      }
      if (url.pathname.startsWith("/v2/contracts/call-read/")) {
        return jsonResponse({ okay: false, cause: "not mocked" });
      }
      if (url.pathname.startsWith("/v2/contracts/interface/")) {
        return new Response("Not deployed", { status: 404 });
      }
      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pillar_position reads sBTC and zsBTC balances across v3 FT cursor pages", async () => {
    const { server, handlers } = createTrackingServer();
    registerPillarTools(server as never);

    const handler = handlers.get("pillar_position");
    expect(handler).toBeDefined();

    const response = await handler!({});
    const payload = JSON.parse(response.content[0].text);

    expect(payload.success).toBe(true);
    expect(payload.walletBalance.sbtc).toBe(125000);
    expect(payload.position.collateral).toBe(250000);
  });

  it("yield_dashboard_overview reads STX and paginated sBTC balances via Hiro v3 endpoints", async () => {
    const { server, handlers } = createTrackingServer();
    registerYieldDashboardTools(server as never);

    const handler = handlers.get("yield_dashboard_overview");
    expect(handler).toBeDefined();

    const response = await handler!({});
    const payload = JSON.parse(response.content[0].text);

    expect(payload.walletStxMicroStx).toBe(5000000);
    expect(payload.walletSbtcSats).toBe(125000);
  });
});
