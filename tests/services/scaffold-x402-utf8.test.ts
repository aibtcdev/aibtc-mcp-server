import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";
import { pathToFileURL } from "url";
import { scaffoldProject } from "../../src/services/scaffold.service.js";

const RECIPIENT = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM";
const PAYER = "ST2CY5V39NHDPWSXMW9QDT3HC3GD6Q6XX4CFRK9AG";
const RELAY = "https://relay.test";
const SIGNED_TX = "0x00000000010400aabbcc";

// ASCII, Latin-1, BMP above U+00FF, a surrogate pair, and a combining sequence.
const PATHS = ["/kv/abc", "/kv/café", "/kv/—", "/kv/😀", "/kv/e\u0301"];

type Middleware = (c: unknown, next: () => Promise<void>) => Promise<unknown>;

const utf8ToBase64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const base64ToUtf8 = (s: string) => Buffer.from(s, "base64").toString("utf8");

function fakeContext(reqPath: string, paymentSignature?: string) {
  const headers: Record<string, string> = {};
  const requestHeaders: Record<string, string> = paymentSignature ? { "payment-signature": paymentSignature } : {};
  return {
    headers,
    env: { RECIPIENT_ADDRESS: RECIPIENT, NETWORK: "testnet", RELAY_URL: RELAY },
    req: { path: reqPath, header: (name: string) => requestHeaders[name] },
    set: () => {},
    header: (name: string, value: string) => { headers[name] = value; },
    json: (body: unknown, status: number) => ({ body, status }),
  };
}

describe("scaffolded x402 middleware with non-ASCII paths", () => {
  let x402Middleware: (config: { amount: string; tokenType: string }) => Middleware;
  let outputDir: string;

  beforeAll(async () => {
    outputDir = await mkdtemp(path.join(tmpdir(), "scaffold-utf8-"));
    const { projectPath } = await scaffoldProject({
      outputDir,
      projectName: "worker",
      endpoints: [{ path: "/kv/:key", method: "GET", description: "kv", amount: "0.001", tokenType: "STX" }],
      recipientAddress: RECIPIENT,
      network: "testnet",
      relayUrl: RELAY,
    });
    const mod = await import(pathToFileURL(path.join(projectPath, "src", "x402-middleware.ts")).href);
    x402Middleware = mod.x402Middleware;
  });

  afterAll(async () => {
    await rm(outputDir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(PATHS)("answers 402 for %s with a header that decodes as UTF-8 to the body", async (reqPath) => {
    const next = vi.fn(async () => {});
    const c = fakeContext(reqPath);

    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(c, next)) as {
      body: { resource: { url: string } };
      status: number;
    };

    expect(res.status).toBe(402);
    expect(next).not.toHaveBeenCalled();
    const header = JSON.parse(base64ToUtf8(c.headers["payment-required"]));
    expect(header.resource.url).toBe(reqPath);
    expect(header).toEqual(res.body);
  });

  it.each(PATHS)("passes the resource.url a client echoes back for %s to /settle unchanged", async (reqPath) => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, payer: PAYER, transaction: "0xabc", network: "stacks:2147483648" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const signature = utf8ToBase64(
      JSON.stringify({ x402Version: 2, resource: { url: reqPath, mimeType: "application/json" }, payload: { transaction: SIGNED_TX } })
    );
    const next = vi.fn(async () => {});
    const c = fakeContext(reqPath, signature);

    await x402Middleware({ amount: "1000", tokenType: "STX" })(c, next);

    expect(next).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).paymentPayload.resource.url).toBe(reqPath);
    // The payment-response header is base64 of the UTF-8 settle result, so it must also decode cleanly.
    expect(JSON.parse(base64ToUtf8(c.headers["payment-response"])).transaction).toBe("0xabc");
  });

  it("keeps the header byte-identical to the old btoa output for ASCII", async () => {
    const c = fakeContext("/kv/abc");
    const res = (await x402Middleware({ amount: "1000", tokenType: "STX" })(c, async () => {})) as { body: unknown };
    expect(c.headers["payment-required"]).toBe(btoa(JSON.stringify(res.body)));
  });
});
