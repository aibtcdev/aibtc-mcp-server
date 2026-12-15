import { describe, it, expect, vi, beforeEach } from "vitest";

// ============================================================================
// Mocks for x402 payment metering, nonce tracking, and gas reporting
// ============================================================================

const { reserve, release } = vi.hoisted(() => ({
  reserve: vi.fn(),
  release: vi.fn(),
}));

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return {
    ...actual,
    getSpendLimiter: () => ({ reserve, release }),
  };
});

vi.mock("../../src/utils/fee.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/fee.js")>();
  return {
    ...actual,
    resolveDefaultFee: async (_network: string, txType: string) =>
      txType === "sbtc_transfer" ? 3_000n : 180n,
  };
});

const mockMakeContractCall = vi.fn();
const mockMakeSTXTokenTransfer = vi.fn();
let actualMakeContractCall: (...args: unknown[]) => Promise<unknown>;
let actualMakeSTXTokenTransfer: (...args: unknown[]) => Promise<unknown>;

const mockGetNextNonce = vi.fn();
const mockRecordNonceUsed = vi.fn();
const mockGetHiroApi = vi.fn();
const mockGetBalance = vi.fn();
const mockGetStxBalance = vi.fn();
const mockGetMempoolFees = vi.fn();
const mockGetActiveAccount = vi.fn();

vi.mock("@stacks/transactions", async (orig) => {
  const actual = await orig<typeof import("@stacks/transactions")>();
  actualMakeContractCall = actual.makeContractCall as (...args: unknown[]) => Promise<unknown>;
  actualMakeSTXTokenTransfer = actual.makeSTXTokenTransfer as (...args: unknown[]) => Promise<unknown>;
  return {
    ...actual,
    makeContractCall: (...args: unknown[]) => mockMakeContractCall(...args),
    makeSTXTokenTransfer: (...args: unknown[]) => mockMakeSTXTokenTransfer(...args),
  };
});

vi.mock("../../src/transactions/builder.js", () => ({
  getNextNonce: (...args: unknown[]) => mockGetNextNonce(...args),
}));

vi.mock("../../src/services/nonce-tracker.js", () => ({
  recordNonceUsed: (...args: unknown[]) => mockRecordNonceUsed(...args),
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: (...args: unknown[]) => mockGetHiroApi(...args),
}));

vi.mock("../../src/services/sbtc.service.js", () => ({
  getSbtcService: () => ({ getBalance: mockGetBalance }),
}));

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({ getActiveAccount: mockGetActiveAccount }),
}));

const { createApiClient, getPaymentGas } = await import("../../src/services/x402.service.js");

const ACCOUNT = {
  address: "SP000000000000000000002Q6VF78",
  privateKey: "0".repeat(64),
  network: "mainnet" as const,
};

const GAS_ACCOUNT = {
  address: "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE",
  privateKey: "edf9aee84d9b7abc145504dde6726c64f369d37ee34ded868fabd876c26570bc01",
  network: "mainnet" as const,
};

const PAY_TO = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const TRACKED_NONCE = 42n;
const TXID = "ab".repeat(32);
const SETTLED_TXID = "cd".repeat(32);
const SPONSOR = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";

function paymentRequired(asset: string, amount: string, extra: Record<string, unknown> = {}) {
  return {
    x402Version: 2,
    error: "payment required",
    resource: { url: "https://example.test/paid", description: "t", mimeType: "application/json" },
    accepts: [
      {
        scheme: "exact",
        network: "stacks:1",
        asset,
        amount,
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      },
    ],
  };
}

function respond402(asset: string, amount: string, extra?: Record<string, unknown>) {
  const required = {
    x402Version: 2,
    resource: { url: "https://x402.test.com/paid" },
    accepts: [
      {
        scheme: "exact",
        network: "stacks:1",
        amount,
        asset,
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        ...(extra ? { extra } : {}),
      },
    ],
  };
  return async (config: unknown) => {
    throw {
      response: {
        status: 402,
        data: {},
        headers: {
          "payment-required": Buffer.from(JSON.stringify(required)).toString("base64"),
        },
        config,
      },
      config,
    };
  };
}

function paidAdapter(extra?: Record<string, unknown>) {
  const required = {
    x402Version: 2,
    resource: { url: "https://x402.test.com/paid" },
    accepts: [
      {
        scheme: "exact",
        network: "stacks:1",
        amount: "100",
        asset: "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
        payTo: PAY_TO,
        maxTimeoutSeconds: 300,
        ...(extra ? { extra } : {}),
      },
    ],
  };
  return async (config: { headers?: Record<string, unknown> }) => {
    const headers = config.headers as { get?: (k: string) => unknown } & Record<string, unknown>;
    const paid = headers?.get?.("payment-signature") ?? headers?.["payment-signature"];
    if (paid) return { status: 200, statusText: "OK", data: { ok: true }, headers: {}, config };
    throw {
      response: {
        status: 402,
        data: {},
        headers: {
          "payment-required": Buffer.from(JSON.stringify(required)).toString("base64"),
        },
        config,
      },
      config,
    };
  };
}

describe("x402 payment nonce tracking (#806)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reserve.mockReset().mockResolvedValue({ id: "r" });
    release.mockReset().mockResolvedValue(undefined);
    mockGetActiveAccount.mockReturnValue(ACCOUNT);
    mockGetNextNonce.mockResolvedValue(TRACKED_NONCE);
    mockRecordNonceUsed.mockResolvedValue(undefined);
    mockGetHiroApi.mockReturnValue({
      getStxBalance: mockGetStxBalance,
      getMempoolFees: mockGetMempoolFees,
      getNonceInfo: vi.fn().mockResolvedValue({ possible_next_nonce: 42 }),
      getTransactionStatus: vi.fn(),
    });
    mockGetStxBalance.mockResolvedValue({ balance: "1000000000" });
    mockGetBalance.mockResolvedValue({ balance: "100000000", balanceSats: "100000000" });
    mockGetMempoolFees.mockResolvedValue({
      all: { no_priority: 0, low_priority: 1000, medium_priority: 5000, high_priority: 10000 },
      token_transfer: { no_priority: 0, low_priority: 500, medium_priority: 2500, high_priority: 5000 },
      contract_call: { no_priority: 0, low_priority: 2000, medium_priority: 8000, high_priority: 15000 },
    });
    mockMakeSTXTokenTransfer.mockResolvedValue({ serialize: () => "010203", txid: () => TXID });
    mockMakeContractCall.mockResolvedValue({ serialize: () => "040506", txid: () => TXID });
  });

  type Retry = "ok" | "rejected" | "rejected-settled" | "paid-402" | "timeout";

  async function paidClient(
    asset: string,
    amount: string,
    retry: Retry = "ok",
    opts: { extra?: Record<string, unknown>; settledTxid?: string } = {}
  ) {
    let calls = 0;
    const client = await createApiClient("https://example.test");
    const required = paymentRequired(asset, amount, opts.extra);
    client.defaults.adapter = async (config) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error("payment required") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 402,
          statusText: "Payment Required",
          headers: {
            "content-type": "application/json",
            "payment-required": Buffer.from(JSON.stringify(required)).toString("base64"),
          },
          data: required,
          config,
        };
        throw err;
      }
      if (retry === "timeout") {
        const err = new Error("timeout of 120000ms exceeded") as Error & {
          code: string;
          config: unknown;
        };
        err.code = "ECONNABORTED";
        err.config = config;
        throw err;
      }
      if (retry === "paid-402") {
        const err = new Error("payment required") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 402,
          statusText: "Payment Required",
          headers: {},
          data: { error: "payment required", transaction: SETTLED_TXID },
          config,
        };
        throw err;
      }
      if (retry === "rejected" || retry === "rejected-settled") {
        const err = new Error("payment rejected") as Error & { response: unknown; config: unknown };
        err.config = config;
        err.response = {
          status: 400,
          statusText: "Bad Request",
          headers:
            retry === "rejected-settled"
              ? {
                  "payment-response": Buffer.from(
                    JSON.stringify({ success: true, transaction: SETTLED_TXID })
                  ).toString("base64"),
                }
              : {},
          data: { error: "invalid_payment" },
          config,
        };
        throw err;
      }
      return {
        data: { ok: true },
        status: 200,
        statusText: "OK",
        headers: opts.settledTxid
          ? {
              "payment-response": Buffer.from(
                JSON.stringify({ success: true, transaction: opts.settledTxid })
              ).toString("base64"),
            }
          : {},
        config,
      };
    };
    return client;
  }

  async function payOnce(asset: string, amount: string) {
    const client = await paidClient(asset, amount);
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
  }

  it("passes a tracker-sourced nonce to makeSTXTokenTransfer", async () => {
    await payOnce("STX", "1000");

    expect(mockMakeSTXTokenTransfer).toHaveBeenCalledTimes(1);
    const args = mockMakeSTXTokenTransfer.mock.calls[0][0] as { nonce?: bigint };
    expect(args.nonce).toBe(TRACKED_NONCE);
  });

  it("passes a tracker-sourced nonce to makeContractCall for sBTC", async () => {
    await payOnce(
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
      "1000"
    );

    expect(mockMakeContractCall).toHaveBeenCalledTimes(1);
    const args = mockMakeContractCall.mock.calls[0][0] as { nonce?: bigint };
    expect(args.nonce).toBe(TRACKED_NONCE);
  });

  it("reserves the nonce from the tracker rather than re-reading the chain", async () => {
    await payOnce("STX", "1000");
    expect(mockGetNextNonce).toHaveBeenCalledWith(ACCOUNT.address, ACCOUNT.network);
  });

  it("records the nonce with the signed txid once the paid request succeeds", async () => {
    await payOnce("STX", "1000");
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, TXID);
  });

  it("records a sponsored payment with the settlement txid, not the pre-sponsor one", async () => {
    const client = await paidClient("STX", "1000", "ok", {
      extra: { feePayer: SPONSOR },
      settledTxid: SETTLED_TXID,
    });
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("records a sponsored payment with an empty txid when no settlement header is returned", async () => {
    const client = await paidClient("STX", "1000", "ok", { extra: { feePayer: SPONSOR } });
    await expect(client.get("/paid")).resolves.toMatchObject({ status: 200 });
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, "");
  });

  it("records the nonce when the paid request times out", async () => {
    const client = await paidClient("STX", "1000", "timeout");
    await expect(client.get("/paid")).rejects.toThrow(/timeout/);
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, TXID);
  });

  it("does not record the nonce when the endpoint explicitly rejects the payment", async () => {
    const client = await paidClient("STX", "1000", "rejected");
    await expect(client.get("/paid")).rejects.toThrow(/payment rejected/);
    expect(mockMakeSTXTokenTransfer).toHaveBeenCalledTimes(1);
    expect(mockRecordNonceUsed).not.toHaveBeenCalled();
  });

  it("records the nonce when a 4xx carries a payment-response settlement", async () => {
    const client = await paidClient("STX", "1000", "rejected-settled");
    await expect(client.get("/paid")).rejects.toThrow(/payment rejected/);
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("records the nonce when a post-payment 402 body names the transaction", async () => {
    const client = await paidClient("STX", "1000", "paid-402");
    await expect(client.get("/paid")).rejects.toThrow();
    expect(mockRecordNonceUsed).toHaveBeenCalledWith(ACCOUNT.address, 42, SETTLED_TXID);
  });

  it("still returns the paid response when recording the nonce fails", async () => {
    mockRecordNonceUsed.mockRejectedValue(new Error("disk full"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await payOnce("STX", "1000");
    expect(mockRecordNonceUsed).toHaveBeenCalledTimes(1);
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

describe("x402 auto-payment metering (#713)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetActiveAccount.mockReturnValue(ACCOUNT);
    // Refuse at the rail: tests only need what was booked, not a signed tx.
    reserve.mockReset().mockRejectedValue(new Error("stop at the rail"));
  });

  it("books the sBTC amount and the sender's STX fee together", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = respond402(
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
      "100"
    ) as never;

    await expect(client.get("/paid")).rejects.toThrow("stop at the rail");
    expect(reserve).toHaveBeenCalledWith(
      [
        { unit: "sats", amount: 100n },
        { unit: "ustx", amount: 3_000n },
      ],
      "SP000000000000000000002Q6VF78"
    );
  });

  // #760: a lookalike `.sbtc-token` on another deployer must be refused before booking or signing.
  it("refuses a lookalike .sbtc-token before booking or signing", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = respond402(
      "SP000000000000000000002Q6VF78.sbtc-token",
      "100"
    ) as never;

    await expect(client.get("/paid")).rejects.toThrow(/No payable asset/i);
    expect(reserve).not.toHaveBeenCalled();
  });

  it("books an STX payment's amount and fee in the ustx ledger", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = respond402("STX", "1000") as never;

    await expect(client.get("/paid")).rejects.toThrow("stop at the rail");
    expect(reserve).toHaveBeenCalledWith(
      [
        { unit: "ustx", amount: 1000n },
        { unit: "ustx", amount: 180n },
      ],
      "SP000000000000000000002Q6VF78"
    );
  });

  it("books no STX fee when the endpoint sponsors gas", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = respond402(
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
      "100",
      { sponsored: true }
    ) as never;

    await expect(client.get("/paid")).rejects.toThrow("stop at the rail");
    expect(reserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: 100n }],
      "SP000000000000000000002Q6VF78"
    );
  });

  it("books no STX fee when the endpoint names a fee payer without `sponsored`", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = respond402(
      "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token",
      "100",
      { feePayer: "SP3F6ZPHAR5D0YT0CTPJST7H3NBZ43A5FW226FMYP" }
    ) as never;

    await expect(client.get("/paid")).rejects.toThrow("stop at the rail");
    expect(reserve).toHaveBeenCalledWith(
      [{ unit: "sats", amount: 100n }],
      "SP000000000000000000002Q6VF78"
    );
  });
});

describe("getPaymentGas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reserve.mockReset().mockResolvedValue({ id: "r" });
    release.mockReset().mockResolvedValue(undefined);
    mockGetActiveAccount.mockReturnValue(GAS_ACCOUNT);
    mockGetNextNonce.mockResolvedValue(7n);
    mockRecordNonceUsed.mockResolvedValue(undefined);
    mockMakeContractCall.mockImplementation((...args: unknown[]) => actualMakeContractCall(...args));
    mockMakeSTXTokenTransfer.mockImplementation((...args: unknown[]) =>
      actualMakeSTXTokenTransfer(...args)
    );
  });

  it("reports a self-paid payment's fee on the paid response", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = paidAdapter() as never;
    const response = await client.get("/paid");
    expect(getPaymentGas(response.config)).toEqual({ sponsored: false, feeUstx: "3000" });
  });

  it("reports a sponsored payment with fee 0", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = paidAdapter({ sponsored: true }) as never;
    const response = await client.get("/paid");
    expect(getPaymentGas(response.config)).toEqual({ sponsored: true, feeUstx: "0" });
  });

  it("is undefined when no payment was signed", async () => {
    const client = await createApiClient("https://x402.test.com");
    client.defaults.adapter = (async (config: unknown) => ({
      status: 200, statusText: "OK", data: {}, headers: {}, config,
    })) as never;
    const response = await client.get("/free");
    expect(getPaymentGas(response.config)).toBeUndefined();
  });
});
