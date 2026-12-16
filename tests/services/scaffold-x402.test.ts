import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { pathToFileURL } from "url";
import type { AxiosRequestConfig, AxiosResponse } from "axios";
import {
  deserializeTransaction,
  getAddressFromPrivateKey,
  PayloadType,
  cvToValue,
} from "@stacks/transactions";

// ============================================================================
// Mocks for the end-to-end payment + Worker settlement flow
// ============================================================================

vi.mock("../../src/services/spend-limiter.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/spend-limiter.js")>();
  return {
    ...actual,
    getSpendLimiter: () => ({ reserve: vi.fn(async () => ({ id: "r" })), release: vi.fn() }),
  };
});

vi.mock("../../src/utils/fee.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/utils/fee.js")>();
  return { ...actual, resolveDefaultFee: async () => 3_000n };
});

vi.mock("../../src/transactions/builder.js", () => ({
  getNextNonce: vi.fn(async () => 7n),
}));

vi.mock("../../src/services/nonce-tracker.js", () => ({
  recordNonceUsed: vi.fn(async () => undefined),
}));

vi.mock("../../src/services/hiro-api.js", () => ({
  getHiroApi: () => ({}),
}));

const PRIVATE_KEY = "01".repeat(32) + "01";
const ACCOUNT = {
  address: getAddressFromPrivateKey(PRIVATE_KEY, "mainnet"),
  privateKey: PRIVATE_KEY,
  network: "mainnet" as const,
};

vi.mock("../../src/services/wallet-manager.js", () => ({
  getWalletManager: () => ({ getActiveAccount: () => ACCOUNT, isUnlocked: () => true }),
}));

const { createApiClient } = await import("../../src/services/x402.service.js");
const { scaffoldProject } = await import("../../src/services/scaffold.service.js");

const TESTNET_RECIPIENT = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM";
const MAINNET_RECIPIENT = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const PAYER = "ST2CY5V39NHDPWSXMW9QDT3HC3GD6Q6XX4CFRK9AG";
const SIGNED_TX = "0x00000000010400aabbcc";
const PAYMENT_ID = { "payment-identifier": { info: { id: "pay_0123456789abcdef0123456789abcdef" } } };
const RESOURCE = { url: "/api/data", mimeType: "application/json" };
const PAYMENT_SIGNATURE = Buffer.from(
  JSON.stringify({ x402Version: 2, resource: RESOURCE, payload: { transaction: SIGNED_TX }, extensions: PAYMENT_ID })
).toString("base64");
const RELAY = "https://relay.test";
const AMOUNT = "1000";

type Middleware = (c: unknown, next: () => Promise<void>) => Promise<unknown>;

function fakeContext(network: "mainnet" | "testnet") {
  const vars: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const requestHeaders: Record<string, string> = { "payment-signature": PAYMENT_SIGNATURE };
  return {
    vars,
    headers,
    env: { RECIPIENT_ADDRESS: TESTNET_RECIPIENT, NETWORK: network, RELAY_URL: RELAY },
    req: { path: "/api/data", header: (name: string) => requestHeaders[name] },
    set: (key: string, value: unknown) => { vars[key] = value; },
    header: (name: string, value: string) => { headers[name] = value; },
    json: (body: unknown, status: number) => ({ body, status }),
  };
}

function stubRelay(status: number, body: unknown) {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("scaffolded x402 middleware /settle call", () => {
  let x402Middleware: (config: { amount: string; tokenType: string }) => Middleware;
  let outputDir: string;
  let projectPath: string;

  beforeAll(async () => {
    outputDir = await mkdtemp(path.join(tmpdir(), "scaffold-837-"));
    const result = await scaffoldProject({
      outputDir,
      projectName: "worker",
      endpoints: [{ path: "/api/data", method: "GET", description: "data", amount: "0.001", tokenType: "STX" }],
      recipientAddress: TESTNET_RECIPIENT,
      network: "testnet",
      relayUrl: RELAY,
    });
    projectPath = result.projectPath;
    const mod = await import(pathToFileURL(path.join(projectPath, "src", "x402-middleware.ts")).href);
    x402Middleware = mod.x402Middleware;
  });

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["testnet", "stacks:2147483648", "sBTC", "ST1F7QA2MDF17S807EPA36TSS8AMEFY4KA9TVGWXT.sbtc-token", "1000"],
    ["mainnet", "stacks:1", "STX", "STX", "5000"],
  ] as const)("posts the V2 body on %s", async (network, caip2, tokenType, asset, amount) => {
    const fetchMock = stubRelay(200, { success: true, payer: PAYER, transaction: "0xabc", network: caip2 });
    const next = vi.fn(async () => {});

    await x402Middleware({ amount, tokenType })(fakeContext(network), next);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${RELAY}/settle`);
    const requirements = { scheme: "exact", network: caip2, amount, asset, payTo: TESTNET_RECIPIENT, maxTimeoutSeconds: 300 };
    expect(JSON.parse(init.body as string)).toEqual({
      x402Version: 2,
      paymentPayload: {
        x402Version: 2,
        resource: RESOURCE,
        accepted: requirements,
        payload: { transaction: SIGNED_TX },
        extensions: PAYMENT_ID,
      },
      paymentRequirements: requirements,
    });
  });

  it("serves the route on success: true and reads the payer", async () => {
    stubRelay(200, { success: true, payer: PAYER, transaction: "0xabc", network: "stacks:2147483648" });
    const c = fakeContext("testnet");
    const next = vi.fn(async () => {});

    const res = await x402Middleware({ amount: "1000", tokenType: "STX" })(c, next);

    expect(res).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
    expect(c.vars.x402).toMatchObject({ payerAddress: PAYER, signedTx: SIGNED_TX });
    expect((c.vars.x402 as { settleResult: { transaction: string } }).settleResult.transaction).toBe("0xabc");
    expect(c.headers["X-PAYER-ADDRESS"]).toBe(PAYER);
  });

  it("refuses the route on success: false", async () => {
    stubRelay(200, { success: false, errorReason: "recipient_mismatch", transaction: "", network: "stacks:2147483648" });
    const next = vi.fn(async () => {});

    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(fakeContext("testnet"), next)) as {
      body: { details?: Record<string, string> };
      status: number;
    };

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.details).toEqual({ relayStatus: "200", errorReason: "recipient_mismatch" });
  });

  it("maps amount_insufficient to AMOUNT_TOO_LOW", async () => {
    stubRelay(200, { success: false, errorReason: "amount_insufficient", transaction: "", network: "stacks:2147483648" });
    const next = vi.fn(async () => {});

    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(fakeContext("testnet"), next)) as {
      body: { code: string };
      status: number;
    };

    expect(next).not.toHaveBeenCalled();
    expect(res.body.code).toBe("AMOUNT_TOO_LOW");
    expect(res.status).toBe(402);
  });

  it.each([
    [400, "invalid_payload", "PAYMENT_INVALID", 400, undefined],
    [200, "recipient_mismatch", "PAYMENT_INVALID", 400, undefined],
    [200, "sender_mismatch", "PAYMENT_INVALID", 400, undefined],
    [200, "signature_validation_failed", "PAYMENT_INVALID", 400, undefined],
    [200, "transaction_failed", "PAYMENT_INVALID", 400, undefined],
    [409, "payment_identifier_conflict", "PAYMENT_INVALID", 400, undefined],
    [400, "invalid_network", "RELAY_ERROR", 500, undefined],
    [400, "unrecognized_asset", "RELAY_ERROR", 500, undefined],
    [400, "invalid_payment_requirements", "RELAY_ERROR", 500, undefined],
    [200, "amount_insufficient", "AMOUNT_TOO_LOW", 402, undefined],
    [200, "client_insufficient_funds", "INSUFFICIENT_FUNDS", 402, undefined],
    [200, "client_bad_nonce", "PAYMENT_EXPIRED", 402, undefined],
    [200, "sender_nonce_conflict", "PAYMENT_EXPIRED", 402, undefined],
    [200, "broadcast_failed", "RELAY_UNAVAILABLE", 503, "30"],
    [500, "unexpected_settle_error", "RELAY_ERROR", 502, "5"],
  ] as const)("relay %i %s -> %s (%i)", async (relayStatus, errorReason, code, status, retryAfter) => {
    stubRelay(relayStatus, { success: false, errorReason, transaction: "", network: "stacks:2147483648" });
    const c = fakeContext("testnet");
    const next = vi.fn(async () => {});

    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(c, next)) as {
      body: { code: string; details?: Record<string, string> };
      status: number;
    };

    expect(next).not.toHaveBeenCalled();
    expect(res.body.code).toBe(code);
    expect(res.status).toBe(status);
    expect(res.body.details?.errorReason).toBe(errorReason);
    expect(c.headers["Retry-After"]).toBe(retryAfter);
  });

  it("classifies a non-JSON relay 503 as RELAY_UNAVAILABLE", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Service Unavailable", { status: 503 })));
    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(fakeContext("testnet"), vi.fn())) as {
      body: { code: string };
      status: number;
    };
    expect(res.body.code).toBe("RELAY_UNAVAILABLE");
    expect(res.status).toBe(503);
  });

  it("classifies a failed fetch as NETWORK_ERROR", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const c = fakeContext("testnet");
    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(c, vi.fn())) as {
      body: { code: string };
      status: number;
    };
    expect(res.body.code).toBe("NETWORK_ERROR");
    expect(res.status).toBe(502);
    expect(c.headers["Retry-After"]).toBe("5");
  });

  it("generated routes report the V2 settlement txid", async () => {
    const index = await readFile(path.join(projectPath, "src", "index.ts"), "utf-8");
    expect(index).toContain("txId: payment?.settleResult?.transaction");
    expect(index).not.toContain("settleResult?.txId");
  });
});

describe("scaffolded x402 Worker paid by the repo's own x402 client (#837)", () => {
  let x402Middleware: (config: { amount: string; tokenType: string }) => Middleware;
  let outputDir: string;

  const relaySettle = vi.fn(async (_url: string, init: RequestInit) => {
    const reply = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const fail = (errorReason: string, status = 200) =>
      reply(status, { success: false, errorReason, transaction: "", network: "stacks:1" });

    const body = JSON.parse(init.body as string);
    if (!body?.paymentPayload || !body?.paymentRequirements) return fail("invalid_payload", 400);
    const req = body.paymentRequirements;
    if (req.network !== "stacks:1") return fail("invalid_network", 400);
    if (req.asset !== "STX") return fail("unrecognized_asset", 400);
    const txHex = body.paymentPayload.payload?.transaction;
    if (!txHex) return fail("invalid_payload", 400);

    const tx = deserializeTransaction(String(txHex).replace(/^0x/, ""));
    if (tx.payload.payloadType !== PayloadType.TokenTransfer) return fail("invalid_transaction_state");
    const recipient = cvToValue(tx.payload.recipient);
    if (recipient !== req.payTo) return fail("recipient_mismatch");
    if (BigInt(tx.payload.amount) < BigInt(req.amount)) return fail("amount_insufficient");

    return reply(200, { success: true, payer: ACCOUNT.address, transaction: "0x" + tx.txid(), network: "stacks:1" });
  });

  async function runWorker(config: AxiosRequestConfig): Promise<AxiosResponse> {
    const reqHeaders = config.headers as unknown as { get?: (n: string) => unknown } & Record<string, unknown>;
    const readHeader = (name: string) => {
      const value =
        reqHeaders?.get?.(name) ??
        Object.entries(reqHeaders ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
      return value == null ? undefined : String(value);
    };
    const resHeaders: Record<string, string> = {};
    let served: unknown;

    const c = {
      env: { RECIPIENT_ADDRESS: MAINNET_RECIPIENT, NETWORK: "mainnet", RELAY_URL: RELAY },
      req: { path: "/api/data", header: readHeader },
      vars: {} as Record<string, unknown>,
      set(key: string, value: unknown) { this.vars[key] = value; },
      header(name: string, value: string) { resHeaders[name.toLowerCase()] = value; },
      json: (data: unknown, status = 200) => ({ data, status }),
    };

    const result = (await x402Middleware({ amount: AMOUNT, tokenType: "STX" })(c, async () => {
      served = { ok: true, payer: (c.vars.x402 as { payerAddress: string }).payerAddress };
    })) as { data: unknown; status: number } | undefined;

    const response = {
      data: result ? result.data : served,
      status: result ? result.status : 200,
      statusText: "",
      headers: resHeaders,
      config,
    } as AxiosResponse;
    if (response.status >= 400) {
      const err = new Error(`HTTP ${response.status}`) as Error & { response: unknown; config: unknown };
      err.response = response;
      err.config = config;
      throw err;
    }
    return response;
  }

  beforeAll(async () => {
    outputDir = await mkdtemp(path.join(tmpdir(), "scaffold-837-e2e-"));
    const result = await scaffoldProject({
      outputDir,
      projectName: "worker",
      endpoints: [{ path: "/api/data", method: "GET", description: "data", amount: "0.001", tokenType: "STX" }],
      recipientAddress: MAINNET_RECIPIENT,
      network: "mainnet",
      relayUrl: RELAY,
    });
    const mod = await import(pathToFileURL(path.join(result.projectPath, "src", "x402-middleware.ts")).href);
    x402Middleware = mod.x402Middleware;
  });

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    relaySettle.mockClear();
    vi.stubGlobal("fetch", relaySettle);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("answers 402 with a V2 challenge the client can pay, settles via V2 /settle, and serves the route", async () => {
    const client = await createApiClient("https://worker.test");
    client.defaults.adapter = runWorker;

    const res = await client.get("/api/data");

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true, payer: ACCOUNT.address });

    expect(relaySettle).toHaveBeenCalledTimes(1);
    const sent = JSON.parse((relaySettle.mock.calls[0][1] as RequestInit).body as string);
    expect(sent.paymentRequirements).toEqual({
      scheme: "exact",
      network: "stacks:1",
      amount: AMOUNT,
      asset: "STX",
      payTo: MAINNET_RECIPIENT,
      maxTimeoutSeconds: 300,
    });

    const settlement = JSON.parse(Buffer.from(String(res.headers["payment-response"]), "base64").toString());
    expect(settlement).toMatchObject({ success: true, payer: ACCOUNT.address, network: "stacks:1" });
    expect(settlement.transaction).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("forwards the client's payment-identifier extension and resource to /settle", async () => {
    const client = await createApiClient("https://worker.test");
    client.defaults.adapter = runWorker;
    await client.get("/api/data");

    const sent = JSON.parse((relaySettle.mock.calls[0][1] as RequestInit).body as string);
    expect(sent.paymentPayload.extensions["payment-identifier"].info.id).toMatch(/^pay_[0-9a-f]{32}$/);
    expect(sent.paymentPayload.resource).toEqual({ url: "/api/data", mimeType: "application/json" });
    expect(sent.paymentPayload.accepted).toEqual(sent.paymentRequirements);
  });

  it("does not take a raw signed transaction in X-PAYMENT", async () => {
    const client = await createApiClient("https://worker.test");
    client.defaults.adapter = runWorker;
    await client.get("/api/data");
    const sent = JSON.parse((relaySettle.mock.calls[0][1] as RequestInit).body as string);
    relaySettle.mockClear();

    await expect(
      runWorker({ headers: { "X-PAYMENT": sent.paymentPayload.payload.transaction } } as AxiosRequestConfig)
    ).rejects.toMatchObject({ response: { status: 402 } });
    expect(relaySettle).not.toHaveBeenCalled();
  });

  it("rejects a malformed payment-signature header without calling the relay", async () => {
    const bad = Buffer.from(JSON.stringify({ x402Version: 1, payload: {} })).toString("base64");
    await expect(
      runWorker({ headers: { "payment-signature": bad } } as AxiosRequestConfig)
    ).rejects.toMatchObject({ response: { status: 400 } });
    expect(relaySettle).not.toHaveBeenCalled();
  });
});
