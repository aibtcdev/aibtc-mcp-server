import { describe, it, expect } from "vitest";
import {
  buildCommitTransaction,
  buildRevealTransaction,
  deriveRevealScript,
  estimateRevealVsize,
  revealWitnessVsize,
  SIZING_PUBKEY,
  type InscriptionData,
} from "../../src/transactions/inscription-builder.js";
import {
  buildChildCommitTransaction,
  buildChildRevealTransaction,
  deriveChildRevealScript,
  estimateChildRevealVsize,
} from "../../src/transactions/child-inscription-builder.js";
import { DUST_THRESHOLD } from "../../src/config/bitcoin-constants.js";
import { deriveBitcoinKeyPair, deriveTaprootKeyPair } from "../../src/utils/bitcoin.js";
import type { UTXO } from "../../src/services/mempool-api.js";

// #826: the reveal estimate must match the signed reveal's vsize, and the
// commit must lock exactly the fee the reveal then charges.
describe("reveal vsize estimate", () => {
  const MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  const btcKey = deriveBitcoinKeyPair(MNEMONIC, "mainnet");
  const taprootKey = deriveTaprootKeyPair(MNEMONIC, "mainnet");
  const utxos: UTXO[] = [
    { txid: "0".repeat(64), vout: 0, value: 50_000_000, status: { confirmed: true, block_height: 800000 } },
  ];
  const parentInscriptionId = `${"b".repeat(64)}i0`;
  const parentValue = 546;
  // The leaf script crosses 253 bytes (3-byte witness length prefix) between 100 and 200.
  const BODY_SIZES = [10, 100, 200, 250, 260, 1000, 10_000, 100_000];
  const FEE_RATES = [1, 10, 33];
  // The commit adds this padding on top of the reveal fee and the output dust.
  const PADDING = 1000;

  function inscriptionOf(size: number): InscriptionData {
    return { contentType: "text/plain", body: new Uint8Array(size).fill(65) };
  }

  function leafScriptLength(revealScript: ReturnType<typeof deriveRevealScript>): number {
    return revealScript.tapLeafScript![0][1].length - 1;
  }

  function plainRoundTrip(size: number, feeRate: number) {
    const commit = buildCommitTransaction({
      utxos,
      inscription: inscriptionOf(size),
      feeRate,
      senderPubKey: btcKey.publicKeyBytes,
      senderAddress: btcKey.address,
      network: "mainnet",
    });
    const reveal = buildRevealTransaction({
      commitTxid: "a".repeat(64),
      commitVout: 0,
      commitAmount: commit.revealAmount,
      revealScript: commit.revealScript,
      recipientAddress: taprootKey.address,
      feeRate,
      network: "mainnet",
    });
    reveal.tx.sign(btcKey.privateKey);
    reveal.tx.finalize();
    return { commit, reveal, vsize: reveal.tx.vsize };
  }

  function childRoundTrip(size: number, feeRate: number) {
    const commit = buildChildCommitTransaction({
      utxos,
      inscription: inscriptionOf(size),
      parentInscriptionId,
      feeRate,
      senderPubKey: btcKey.publicKeyBytes,
      senderAddress: btcKey.address,
      network: "mainnet",
    });
    const reveal = buildChildRevealTransaction({
      commitTxid: "a".repeat(64),
      commitVout: 0,
      commitAmount: commit.revealAmount,
      revealScript: commit.revealScript,
      parentUtxo: { txid: "b".repeat(64), vout: 0, value: parentValue },
      parentOwnerTaprootInternalPubKey: taprootKey.internalPubKeyBytes,
      recipientAddress: taprootKey.address,
      feeRate,
      network: "mainnet",
    });
    // As inscribe_child_reveal signs: script path with the BTC key, parent key path with the taproot key
    reveal.tx.sign(btcKey.privateKey);
    reveal.tx.sign(taprootKey.privateKey);
    reveal.tx.finalize();
    return { commit, reveal, vsize: reveal.tx.vsize };
  }

  it("covers leaf scripts on both sides of the 253-byte length prefix", () => {
    const lengths = BODY_SIZES.map((size) =>
      leafScriptLength(
        deriveRevealScript({ inscription: inscriptionOf(size), senderPubKey: btcKey.publicKeyBytes, network: "mainnet" })
      )
    );
    expect(lengths.some((l) => l < 253)).toBe(true);
    expect(lengths.some((l) => l >= 253 && l <= 0xffff)).toBe(true);
    expect(lengths.some((l) => l > 0xffff)).toBe(true);
  });

  describe.each(BODY_SIZES)("plain reveal, %i-byte body", (size) => {
    it.each(FEE_RATES)("estimate is within 1 vB of the signed vsize and pays >= %i sat/vB", (feeRate) => {
      const { commit, reveal, vsize } = plainRoundTrip(size, feeRate);
      const estimate = estimateRevealVsize(commit.revealScript);

      expect(Math.abs(estimate - vsize)).toBeLessThanOrEqual(1);
      expect(reveal.fee / vsize).toBeGreaterThanOrEqual(feeRate);
      // The commit locks the reveal fee plus the inscription output; the reveal
      // at the same rate charges exactly that fee.
      expect(commit.revealAmount).toBe(Math.ceil(estimate * feeRate) + DUST_THRESHOLD + PADDING);
      expect(reveal.fee + reveal.outputAmount).toBe(commit.revealAmount);
      expect(reveal.outputAmount).toBe(DUST_THRESHOLD + PADDING);
    });
  });

  describe.each(BODY_SIZES)("child reveal, %i-byte body", (size) => {
    it.each(FEE_RATES)("estimate is within 1 vB of the signed vsize and pays >= %i sat/vB", (feeRate) => {
      const { commit, reveal, vsize } = childRoundTrip(size, feeRate);
      const estimate = estimateChildRevealVsize(commit.revealScript);

      expect(Math.abs(estimate - vsize)).toBeLessThanOrEqual(1);
      expect(reveal.fee / vsize).toBeGreaterThanOrEqual(feeRate);
      // Commit amount + parent value = reveal fee + parent return (dust) + child output
      expect(commit.revealAmount).toBe(Math.ceil(estimate * feeRate) + DUST_THRESHOLD * 2 + PADDING);
      expect(commit.revealAmount + parentValue).toBe(reveal.fee + DUST_THRESHOLD + reveal.outputAmount);
      expect(reveal.outputAmount).toBe(parentValue + DUST_THRESHOLD + PADDING);
    });
  });

  it("signs reveals with a 64-byte (SIGHASH_DEFAULT) signature, as WITNESS_OVERHEAD_VBYTES assumes", () => {
    const plain = plainRoundTrip(100, 1).reveal.tx.getInput(0).finalScriptWitness!;
    const child = childRoundTrip(100, 1).reveal.tx;
    expect(plain[0].length).toBe(64);
    expect(child.getInput(0).finalScriptWitness![0].length).toBe(64);
    expect(child.getInput(1).finalScriptWitness![0].length).toBe(64);
  });

  it("revealWitnessVsize refuses a script without exactly one leaf", () => {
    const script = deriveRevealScript({
      inscription: inscriptionOf(100),
      senderPubKey: btcKey.publicKeyBytes,
      network: "mainnet",
    });
    expect(() => revealWitnessVsize(script)).not.toThrow();
    expect(() => revealWitnessVsize({ ...script, tapLeafScript: undefined })).toThrow(
      /exactly one tapscript leaf.*got none/
    );
    expect(() => revealWitnessVsize({ ...script, tapLeafScript: [] })).toThrow(
      /exactly one tapscript leaf.*got 0/
    );
    const leaf = script.tapLeafScript![0];
    expect(() => revealWitnessVsize({ ...script, tapLeafScript: [leaf, leaf] })).toThrow(
      /exactly one tapscript leaf.*got 2/
    );
  });

  it("sizes the same with SIZING_PUBKEY as with the wallet key (fee estimate tools)", () => {
    for (const size of BODY_SIZES) {
      const inscription = inscriptionOf(size);
      expect(
        estimateRevealVsize(deriveRevealScript({ inscription, senderPubKey: SIZING_PUBKEY, network: "mainnet" }))
      ).toBe(
        estimateRevealVsize(deriveRevealScript({ inscription, senderPubKey: btcKey.publicKeyBytes, network: "mainnet" }))
      );
      expect(
        estimateChildRevealVsize(
          deriveChildRevealScript({ inscription, parentInscriptionId, senderPubKey: SIZING_PUBKEY, network: "mainnet" })
        )
      ).toBe(
        estimateChildRevealVsize(
          deriveChildRevealScript({ inscription, parentInscriptionId, senderPubKey: btcKey.publicKeyBytes, network: "mainnet" })
        )
      );
    }
  });
});
