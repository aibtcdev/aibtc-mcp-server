import { beforeEach, describe, expect, it, vi } from "vitest";
import { PostConditionMode, cvToString } from "@stacks/transactions";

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
const mockCallContract = vi.fn();
const mockDeployContract = vi.fn();
const mockSponsoredContractCall = vi.fn();
const mockSponsoredContractDeploy = vi.fn();
const mockResolveFeeSetting = vi.fn();
const mockGetTransactionStatus = vi.fn();
const mockCallReadOnlyFunction = vi.fn();

vi.mock("../../src/services/x402.service.js", () => ({
  getAccount: mockGetAccount,
  NETWORK: "mainnet",
}));

vi.mock("../../src/transactions/builder.js", () => ({
  callContract: mockCallContract,
  deployContract: mockDeployContract,
}));

vi.mock("../../src/transactions/sponsor-builder.js", async (importOriginal) => ({
  sponsorReport: (await importOriginal<typeof import("../../src/transactions/sponsor-builder.js")>()).sponsorReport,
  sponsoredContractCall: mockSponsoredContractCall,
  sponsoredContractDeploy: mockSponsoredContractDeploy,
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getTransactionStatus: mockGetTransactionStatus,
  getHiroApi: () => ({
    callReadOnlyFunction: mockCallReadOnlyFunction,
  }),
}));

vi.mock("../../src/utils/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/index.js")>();
  return {
    ...actual,
    resolveFeeSetting: mockResolveFeeSetting,
  };
});

const { registerContractTools } = await import("../../src/tools/contract.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

function setupContractTools() {
  const tools = new Map<string, Handler>();
  registerContractTools({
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
const TXID = "cd".repeat(32);

describe("contract tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAccount.mockResolvedValue(ACCOUNT);
    mockResolveFeeSetting.mockResolvedValue(1_200n);
    mockCallContract.mockResolvedValue({ txid: TXID, rawTx: "01" });
    mockDeployContract.mockResolvedValue({ txid: TXID, rawTx: "02" });
    mockSponsoredContractCall.mockResolvedValue({ txid: TXID, rawTx: "03" });
    mockSponsoredContractDeploy.mockResolvedValue({ txid: TXID, rawTx: "04" });
    mockGetTransactionStatus.mockResolvedValue({ status: "success", tx_type: "contract_call" });
    mockCallReadOnlyFunction.mockResolvedValue({ okay: true, result: "0x0100000000000000000000000000000005" });
  });

  it("parses typed args and STX/FT/NFT post-conditions in deny mode", async () => {
    const tools = setupContractTools();
    const res = await tools.get("call_contract")!({
      contractAddress: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
      contractName: "vault",
      functionName: "swap",
      functionArgs: [{ type: "uint", value: 100 }],
      postConditionMode: "deny",
      maxStxSpend: "0",
      maxSbtcSpend: "0",
      postConditions: [
        { type: "stx", principal: ACCOUNT.address, conditionCode: "lte", amount: "5000" },
        {
          type: "ft",
          principal: `${ACCOUNT.address}.escrow`,
          asset: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
          assetName: "sbtc-token",
          conditionCode: "eq",
          amount: "100",
        },
        {
          type: "nft",
          principal: ACCOUNT.address,
          asset: "SP2KAF9RF86PVX3NEE27DFV1CQX0T4WGR41X3S45C.monkeys",
          assetName: "monkeys",
          tokenId: "7",
          notSend: true,
        },
      ],
    });

    expect(res.isError).toBeFalsy();
    expect(mockResolveFeeSetting).toHaveBeenCalledWith(undefined, "mainnet", "contract_call");
    expect(mockCallContract).toHaveBeenCalledTimes(1);

    const opts = mockCallContract.mock.calls[0][1];
    expect(opts.postConditionMode).toBe(PostConditionMode.Deny);
    expect(cvToString(opts.functionArgs[0])).toBe("u100");
    expect(opts.postConditions).toHaveLength(3);
    expect(opts.postConditions[0]).toMatchObject({ type: "stx-postcondition", condition: "lte" });
    expect(opts.postConditions[1]).toMatchObject({
      type: "ft-postcondition",
      address: `${ACCOUNT.address}.escrow`,
    });
    expect(opts.postConditions[2]).toMatchObject({
      type: "nft-postcondition",
      condition: "not-sent",
    });
    expect(opts.callerSpendCaps).toBeUndefined();
  });

  it("passes callerSpendCaps in allow mode and delegates sponsored calls without fee", async () => {
    const tools = setupContractTools();

    await tools.get("call_contract")!({
      contractAddress: ACCOUNT.address,
      contractName: "router",
      functionName: "go",
      functionArgs: [],
      postConditionMode: "allow",
      maxStxSpend: "10000",
      maxSbtcSpend: "250",
    });
    expect(mockCallContract.mock.calls[0][1].postConditionMode).toBe(PostConditionMode.Allow);
    expect(mockCallContract.mock.calls[0][1].callerSpendCaps).toEqual({
      ustx: 10_000n,
      sats: 250n,
    });

    const sponsored = await tools.get("call_contract")!({
      contractAddress: ACCOUNT.address,
      contractName: "router",
      functionName: "go",
      functionArgs: [],
      postConditionMode: "deny",
      maxStxSpend: "0",
      maxSbtcSpend: "0",
      sponsored: true,
    });
    expect(mockSponsoredContractCall).toHaveBeenCalledTimes(1);
    expect(JSON.parse(sponsored.content[0].text).sponsored).toBe(true);
  });

  it.each([
    ["non-object post condition", ["bad"]],
    ["invalid stx conditionCode", [{ type: "stx", principal: ACCOUNT.address, conditionCode: "nope", amount: "1" }]],
    ["invalid post condition type", [{ type: "unknown", principal: ACCOUNT.address }]],
  ])("rejects malformed post-conditions (%s)", async (_label, postConditions) => {
    const tools = setupContractTools();
    const res = await tools.get("call_contract")!({
      contractAddress: ACCOUNT.address,
      contractName: "vault",
      functionName: "swap",
      functionArgs: [],
      postConditionMode: "deny",
      maxStxSpend: "0",
      maxSbtcSpend: "0",
      postConditions,
    });
    expect(res.isError).toBe(true);
  });

  it("deploys contracts via standard and sponsored paths", async () => {
    const tools = setupContractTools();

    const std = await tools.get("deploy_contract")!({
      contractName: "hello-world",
      codeBody: "(define-read-only (hi) (ok true))",
      fee: "high",
    });
    expect(std.isError).toBeFalsy();
    expect(mockResolveFeeSetting).toHaveBeenCalledWith("high", "mainnet", "smart_contract");
    expect(mockDeployContract).toHaveBeenCalledWith(ACCOUNT, {
      contractName: "hello-world",
      codeBody: "(define-read-only (hi) (ok true))",
      fee: 1_200n,
    });

    const spon = await tools.get("deploy_contract")!({
      contractName: "hello-world",
      codeBody: "(define-read-only (hi) (ok true))",
      sponsored: true,
    });
    expect(spon.isError).toBeFalsy();
    expect(mockSponsoredContractDeploy).toHaveBeenCalledWith(
      ACCOUNT,
      { contractName: "hello-world", codeBody: "(define-read-only (hi) (ok true))" },
      "mainnet"
    );
  });

  it("fetches transaction status and calls read-only functions", async () => {
    const tools = setupContractTools();

    const statusRes = await tools.get("get_transaction_status")!({ txid: TXID });
    expect(JSON.parse(statusRes.content[0].text)).toMatchObject({
      txid: TXID,
      status: "success",
      network: "mainnet",
    });

    const roRes = await tools.get("call_read_only_function")!({
      contractId: `${ACCOUNT.address}.counter`,
      functionName: "get-count",
      functionArgs: [],
    });
    expect(mockCallReadOnlyFunction).toHaveBeenCalledWith(
      `${ACCOUNT.address}.counter`,
      "get-count",
      [],
      ACCOUNT.address
    );
    expect(JSON.parse(roRes.content[0].text)).toMatchObject({
      contractId: `${ACCOUNT.address}.counter`,
      function: "get-count",
      okay: true,
    });
  });
});
