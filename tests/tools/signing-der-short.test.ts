import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { p2wpkh, NETWORK as BTC_MAINNET } from "@scure/btc-signer";
import { bip322Sign } from "../../src/utils/bip322.js";
import { bip322VerifyP2WPKH } from "../../src/tools/signing-helpers.js";

describe("bip322VerifyP2WPKH", () => {
  it("verifies its own signatures, including ones with a short r or s", () => {
    const priv = randomBytes(32);
    const payment = p2wpkh(secp256k1.getPublicKey(priv, true), BTC_MAINNET);
    let short = 0;
    // About 1 in 128 DER signatures has a 31-byte r or s, which the old
    // hand-written parser placed wrongly; sign until a few turn up.
    for (let i = 0; i < 3000 && short < 3; i++) {
      const message = `msg ${i}`;
      const signature = bip322Sign(message, priv, payment.script);
      const witness = Buffer.from(signature, "base64");
      // witness: count, sig length, DER (30 len 02 rLen r 02 sLen s) + hashtype, ...
      const der = witness.subarray(2);
      const rLen = der[3];
      const sLen = der[5 + rLen];
      if (rLen < 32 || sLen < 32) short++;
      expect(bip322VerifyP2WPKH(message, signature, payment.address!, BTC_MAINNET)).toBe(true);
    }
    expect(short).toBeGreaterThan(0);
  });
});
