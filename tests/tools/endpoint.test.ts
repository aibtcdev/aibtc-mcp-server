import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCreateApiClient = vi.fn();
const mockProbe = vi.fn();
const mockCheckSufficientBalance = vi.fn();
const mockGenerateDedupKey = vi.fn(() => "dedup-key");
const mockCheckDedupCache = vi.fn(() => null);
const mockRecordTransaction = vi.fn();
const mockExtractPaymentIdFromPaymentSignature = vi.fn(() => "pay_endpoint_123");
const mockExtractTxidFromPaymentSignature = vi.fn(() => null);
const mockPollTransactionConfirmation = vi.fn();
let lightningUnlocked = false;

vi.mock("../../src/services/x402.service.js", () => ({
  createApiClient: mockCreateApiClient,
  API_URL: "https://aibtc.com",
  probeEndpoint: mockProbe,
  formatPaymentAmount: vi.fn((amount: string, asset: string) => `${amount} ${asset}`),
  checkSufficientBalance: mockCheckSufficientBalance,
  generateDedupKey: mockGenerateDedupKey,
  checkDedupCache: mockCheckDedupCache,
  recordTransaction: mockRecordTransaction,
  NETWORK: "mainnet",
  getPaymentGas: (config: { x402PaymentGas?: unknown } | undefined) => config?.x402PaymentGas,
  getL402Payment: (config: { l402Payment?: unknown } | undefined) => config?.l402Payment,
  X402_DEDUP_TTL_MS: 60_000,
}));

vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({ isUnlocked: () => lightningUnlocked }),
}));

vi.mock("../../src/utils/x402-recovery.js", () => ({
  extractPaymentIdFromPaymentSignature: mockExtractPaymentIdFromPaymentSignature,
  extractTxidFromPaymentSignature: mockExtractTxidFromPaymentSignature,
  pollTransactionConfirmation: mockPollTransactionConfirmation,
}));

const { registerEndpointTools } = await import("../../src/tools/endpoint.tools.js");

interface RegisteredTool {
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

function createTrackingServer() {
  const tools = new Map<string, RegisteredTool>();
  const server = {
    registerTool: vi.fn(
      (
        name: string,
        _config: { description: string; inputSchema: unknown },
        handler: RegisteredTool["handler"]
      ) => {
        tools.set(name, { handler });
      }
    ),
  };
  return { server, tools };
}

function buildOkResponse(opts: {
  data: unknown;
  paymentAttempted: boolean;
  headers?: Record<string, string>;
  gas?: { sponsored: boolean; feeUstx: string };
}) {
  const headers: Record<string, string> = {
    ...(opts.headers ?? {}),
  };
  if (opts.paymentAttempted) {
    headers["payment-signature"] = "encoded-payment-sig";
  }
  return {
    data: opts.data,
    headers,
    config: { headers, ...(opts.gas && { x402PaymentGas: opts.gas }) },
  };
}

describe("execute_x402_endpoint canonical error handling", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateDedupKey.mockReturnValue("dedup-key");
    mockCheckDedupCache.mockReturnValue(null);
    mockExtractPaymentIdFromPaymentSignature.mockReturnValue("pay_endpoint_123");
    mockExtractTxidFromPaymentSignature.mockReturnValue(null);
  });

  it("surfaces canonical payment status instead of txid fallback when available", async () => {
    const request = vi.fn().mockRejectedValue({
      message: "Payment retry limit exceeded",
      config: {
        headers: {
          "payment-signature": "encoded-payment",
        },
      },
      response: {
        status: 402,
        data: { error: "still processing" },
      },
      x402PaymentStatus: {
        paymentId: "pay_endpoint_123",
        status: "queued",
        checkStatusUrl: "https://aibtc.com/api/payment-status/pay_endpoint_123",
      },
      x402PaymentDecision: {
        summary:
          "Payment pay_endpoint_123 is still queued. Keep polling the same paymentId; do not rebuild or sign a second payment.",
      },
    });
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);

    const tool = tools.get("execute_x402_endpoint");
    expect(tool).toBeDefined();

    const result = (await tool!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Canonical payment status:");
    expect(result.content[0].text).toContain("paymentId: pay_endpoint_123");
    expect(result.content[0].text).toContain("status: queued");
    expect(result.content[0].text).toContain("Guidance:");
    expect(result.content[0].text).not.toContain("Operational fallback only:");
    expect(mockPollTransactionConfirmation).not.toHaveBeenCalled();
  });

  it("says Lightning sats were spent when an L402 retry fails after paying", async () => {
    const request = vi.fn().mockRejectedValue({
      message: "Request failed with status code 500",
      config: {
        headers: {},
        l402Payment: { amountSats: 250, feesPaidSats: 3, reusedCachedCredential: false },
      },
      response: { status: 500, data: { error: "upstream" } },
    });
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);

    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://ln.example/report",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("HTTP 500");
    expect(result.content[0].text).toMatch(/250 sats \(\+3 sats routing fees\) were paid; the credential is cached/);
    expect(mockRecordTransaction).not.toHaveBeenCalled();
  });

  it("answers a blocked L402 retry with Lightning guidance, not a Stacks txid lookup", async () => {
    mockCheckDedupCache.mockResolvedValueOnce("l402:abc");
    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);

    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://ln.example/report",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }> };
    const text = result.content[0].text;
    expect(text.startsWith("{"), text).toBe(true);
    const body = JSON.parse(text);

    expect(body.message).toMatch(/Lightning invoice/);
    expect(body.note).toMatch(/lightning_status/);
    expect(JSON.stringify(body)).not.toMatch(/get_account_transactions/);
  });

  it("blocks an identical retry when the paid L402 credential was rejected or the payment outcome is unknown", async () => {
    for (const flags of [{ credentialDropped: true }, { outcomeUnknown: true }]) {
      mockRecordTransaction.mockClear();
      const request = vi.fn().mockRejectedValue({
        message: "rejected",
        config: { headers: {}, l402Payment: { amountSats: 250, feesPaidSats: 3, reusedCachedCredential: false, ...flags } },
        response: { status: 403, data: {} },
      });
      mockCreateApiClient.mockResolvedValue({ request });
      const { server, tools } = createTrackingServer();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      registerEndpointTools(server as any);

      const result = (await tools.get("execute_x402_endpoint")!.handler({
        method: "GET",
        url: "https://ln.example/report",
        autoApprove: true,
      })) as { content: Array<{ type: string; text: string }> };

      expect(result.content[0].text).toMatch(/blocked for the dedup window/);
      expect(mockRecordTransaction).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^l402:/));
    }
  });

  it("falls back to txid recovery only when canonical polling data is absent", async () => {
    const request = vi.fn().mockRejectedValue({
      message: "Payment retry limit exceeded",
      config: {
        headers: {
          "payment-signature": "encoded-payment",
        },
      },
      response: {
        status: 402,
        data: { error: "still processing" },
      },
    });
    mockCreateApiClient.mockResolvedValue({ request });
    mockExtractTxidFromPaymentSignature.mockReturnValue("txid_123");
    mockPollTransactionConfirmation.mockResolvedValue({
      txid: "txid_123",
      status: "pending",
      explorer: "https://explorer.example/txid_123",
    });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);

    const tool = tools.get("execute_x402_endpoint");
    expect(tool).toBeDefined();

    const result = (await tool!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Canonical payment status was unavailable");
    expect(result.content[0].text).toContain("txid: txid_123");
    expect(mockPollTransactionConfirmation).toHaveBeenCalledWith("txid_123", "mainnet");
  });

  it("gives the paymentId, not a txid, when a signed payment's txid is unknown", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue(null);
    mockCreateApiClient.mockResolvedValue({
      request: vi.fn().mockRejectedValue({
        message: "socket hang up",
        config: { headers: { "payment-signature": "encoded-payment" } },
      }),
    });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("paymentId: pay_endpoint_123");
    expect(result.content[0].text).toContain("get_account_transactions");
    expect(result.content[0].text).not.toContain("txid:");
    expect(mockPollTransactionConfirmation).not.toHaveBeenCalled();
  });

  it("says who paid gas when a self-paid payment was broadcast and settlement failed", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue("txid_123");
    mockPollTransactionConfirmation.mockResolvedValue({
      txid: "txid_123",
      status: "pending",
      explorer: "https://explorer.example/txid_123",
    });
    mockCreateApiClient.mockResolvedValue({
      request: vi.fn().mockRejectedValue({
        message: "Payment retry limit exceeded",
        config: {
          headers: { "payment-signature": "encoded-payment" },
          x402PaymentGas: { sponsored: false, feeUstx: "3000" },
        },
        response: { status: 502, data: { error: "settle failed" } },
      }),
    });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }> };

    expect(result.content[0].text).toContain(
      "Gas: self-paid; the payment was signed with a 3000 uSTX fee, charged only if it settles on chain."
    );
  });

  async function runSponsoredFailure(rejection: Record<string, unknown>) {
    mockExtractTxidFromPaymentSignature.mockReturnValue(null);
    mockCreateApiClient.mockResolvedValue({
      request: vi.fn().mockRejectedValue({
        message: "Payment retry limit exceeded",
        config: {
          headers: { "payment-signature": "encoded-payment" },
          x402PaymentGas: { sponsored: true, feeUstx: "0" },
        },
        ...rejection,
      }),
    });
    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    return (await tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }> };
  }

  it("says gas is sponsored on the canonical-status path", async () => {
    const result = await runSponsoredFailure({
      response: { status: 402, data: { error: "still processing" } },
      x402PaymentStatus: { paymentId: "pay_endpoint_123", status: "queued" },
    });
    expect(result.content[0].text).toContain("Canonical payment status:");
    expect(result.content[0].text).toContain("Gas: sponsored");
  });

  it("says gas is sponsored when the signed payment's txid is unknown", async () => {
    const result = await runSponsoredFailure({});
    expect(result.content[0].text).toContain("paymentId: pay_endpoint_123");
    expect(result.content[0].text).toContain("Gas: sponsored");
  });
});

describe("execute_x402_endpoint dedup recording on failed settlement (#630)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateDedupKey.mockReturnValue("dedup-key");
    mockCheckDedupCache.mockReturnValue(null);
  });

  async function runFailing(rejection: unknown) {
    mockCreateApiClient.mockResolvedValue({
      request: vi.fn().mockRejectedValue(rejection),
    });
    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    return tools.get("execute_x402_endpoint")!.handler({
      method: "GET",
      url: "https://aibtc.com/api/inbox/bc1example",
      autoApprove: true,
    });
  }

  it("records the broadcast txid when settlement fails with canonical status", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue("txid_broadcast");

    await runFailing({
      message: "Payment retry limit exceeded",
      config: { headers: { "payment-signature": "encoded-payment" } },
      response: { status: 402, data: { error: "still processing" } },
      x402PaymentStatus: { paymentId: "pay_1", status: "queued" },
    });

    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key", "txid_broadcast");
  });

  it("records the broadcast txid on the txid-recovery path", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue("txid_123");
    mockPollTransactionConfirmation.mockResolvedValue({
      txid: "txid_123",
      status: "pending",
      explorer: "https://explorer.example/txid_123",
    });

    await runFailing({
      message: "socket hang up",
      config: { headers: { "payment-signature": "encoded-payment" } },
    });

    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key", "txid_123");
  });

  it("records a pending marker when the broadcast txid is not observable", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue(null);

    await runFailing({
      message: "socket hang up",
      config: { headers: { "payment-signature": "encoded-payment" } },
    });

    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key", "pending:dedup-key");
  });

  it("does NOT record when the request failed before any payment was signed", async () => {
    mockExtractTxidFromPaymentSignature.mockReturnValue(null);

    await runFailing({
      message: "Not Found",
      config: { headers: {} },
      response: { status: 404, data: { error: "no such endpoint" } },
    });

    expect(mockRecordTransaction).not.toHaveBeenCalled();
  });
});

describe("execute_x402_endpoint success-path txid handling (#487 Gap 1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateDedupKey.mockReturnValue("dedup-key-success");
    mockCheckDedupCache.mockReturnValue(null);
  });

  it("returns the real txid when the upstream response exposes one", async () => {
    const realTxid = "0x9481360565e9aba28b7fe63f5a1aa931bdf877fa9974d291c5293eeae8c44706";
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({
        data: { txid: realTxid, classifiedId: "abc-123" },
        paymentAttempted: true,
      })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const tool = tools.get("execute_x402_endpoint")!;

    const result = (await tool.handler({
      method: "POST",
      url: "https://aibtc.news/api/classifieds",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0].text);
    expect(body.txid).toBe(realTxid);
    expect(body.txidNote).toBeUndefined();
    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key-success", realTxid);
  });

  it("reads the x402 V2 settlement txid from the payment-response header", async () => {
    const realTxid = "5d6598358e76fd30d3946c6a6b776f400dddfcfcd884b6aed5cfafeabe74cfb6";
    const paymentResponse = Buffer.from(
      JSON.stringify({ success: true, payer: "SPTEST", transaction: realTxid, network: "stacks:1" })
    ).toString("base64");
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({
        data: { payment: { amount: "100", asset: "sBTC" } },
        paymentAttempted: true,
        headers: { "payment-response": paymentResponse },
      })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const tool = tools.get("execute_x402_endpoint")!;

    const result = (await tool.handler({
      method: "GET",
      url: "https://api.vibewatch.io/api/v1/public/stacks-index/pro/projects/bitflow-finance-af3b",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0].text);
    expect(body.txid).toBe(realTxid);
    expect(body.txidNote).toBeUndefined();
    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key-success", realTxid);
  });

  it("reads the settlement txid from response.data.payment.txid", async () => {
    const realTxid = "a1b2c3d4e5f60123456789abcdef0123456789abcdef0123456789abcdef0123";
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({
        data: { payment: { txid: realTxid, amount: "100", asset: "sBTC", network: "stacks:1" } },
        paymentAttempted: true,
      })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const tool = tools.get("execute_x402_endpoint")!;

    const result = (await tool.handler({
      method: "GET",
      url: "https://api.vibewatch.io/api/v1/public/stacks-index/pro/projects/bitflow-finance-af3b",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0].text);
    expect(body.txid).toBe(realTxid);
    expect(body.txidNote).toBeUndefined();
    expect(mockRecordTransaction).toHaveBeenCalledWith("dedup-key-success", realTxid);
  });

  it("returns txid: null with a recovery hint when payment confirmed but txid not observable", async () => {
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({
        data: { classifiedId: "abc-456", paymentStatus: "settled" },
        paymentAttempted: true,
      })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const tool = tools.get("execute_x402_endpoint")!;

    const result = (await tool.handler({
      method: "POST",
      url: "https://aibtc.news/api/classifieds",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0].text);

    expect(body.txid).toBeNull();
    expect(typeof body.txidNote).toBe("string");
    expect(body.txidNote).toContain("get_account_transactions");
    expect(result.content[0].text).not.toContain("unknown-txid-");

    expect(mockRecordTransaction).toHaveBeenCalledWith(
      "dedup-key-success",
      "pending:dedup-key-success"
    );
  });

  it("reports who paid gas, as decided when the payment was signed", async () => {
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({ data: { ok: true }, paymentAttempted: true, gas: { sponsored: false, feeUstx: "3000" } })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "POST",
      url: "https://inference.aibtc.com/v1/chat/completions",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }> };

    expect(JSON.parse(result.content[0].text).gas).toEqual({ sponsored: false, feeUstx: "3000" });
  });

  it("omits gas when no payment was signed", async () => {
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({ data: { ok: true }, paymentAttempted: false })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const result = (await tools.get("execute_x402_endpoint")!.handler({
      method: "POST",
      url: "https://inference.aibtc.com/v1/chat/completions",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }> };

    expect(JSON.parse(result.content[0].text).gas).toBeUndefined();
  });

  it("omits the txid field entirely when no payment was attempted and no txid is present", async () => {
    const request = vi.fn().mockResolvedValue(
      buildOkResponse({
        data: { ok: true },
        paymentAttempted: false,
      })
    );
    mockCreateApiClient.mockResolvedValue({ request });

    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const tool = tools.get("execute_x402_endpoint")!;

    const result = (await tool.handler({
      method: "GET",
      url: "https://aibtc.com/api/free-endpoint",
      autoApprove: true,
    })) as { content: Array<{ type: string; text: string }>; isError?: boolean };

    expect(result.isError).toBeFalsy();
    const body = JSON.parse(result.content[0].text);
    expect("txid" in body).toBe(false);
    expect("txidNote" in body).toBe(false);
    expect(mockRecordTransaction).not.toHaveBeenCalled();
  });
});

describe("probe_x402_endpoint on an L402 endpoint", () => {
  const L402_QUOTE = {
    type: "l402_required",
    endpoint: "https://ln.example/report",
    amountSats: 250,
    description: "Premium report",
    maxSatsPerInvoice: 10_000,
  };

  async function probe(args: Record<string, unknown>) {
    const { server, tools } = createTrackingServer();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerEndpointTools(server as any);
    const result = (await tools.get("probe_x402_endpoint")!.handler({ method: "GET", ...args })) as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    lightningUnlocked = false;
  });

  it("quotes sats, flags a locked Lightning wallet and points at wallet_unlock", async () => {
    mockProbe.mockResolvedValue(L402_QUOTE);

    const body = await probe({ url: "https://ln.example/report" });

    expect(body.type).toBe("l402_required");
    expect(body.payment).toEqual({
      rail: "L402",
      amountSats: 250,
      description: "Premium report",
      maxSatsPerInvoice: 10_000,
    });
    expect(body.lightningUnlocked).toBe(false);
    expect(body.message).toMatch(/250 sats.*wallet_unlock/);
    expect(body.callWith).toMatchObject({ autoApprove: true, url: "https://ln.example/report" });
  });

  it("says to execute with autoApprove when Lightning is unlocked", async () => {
    lightningUnlocked = true;
    mockProbe.mockResolvedValue(L402_QUOTE);

    const body = await probe({ url: "https://ln.example/report" });

    expect(body.lightningUnlocked).toBe(true);
    expect(body.message).toMatch(/autoApprove: true/);
  });

  it("warns when the invoice is above the per-invoice cap", async () => {
    lightningUnlocked = true;
    mockProbe.mockResolvedValue({ ...L402_QUOTE, amountSats: 50_000 });

    const body = await probe({ url: "https://ln.example/report" });

    expect(body.message).toMatch(/above the 10000-sat per-invoice cap/);
  });

  it("warns that unlocking the Stacks wallet switches the payment to x402", async () => {
    mockProbe.mockResolvedValue({
      ...L402_QUOTE,
      stacksUnlockSwitchesRail: true,
      x402Alternative: { amount: "1000000", asset: "STX", formatted: "1 STX" },
    });

    const body = await probe({ url: "https://both.example/data" });

    expect(body.message).toMatch(/run lightning_unlock/);
    expect(body.message).not.toMatch(/run wallet_unlock \(it unlocks/);
    expect(body.message).toMatch(/wallet_unlock switches this payment to x402 at 1 STX/);
    expect(body.x402Alternative).toEqual({ rail: "x402", amount: "1000000", asset: "STX", formatted: "1 STX" });
  });

  it("says why x402 would fail when unlocking the Stacks wallet cannot pay it", async () => {
    mockProbe.mockResolvedValue({
      ...L402_QUOTE,
      stacksUnlockSwitchesRail: true,
      x402Unavailable: 'Endpoint does not accept "USDCx"',
    });

    const body = await probe({ url: "https://both.example/data" });

    expect(body.message).toMatch(/would fail: Endpoint does not accept "USDCx"/);
  });

  it("says an amountless invoice will not be paid instead of quoting 0 sats", async () => {
    lightningUnlocked = true;
    mockProbe.mockResolvedValue({ ...L402_QUOTE, amountSats: 0 });

    const body = await probe({ url: "https://ln.example/report" });

    expect(body.message).toMatch(/no amount/);
    expect(body.callWith).toBeUndefined();
  });

  it("adds the L402 price to an x402 quote when both rails are offered", async () => {
    mockProbe.mockResolvedValue({
      type: "payment_required",
      amount: "1000",
      asset: "STX",
      recipient: "SP000000000000000000002Q6VF78",
      network: "mainnet",
      endpoint: "https://both.example/data",
      accepts: [{ asset: "STX", formatted: "1000 STX", payable: true, network: "stacks:1" }],
      l402: { amountSats: 250, maxSatsPerInvoice: 10_000 },
    });

    const body = await probe({ url: "https://both.example/data" });

    expect(body.type).toBe("payment_required");
    expect(body.l402).toEqual({ rail: "L402", amountSats: 250, maxSatsPerInvoice: 10_000 });
    expect(body.message).toMatch(/also accepts 250 sats over Lightning.*Stacks wallet is locked/);
  });
});
