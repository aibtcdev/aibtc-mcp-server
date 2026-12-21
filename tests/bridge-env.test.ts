import { describe, expect, it } from "vitest";
import { bridgeServerEnv } from "../src/bridge/index.js";

const ENV = {
  PATH: "/usr/bin",
  AIBTC_WALLET_PASSWORD: "pw",
  AIBTC_WALLET_PASSWORD_FILE: "/tmp/pw",
  CLIENT_MNEMONIC: "abandon abandon",
  ARC_CREDS_PASSWORD: "creds",
  SPEND_LIMIT_ENABLED: "false",
  AIBTC_ALLOW_BLIND_SIGN: "true",
  NETWORK: "testnet",
};

describe("bridgeServerEnv", () => {
  it("keeps the wallet away from the remote model by default", () => {
    const env = bridgeServerEnv(ENV, { network: "mainnet", allowEnvUnlock: false });
    expect(env).toEqual({ PATH: "/usr/bin", NETWORK: "mainnet" });
  });

  it("passes the password and mnemonic through on --allow-env-unlock", () => {
    const env = bridgeServerEnv(ENV, { network: "mainnet", allowEnvUnlock: true });
    expect(env.AIBTC_WALLET_PASSWORD).toBe("pw");
    expect(env.AIBTC_WALLET_PASSWORD_FILE).toBe("/tmp/pw");
    expect(env.CLIENT_MNEMONIC).toBe("abandon abandon");
    expect(env.ARC_CREDS_PASSWORD).toBe("creds");
  });

  it("never passes the switches that turn the spending limit off or blind signing on", () => {
    const env = bridgeServerEnv(ENV, { network: "mainnet", allowEnvUnlock: true });
    expect(env.SPEND_LIMIT_ENABLED).toBeUndefined();
    expect(env.AIBTC_ALLOW_BLIND_SIGN).toBeUndefined();
  });

  it("forwards the session spend caps", () => {
    const env = bridgeServerEnv({}, { network: "mainnet", allowEnvUnlock: false, maxSpendUstx: "5", maxSpendSats: "7" });
    expect(env.SPEND_LIMIT_SESSION_USTX).toBe("5");
    expect(env.SPEND_LIMIT_SESSION_SATS).toBe("7");
  });
});

describe("bridge argument log", () => {
  it("redacts the credential value credentials_set stores, and secret-named fields", async () => {
    const { redactedArgs } = await import("../src/bridge/index.js");
    const line = redactedArgs("credentials_set", { service: "github", key: "token", value: "ghp_secret123" });
    expect(line).not.toContain("ghp_secret123");
    expect(line).toContain('"service":"github"');
    expect(redactedArgs("wallet_unlock", { password: "hunter2" })).not.toContain("hunter2");
    expect(redactedArgs("transfer_stx", { amount: "5" })).toContain('"amount":"5"');
  });
});
