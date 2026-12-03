import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axios from "axios";

// The probe and the interceptor decode the invoice; the decoder is mocked so
// invoice strings need not carry a valid checksum.
const mockBolt11Decode = vi.fn();
vi.mock("light-bolt11-decoder", () => ({
  decode: (invoice: string) => mockBolt11Decode(invoice),
}));

const mockGetProvider = vi.fn();
const mockPayInvoice = vi.fn();
vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({ getProvider: mockGetProvider }),
}));

let stacksUnlocked = false;
vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({
    getActiveAccount: () => null,
    isUnlocked: () => stacksUnlocked,
  }),
}));

const mockReserve = vi.fn(async () => ({ spends: [] }));
const mockRelease = vi.fn(async () => undefined);
vi.mock("../../src/services/spend-limiter.js", () => ({
  getSpendLimiter: () => ({ reserve: mockReserve, release: mockRelease }),
}));

const { probeEndpoint, createApiClient, getL402Payment, L402_MAX_SATS_PER_INVOICE } =
  await import("../../src/services/x402.service.js");
const { clearL402Cache } = await import("../../src/utils/l402-protocol.js");
const { X402_HEADERS } = await import("../../src/utils/x402-protocol.js");

const encodePaymentRequired = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64");

function decoded(amountSats: number, description?: string) {
  return {
    sections: [
      { name: "amount", letters: `${amountSats}sat`, value: String(BigInt(amountSats) * 1000n) },
      ...(description ? [{ name: "description", tag: "d", letters: "x", value: description }] : []),
    ],
  };
}

const L402_HEADER = 'L402 macaroon="mac123", invoice="lnbc1pfake"';

/** Make every axios instance created by the probe answer with `respond`. */
function stubAxios(respond: (config: Record<string, unknown>) => unknown) {
  axios.defaults.adapter = async (config) => {
    throw respond(config as unknown as Record<string, unknown>);
  };
}

function http402(config: unknown, headers: Record<string, string>, data: unknown) {
  return { response: { status: 402, headers, data, config }, config };
}

describe("probeEndpoint with L402 challenges", () => {
  const originalAdapter = axios.defaults.adapter;

  beforeEach(() => {
    vi.clearAllMocks();
    mockBolt11Decode.mockReturnValue(decoded(250, "Premium report"));
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
  });

  it("quotes an L402-only endpoint in sats", async () => {
    stubAxios((config) => http402(config, { "www-authenticate": L402_HEADER }, "Payment Required"));

    const result = await probeEndpoint({ method: "GET", url: "https://ln.example/report" });

    expect(result).toEqual({
      type: "l402_required",
      endpoint: "https://ln.example/report",
      amountSats: 250,
      description: "Premium report",
      maxSatsPerInvoice: L402_MAX_SATS_PER_INVOICE,
    });
  });

  it("quotes the rail the interceptor will pay when both are offered", async () => {
    const paymentRequired = encodePaymentRequired({
      x402Version: 2,
      resource: { url: "https://both.example/data" },
      accepts: [
        {
          scheme: "exact",
          network: "stacks:1",
          amount: "1000",
          asset: "STX",
          payTo: "SP000000000000000000002Q6VF78",
          maxTimeoutSeconds: 60,
        },
      ],
    });
    stubAxios((config) =>
      http402(
        config,
        { "www-authenticate": L402_HEADER, [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequired },
        {}
      )
    );

    // Stacks wallet unlocked: the interceptor pays x402, with L402 as the alternative.
    stacksUnlocked = true;
    try {
      const result = await probeEndpoint({ method: "GET", url: "https://both.example/data" });
      expect(result.type).toBe("payment_required");
      if (result.type !== "payment_required") throw new Error("unreachable");
      expect(result.amount).toBe("1000");
      expect(result.l402?.amountSats).toBe(250);
    } finally {
      stacksUnlocked = false;
    }

    // Stacks wallet locked: the interceptor pays the L402 invoice, so that is the quote.
    const locked = await probeEndpoint({ method: "GET", url: "https://both.example/data" });
    expect(locked).toMatchObject({
      type: "l402_required",
      amountSats: 250,
      stacksUnlockSwitchesRail: true,
      x402Alternative: { amount: "1000", asset: "STX" },
    });
  });

  it("handles an undecodable L402 invoice on a dual-rail endpoint by which rail would be paid", async () => {
    mockBolt11Decode.mockImplementation(() => {
      throw new Error("bad checksum");
    });
    const paymentRequired = encodePaymentRequired({
      x402Version: 2,
      resource: { url: "https://both.example/data" },
      accepts: [
        { scheme: "exact", network: "stacks:1", amount: "1000", asset: "STX", payTo: "SP000000000000000000002Q6VF78", maxTimeoutSeconds: 60 },
      ],
    });
    stubAxios((config) =>
      http402(config, { "www-authenticate": L402_HEADER, [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequired }, {})
    );

    // Stacks wallet unlocked: x402 is paid, so it is quoted, with the L402 problem noted.
    stacksUnlocked = true;
    try {
      const result = await probeEndpoint({ method: "GET", url: "https://both.example/data" });
      expect(result.type).toBe("payment_required");
      if (result.type !== "payment_required") throw new Error("unreachable");
      expect(result.l402).toBeUndefined();
      expect(result.l402Unavailable).toMatch(/bad checksum/);
    } finally {
      stacksUnlocked = false;
    }

    // Stacks wallet locked: the interceptor would go to L402 and fail, so the probe fails.
    await expect(
      probeEndpoint({ method: "GET", url: "https://both.example/data" })
    ).rejects.toThrow(/bad checksum.*Stacks wallet locked/);
  });

  it("quotes sats for x402 v1 terms plus an L402 challenge (paid over Lightning)", async () => {
    stubAxios((config) =>
      http402(
        config,
        { "www-authenticate": L402_HEADER },
        { amount: "1000", asset: "STX", recipient: "SP000000000000000000002Q6VF78", network: "mainnet" }
      )
    );

    const result = await probeEndpoint({ method: "GET", url: "https://v1.example/data" });

    expect(result.type).toBe("l402_required");
  });

  it("quotes L402 when no x402 option is payable on Stacks", async () => {
    const paymentRequired = encodePaymentRequired({
      x402Version: 2,
      resource: { url: "https://base.example/data" },
      accepts: [
        { scheme: "exact", network: "eip155:8453", amount: "1000", asset: "0xusdc", payTo: "0xabc", maxTimeoutSeconds: 60 },
      ],
    });
    stubAxios((config) =>
      http402(config, { "www-authenticate": L402_HEADER, [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequired }, {})
    );

    const result = await probeEndpoint({ method: "GET", url: "https://base.example/data" });

    expect(result.type).toBe("l402_required");
  });

  it("follows the interceptor when a Stacks option exists but the requested asset is missing", async () => {
    const paymentRequired = encodePaymentRequired({
      x402Version: 2,
      resource: { url: "https://both.example/data" },
      accepts: [
        { scheme: "exact", network: "stacks:1", amount: "1000", asset: "STX", payTo: "SP000000000000000000002Q6VF78", maxTimeoutSeconds: 60 },
      ],
    });
    stubAxios((config) =>
      http402(config, { "www-authenticate": L402_HEADER, [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequired }, {})
    );

    // Stacks wallet unlocked: the interceptor takes the x402 path, which fails on the asset.
    stacksUnlocked = true;
    try {
      await expect(
        probeEndpoint({ method: "GET", url: "https://both.example/data", asset: "USDCx" })
      ).rejects.toThrow(/USDCx/);
    } finally {
      stacksUnlocked = false;
    }

    // Stacks wallet locked: the interceptor pays the L402 invoice, so that is quoted.
    const result = await probeEndpoint({ method: "GET", url: "https://both.example/data", asset: "USDCx" });
    expect(result.type).toBe("l402_required");
  });

  it("does not quote v1 terms when the L402 invoice it would be paid with is unreadable", async () => {
    mockBolt11Decode.mockImplementation(() => {
      throw new Error("bad checksum");
    });
    stubAxios((config) =>
      http402(
        config,
        { "www-authenticate": L402_HEADER },
        { amount: "1000", asset: "STX", recipient: "SP000000000000000000002Q6VF78", network: "mainnet" }
      )
    );

    await expect(
      probeEndpoint({ method: "GET", url: "https://v1.example/data" })
    ).rejects.toThrow(/L402 invoice could not be decoded/);
  });

  it("still reports a 402 with neither x402 terms nor an L402 challenge as invalid", async () => {
    stubAxios((config) => http402(config, {}, "nope"));

    await expect(
      probeEndpoint({ method: "GET", url: "https://bad.example/x" })
    ).rejects.toThrow(/Invalid 402 response/);
  });

  it("surfaces an undecodable L402 invoice instead of quoting it", async () => {
    mockBolt11Decode.mockImplementation(() => {
      throw new Error("bad checksum");
    });
    stubAxios((config) => http402(config, { "www-authenticate": L402_HEADER }, ""));

    await expect(
      probeEndpoint({ method: "GET", url: "https://ln.example/report" })
    ).rejects.toThrow(/L402 invoice could not be decoded: bad checksum/);
  });
});

describe("L402 interceptor reports the payment on the request config", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearL402Cache();
    mockBolt11Decode.mockReturnValue(decoded(120));
    mockGetProvider.mockReturnValue({ payInvoice: mockPayInvoice });
    mockPayInvoice.mockResolvedValue({ preimage: "0".repeat(64), feesPaid: 2 });
  });

  afterEach(() => clearL402Cache());

  it("records amount and fees on a fresh payment, and a reused credential on the next call", async () => {
    const client = await createApiClient("https://ln.example");
    client.defaults.adapter = async (config) => {
      if (!config.headers?.["Authorization"]) {
        throw http402(config, { "www-authenticate": L402_HEADER }, "");
      }
      return { data: { ok: true }, status: 200, statusText: "OK", headers: {}, config };
    };

    const first = await client.get("/report");
    expect(getL402Payment(first.config)).toEqual({
      amountSats: 120,
      feesPaidSats: 2,
      reusedCachedCredential: false,
    });
    expect(mockReserve).toHaveBeenCalledWith([{ unit: "sats", amount: 120n }], "__lightning__");

    const second = await client.get("/report");
    expect(getL402Payment(second.config)).toEqual({
      amountSats: 0,
      feesPaidSats: 0,
      reusedCachedCredential: true,
    });
    expect(mockPayInvoice).toHaveBeenCalledTimes(1);
  });

  it("keeps the paid amount on the error when the server answers 402 again after payment", async () => {
    const client = await createApiClient("https://ln.example");
    client.defaults.adapter = async (config) => {
      throw http402(config, { "www-authenticate": L402_HEADER }, "");
    };

    const error = await client.get("/report").catch((e: unknown) => e) as { message: string; config?: unknown };

    expect(error.message).toMatch(/retry limit exceeded/);
    expect(getL402Payment(error.config as never)).toEqual({
      amountSats: 120,
      feesPaidSats: 2,
      reusedCachedCredential: false,
      credentialDropped: true,
    });
  });

  it("marks the outcome unknown when payInvoice throws, and releases the booking when the wallet was locked first", async () => {
    const client = await createApiClient("https://ln.example");
    client.defaults.adapter = async (config) => {
      throw http402(config, { "www-authenticate": L402_HEADER }, "");
    };

    mockPayInvoice.mockRejectedValueOnce(new Error("spark timeout"));
    const unknown = await client.get("/a").catch((e: unknown) => e) as { config?: unknown };
    expect(getL402Payment(unknown.config as never)).toMatchObject({ amountSats: 120, outcomeUnknown: true });
    expect(mockRelease).not.toHaveBeenCalled();

    const { LightningProviderClosedError } = await import("../../src/services/lightning/provider.js");
    mockPayInvoice.mockRejectedValueOnce(new LightningProviderClosedError());
    await expect(client.get("/b")).rejects.toThrow(/locked/);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("says no new payment was made when a cached credential is rejected", async () => {
    const client = await createApiClient("https://ln.example");
    let calls = 0;
    client.defaults.adapter = async (config) => {
      calls += 1;
      // Pay once (402 → paid → 200), then the cached credential gets 402.
      if (calls === 2) return { data: { ok: true }, status: 200, statusText: "OK", headers: {}, config };
      throw http402(config, { "www-authenticate": L402_HEADER }, "");
    };
    await client.get("/report");
    mockPayInvoice.mockClear();

    await expect(client.get("/report")).rejects.toThrow(/no new payment was made/);
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });

  it("rounds sub-sat invoice amounts up instead of calling them amountless", async () => {
    mockBolt11Decode.mockReturnValue({ sections: [{ name: "amount", letters: "x", value: "1500" }] });
    const { decodeL402Invoice } = await import("../../src/services/x402.service.js");
    expect(decodeL402Invoice("lnbc").amountSats).toBe(2);
    mockBolt11Decode.mockReturnValue({ sections: [{ name: "amount", letters: "x", value: "500" }] });
    expect(decodeL402Invoice("lnbc").amountSats).toBe(1);
  });

  it("never hands a 402 on an already-paid L402 retry to another rail", async () => {
    const client = await createApiClient("https://ln.example");
    let calls = 0;
    client.defaults.adapter = async (config) => {
      calls += 1;
      if (calls === 1) throw http402(config, { "www-authenticate": L402_HEADER }, "");
      // The retry's 402 has no L402 challenge at all.
      throw http402(config, {}, "");
    };

    const error = await client.get("/report").catch((e: unknown) => e) as { message: string; config?: unknown };

    expect(error.message).toMatch(/retry limit exceeded/);
    expect(getL402Payment(error.config as never)).toMatchObject({ amountSats: 120, credentialDropped: true });
    expect(mockPayInvoice).toHaveBeenCalledTimes(1);
  });

  it("releases the booking when the Lightning wallet is locked while the spend is reserved", async () => {
    const client = await createApiClient("https://ln.example");
    client.defaults.adapter = async (config) => {
      throw http402(config, { "www-authenticate": L402_HEADER }, "");
    };
    // Unlocked when the interceptor checks, locked once reserve() returns.
    mockGetProvider.mockReturnValueOnce({ payInvoice: mockPayInvoice }).mockReturnValueOnce(null);

    await expect(client.get("/race")).rejects.toThrow(/nothing was sent/);
    expect(mockPayInvoice).not.toHaveBeenCalled();
    expect(mockRelease).toHaveBeenCalledTimes(1);
  });

  it("pays once when two identical calls hit the same L402 endpoint at the same time", async () => {
    let finishPayment!: (value: unknown) => void;
    mockPayInvoice.mockImplementationOnce(
      () => new Promise((resolve) => { finishPayment = resolve; })
    );
    const adapter = async (config: Parameters<NonNullable<typeof axios.defaults.adapter>>[0] & Record<string, unknown>) => {
      if (!(config.headers as Record<string, unknown> | undefined)?.["Authorization"]) {
        throw http402(config, { "www-authenticate": L402_HEADER }, "");
      }
      return { data: { ok: true }, status: 200, statusText: "OK", headers: {}, config };
    };
    // Two separate clients, like two execute_x402_endpoint calls.
    const a = await createApiClient("https://ln.example");
    const b = await createApiClient("https://ln.example");
    a.defaults.adapter = adapter as never;
    b.defaults.adapter = adapter as never;

    const first = a.get("/concurrent");
    const second = b.get("/concurrent");
    await vi.waitFor(() => expect(mockPayInvoice).toHaveBeenCalledTimes(1));
    finishPayment({ preimage: "0".repeat(64), feesPaid: 1 });

    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(mockPayInvoice).toHaveBeenCalledTimes(1);
    expect(getL402Payment(r2.config)).toMatchObject({ reusedCachedCredential: true });
  });

  it("tells the agent to run wallet_unlock when the Lightning wallet is locked", async () => {
    mockGetProvider.mockReturnValue(null);
    const client = await createApiClient("https://ln.example");
    client.defaults.adapter = async (config) => {
      throw http402(config, { "www-authenticate": L402_HEADER }, "");
    };

    await expect(client.get("/report")).rejects.toThrow(/Run wallet_unlock/);
    expect(mockPayInvoice).not.toHaveBeenCalled();
  });
});
