import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateApiClientOptions } from "../../src/services/x402.service.js";

const mockCreateApiClient = vi.fn();
const mockPost = vi.fn();
const mockGetStxBalance = vi.fn();
const mockGetMempoolFees = vi.fn();

vi.mock("../../src/services/x402.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/x402.service.js")>();
  return {
    ...actual,
    getAccount: vi.fn(async () => ({
      address: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
      privateKey: "0".repeat(64),
      network: "mainnet",
    })),
    createApiClient: (...args: unknown[]) => mockCreateApiClient(...args),
    NETWORK: "mainnet",
  };
});

vi.mock("../../src/services/sbtc.service.js", () => ({
  getSbtcService: () => ({ getBalance: async () => ({ balance: "1000000" }) }),
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({
    getStxBalance: (...args: unknown[]) => mockGetStxBalance(...args),
    getMempoolFees: (...args: unknown[]) => mockGetMempoolFees(...args),
  }),
}));

const { registerInboxX402Tools } = await import("../../src/tools/inbox-x402.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean }>;

function getHandler(): Handler {
  let handler: Handler | undefined;
  const server = {
    registerTool: (_name: string, _config: unknown, h: Handler) => {
      handler = h;
    },
  };
  registerInboxX402Tools(server as never);
  return handler!;
}

const ARGS = {
  recipientBtcAddress: "bc1qexample",
  recipientStxAddress: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
  content: "hi",
};

describe("send_inbox_message_direct payment path", () => {
  beforeEach(() => {
    mockGetStxBalance.mockReset().mockResolvedValue({ balance: "10000000" });
    mockGetMempoolFees.mockReset().mockResolvedValue({ contract_call: { medium_priority: 2500 } });
    mockPost.mockReset();
    mockCreateApiClient.mockReset().mockImplementation(
      async (_baseUrl: string, options?: CreateApiClientOptions) => ({
        post: async (...postArgs: unknown[]) => mockPost(options, ...postArgs),
      })
    );
  });

  it("routes self-paid payments through createApiClient and checks STX gas in onBeforePayment", async () => {
    mockPost.mockImplementationOnce(async (options?: CreateApiClientOptions) => {
      await options?.onBeforePayment?.({
        amount: "100",
        asset: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
        recipient: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
        network: "mainnet",
        account: {
          address: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
          privateKey: "0".repeat(64),
          network: "mainnet",
        },
        sponsored: false,
      });
      return { data: { ok: true }, headers: {} };
    });

    const result = await getHandler()(ARGS);

    expect(result.isError).toBeFalsy();
    expect(mockCreateApiClient).toHaveBeenCalledWith(
      "https://aibtc.com/api/inbox",
      expect.objectContaining({
        toolName: "send_inbox_message_direct",
        onBeforePayment: expect.any(Function),
      })
    );
    expect(mockGetStxBalance).toHaveBeenCalledOnce();
    expect(mockGetMempoolFees).toHaveBeenCalledOnce();
  });

  it("routes sponsored payments through createApiClient and skips STX gas preflight", async () => {
    mockPost.mockImplementationOnce(async (options?: CreateApiClientOptions) => {
      await options?.onBeforePayment?.({
        amount: "100",
        asset: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
        recipient: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
        network: "mainnet",
        account: {
          address: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
          privateKey: "0".repeat(64),
          network: "mainnet",
        },
        sponsored: true,
        accepted: {
          scheme: "exact",
          network: "stacks:1",
          amount: "100",
          asset: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
          payTo: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP",
          maxTimeoutSeconds: 300,
          extra: { feePayer: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP" },
        },
      });
      return { data: { ok: true }, headers: {} };
    });

    const result = await getHandler()(ARGS);

    expect(result.isError).toBeFalsy();
    expect(mockGetStxBalance).not.toHaveBeenCalled();
    expect(mockGetMempoolFees).not.toHaveBeenCalled();
  });
});
