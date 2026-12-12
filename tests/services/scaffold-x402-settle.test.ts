import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { pathToFileURL } from "url";
import { scaffoldProject } from "../../src/services/scaffold.service.js";

// Runs the scaffolded Worker's x402 middleware against a stubbed relay and
// checks it speaks the relay's x402 V2 /settle contract (#837).

const RECIPIENT = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM";
const PAYER = "ST2CY5V39NHDPWSXMW9QDT3HC3GD6Q6XX4CFRK9AG";
const SIGNED_TX = "0x00000000010400aabbcc";
const PAYMENT_ID = { "payment-identifier": { info: { id: "pay_0123456789abcdef0123456789abcdef" } } };
const RESOURCE = { url: "/api/data", mimeType: "application/json" };
const PAYMENT_SIGNATURE = Buffer.from(
  JSON.stringify({ x402Version: 2, resource: RESOURCE, payload: { transaction: SIGNED_TX }, extensions: PAYMENT_ID })
).toString("base64");
const RELAY = "https://relay.test";

type Middleware = (c: unknown, next: () => Promise<void>) => Promise<unknown>;
let x402Middleware: (config: { amount: string; tokenType: string }) => Middleware;
let outputDir: string;
let projectPath: string;

function fakeContext(network: "mainnet" | "testnet") {
  const vars: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const requestHeaders: Record<string, string> = { "payment-signature": PAYMENT_SIGNATURE };
  return {
    vars,
    headers,
    env: { RECIPIENT_ADDRESS: RECIPIENT, NETWORK: network, RELAY_URL: RELAY },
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

beforeAll(async () => {
  outputDir = await mkdtemp(path.join(tmpdir(), "scaffold-837-"));
  const result = await scaffoldProject({
    outputDir,
    projectName: "worker",
    endpoints: [{ path: "/api/data", method: "GET", description: "data", amount: "0.001", tokenType: "STX" }],
    recipientAddress: RECIPIENT,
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

describe("scaffolded x402 middleware /settle call", () => {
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
    const requirements = { scheme: "exact", network: caip2, amount, asset, payTo: RECIPIENT, maxTimeoutSeconds: 300 };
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

  // Relay V2 error bodies carry "network":"stacks:..."; classification must key
  // on errorReason, not on substrings of the whole body.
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
