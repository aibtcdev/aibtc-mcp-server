import { beforeEach, describe, expect, it, vi } from "vitest";

const mockProbe = vi.fn();
vi.mock("../../src/services/x402.service.js", () => ({
  createApiClient: vi.fn(),
  API_URL: "https://x402.aibtc.com",
  probeEndpoint: mockProbe,
  formatPaymentAmount: (amount: string, asset: string) => `${amount} ${asset}`,
  checkSufficientBalance: vi.fn(),
  generateDedupKey: vi.fn(),
  checkDedupCache: vi.fn(),
  recordTransaction: vi.fn(),
  getPaymentGas: () => undefined,
  getL402Payment: () => undefined,
  X402_DEDUP_TTL_MS: 60_000,
  NETWORK: "mainnet",
}));

let lightningUnlocked = false;
vi.mock("../../src/services/lightning-manager.js", () => ({
  getLightningManager: () => ({ isUnlocked: () => lightningUnlocked }),
}));

const { registerEndpointTools } = await import("../../src/tools/endpoint.tools.js");

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;

async function probe(args: Record<string, unknown>) {
  const registered = new Map<string, Handler>();
  registerEndpointTools({
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      registered.set(name, handler);
    },
  } as never);
  const result = await registered.get("probe_x402_endpoint")!({ method: "GET", ...args });
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

const L402_QUOTE = {
  type: "l402_required",
  endpoint: "https://ln.example/report",
  amountSats: 250,
  description: "Premium report",
  maxSatsPerInvoice: 10_000,
};

describe("probe_x402_endpoint on an L402 endpoint", () => {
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

  it("says Lightning is used when no x402 option is on Stacks", async () => {
    mockProbe.mockResolvedValue({
      type: "payment_required",
      amount: "1000",
      asset: "0xusdc",
      recipient: "0xabc",
      network: "base",
      endpoint: "https://both.example/data",
      accepts: [{ asset: "0xusdc", formatted: "1000 USDC", payable: false, network: "eip155:8453" }],
      l402: { amountSats: 250, maxSatsPerInvoice: 10_000 },
    });

    const body = await probe({ url: "https://both.example/data" });

    expect(body.message).toMatch(/none of the x402 options above is on Stacks/);
  });
});
