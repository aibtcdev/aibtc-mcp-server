/**
 * Runs in every test worker before the test file's imports.
 *
 * - HOME points at a scratch directory, so modules that resolve ~/.aibtc at
 *   import time (nonce tracker, spend limiter, wallet storage, x402 dedup)
 *   never read or write the developer's real wallet state.
 * - fetch to anything but localhost throws, so a test that forgot a mock fails
 *   the same way online and offline instead of calling a live API.
 * - Variables that unlock or select a real wallet are removed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

const home = mkdtempSync(path.join(os.tmpdir(), "aibtc-test-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
if (os.homedir() !== home) {
  throw new Error(`refusing to run tests: home is ${os.homedir()}, expected ${home}`);
}

for (const name of [
  "NETWORK",
  "CLIENT_MNEMONIC",
  "AIBTC_WALLET_PASSWORD",
  "AIBTC_WALLET_PASSWORD_FILE",
  "AIBTC_ALLOW_BLIND_SIGN",
  "HIRO_API_KEY",
  "XVERSE_API_KEY",
  "PILLAR_API_KEY",
  "ARC_CREDS_PASSWORD",
]) {
  delete process.env[name];
}

const realFetch = globalThis.fetch;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  if (LOCAL_HOSTS.has(new URL(url).hostname)) return realFetch(input, init);
  throw new Error(`Unmocked network call in a test: ${url}`);
}) as typeof fetch;

afterAll(() => {
  try {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Best-effort cleanup if a background write races worker exit
  }
});
