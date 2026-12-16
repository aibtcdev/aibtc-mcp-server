import { beforeEach, describe, expect, it, vi } from "vitest";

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

const mockGetAccount = vi.fn();
const mockTransferStx = vi.fn();
const mockBroadcastSignedTransaction = vi.fn();
const mockSponsoredStxTransfer = vi.fn();
const mockResolveFeeSetting = vi.fn();

vi.mock("../../src/services/x402.service.js", () => ({
  getAccount: mockGetAccount,
  NETWORK: "mainnet",
}));

vi.mock("../../src/transactions/builder.js", () => ({
  transferStx: mockTransferStx,
  broadcastSignedTransaction: mockBroadcastSignedTransaction,
}));

vi.mock("../../src/transactions/sponsor-builder.js", async (importOriginal) => ({
  sponsorReport: (await importOriginal<typeof import("../../src/transactions/sponsor-builder.js")>()).sponsorReport,
  sponsoredStxTransfer: mockSponsoredStxTransfer,
}));

vi.mock("../../src/utils/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/index.js")>();
  return {
    ...actual,
    resolveFeeSetting: mockResolveFeeSetting,
  };
});

const { registerTransferTools } = await import("../../src/tools/transfer.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function setupTransferTools() {
  const tools = new Map<string, Handler>();
  registerTransferTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      tools.set(name, handler);
    },
  } as never);
  return tools;
}

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  privateKey: "0".repeat(64),
  network: "mainnet" as const,
};
const RECIPIENT = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const TXID = "ab".repeat(32);

describe("transfer tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAccount.mockResolvedValue(ACCOUNT);
    mockResolveFeeSetting.mockResolvedValue(250n);
    mockTransferStx.mockResolvedValue({ txid: TXID, rawTx: "0102" });
    mockSponsoredStxTransfer.mockResolvedValue({ txid: TXID, rawTx: "0102" });
    mockBroadcastSignedTransaction.mockResolvedValue({ txid: TXID, rawTx: "0102" });
  });

  it("transfers STX on the standard path using resolved fees", async () => {
    const tools = setupTransferTools();
    const res = await tools.get("transfer_stx")!({
      recipient: RECIPIENT,
      amount: "2000000",
      memo: "coffee",
      fee: "medium",
    });

    expect(res.isError).toBeFalsy();
    expect(mockResolveFeeSetting).toHaveBeenCalledWith("medium", "mainnet", "token_transfer");
    expect(mockTransferStx).toHaveBeenCalledWith(ACCOUNT, RECIPIENT, 2_000_000n, "coffee", 250n);
    expect(mockSponsoredStxTransfer).not.toHaveBeenCalled();

    const body = JSON.parse(res.content[0].text);
    expect(body).toMatchObject({
      success: true,
      txid: TXID,
      from: ACCOUNT.address,
      recipient: RECIPIENT,
      amount: "2 STX",
      amountMicroStx: "2000000",
      memo: "coffee",
      network: "mainnet",
    });
    expect(body.sponsored).toBeUndefined();
  });

  it("routes sponsored STX transfers through sponsoredStxTransfer without resolving fee", async () => {
    const tools = setupTransferTools();
    const res = await tools.get("transfer_stx")!({
      recipient: RECIPIENT,
      amount: "500000",
      sponsored: true,
    });

    expect(res.isError).toBeFalsy();
    expect(mockResolveFeeSetting).not.toHaveBeenCalled();
    expect(mockTransferStx).not.toHaveBeenCalled();
    expect(mockSponsoredStxTransfer).toHaveBeenCalledWith(
      ACCOUNT,
      RECIPIENT,
      500_000n,
      undefined,
      "mainnet"
    );

    const body = JSON.parse(res.content[0].text);
    expect(body.sponsored).toBe(true);
    expect(body.memo).toBeNull();
  });

  it("returns an error response when transfer_stx fails", async () => {
    mockTransferStx.mockRejectedValue(new Error("spend limit exceeded"));
    const tools = setupTransferTools();

    const res = await tools.get("transfer_stx")!({
      recipient: RECIPIENT,
      amount: "1000",
    });

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("spend limit exceeded");
  });

  it("broadcasts a signed transaction and surfaces broadcast failures", async () => {
    const tools = setupTransferTools();

    const ok = await tools.get("broadcast_transaction")!({ signedTx: "0xdeadbeef" });
    expect(ok.isError).toBeFalsy();
    expect(mockBroadcastSignedTransaction).toHaveBeenCalledWith("0xdeadbeef", "mainnet");
    expect(JSON.parse(ok.content[0].text)).toMatchObject({
      success: true,
      txid: TXID,
      network: "mainnet",
    });

    mockBroadcastSignedTransaction.mockRejectedValueOnce(new Error("bad nonce"));
    const fail = await tools.get("broadcast_transaction")!({ signedTx: "0xdeadbeef" });
    expect(fail.isError).toBe(true);
    expect(fail.content[0].text).toContain("bad nonce");
  });
});
