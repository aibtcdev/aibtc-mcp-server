import { describe, it, expect } from "vitest";
import {
  deriveRevealScript,
  buildCommitTransaction,
  buildRevealTransaction,
  type InscriptionData,
  estimateRevealVsize,
  revealWitnessVsize,
  SIZING_PUBKEY,
} from "../../src/transactions/inscription-builder.js";
import { deriveBitcoinKeyPair, deriveTaprootAddress, deriveTaprootKeyPair } from "../../src/utils/bitcoin.js";
import type { UTXO } from "../../src/services/mempool-api.js";
import {
  buildChildCommitTransaction,
  buildChildRevealTransaction,
  capRevealFeeRate,
  computeMaxRevealFeeRate,
  estimateChildRevealVsize,
  deriveChildRevealScript,
} from "../../src/transactions/child-inscription-builder.js";
import { DUST_THRESHOLD } from "../../src/config/bitcoin-constants.js";
import * as btc from "@scure/btc-signer";

describe("inscription-builder", () => {
  const TEST_MNEMONIC =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

  const testKeyPair = deriveBitcoinKeyPair(TEST_MNEMONIC, "mainnet");
  const testPubKey = testKeyPair.publicKeyBytes;
  const testTaprootAddress = deriveTaprootAddress(TEST_MNEMONIC, "mainnet").address;

  const MOCK_TXID = "0".repeat(64);

  const TEST_INSCRIPTION: InscriptionData = {
    contentType: "text/plain",
    body: new TextEncoder().encode("Hello, Ordinals!"),
  };

  function createMockUtxo(
    txid: string,
    vout: number,
    value: number,
    confirmed = true
  ): UTXO {
    return {
      txid,
      vout,
      value,
      status: {
        confirmed,
        block_height: confirmed ? 800000 : undefined,
      },
    };
  }

  function buildTestCommit(value = 500000) {
    return buildCommitTransaction({
      utxos: [createMockUtxo(MOCK_TXID, 0, value)],
      inscription: TEST_INSCRIPTION,
      feeRate: 10,
      senderPubKey: testPubKey,
      senderAddress: testKeyPair.address,
      network: "mainnet",
    });
  }

  function buildTestReveal(commitResult: ReturnType<typeof buildTestCommit>, txid = "a".repeat(64)) {
    return buildRevealTransaction({
      commitTxid: txid,
      commitVout: 0,
      commitAmount: commitResult.revealAmount,
      revealScript: commitResult.revealScript,
      recipientAddress: testTaprootAddress,
      feeRate: 10,
      network: "mainnet",
    });
  }

  describe("deriveRevealScript", () => {
    it("should return P2TR output with address, script, and tapLeafScript", () => {
      const result = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      expect(result.address).toMatch(/^bc1p/);
      expect(result.script).toBeInstanceOf(Uint8Array);
      expect(result.script!.byteLength).toBeGreaterThan(0);
      expect(result.tapLeafScript).toBeDefined();
      expect(result.tapLeafScript!.length).toBeGreaterThan(0);
    });

    it("should be deterministic for the same inputs", () => {
      const options = {
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet" as const,
      };

      const result1 = deriveRevealScript(options);
      const result2 = deriveRevealScript(options);

      expect(result1.address).toBe(result2.address);
    });

    it("should produce different address for different inscription content", () => {
      const result1 = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      const result2 = deriveRevealScript({
        inscription: {
          contentType: "text/plain",
          body: new TextEncoder().encode("Different content"),
        },
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      expect(result1.address).not.toBe(result2.address);
    });

    it("should produce different address for different content types", () => {
      const result1 = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      const result2 = deriveRevealScript({
        inscription: {
          contentType: "application/json",
          body: TEST_INSCRIPTION.body,
        },
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      expect(result1.address).not.toBe(result2.address);
    });

    it("should produce testnet address starting with tb1p for testnet network", () => {
      const testnetKeyPair = deriveBitcoinKeyPair(TEST_MNEMONIC, "testnet");

      const result = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testnetKeyPair.publicKeyBytes,
        network: "testnet",
      });

      expect(result.address).toMatch(/^tb1p/);
    });

    it("should produce different addresses for mainnet vs testnet", () => {
      const mainnetResult = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      const testnetKeyPair = deriveBitcoinKeyPair(TEST_MNEMONIC, "testnet");
      const testnetResult = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testnetKeyPair.publicKeyBytes,
        network: "testnet",
      });

      expect(mainnetResult.address).not.toBe(testnetResult.address);
    });
  });

  describe("buildRevealTransaction", () => {
    it("should produce a transaction that can be signed and finalized without throwing", () => {
      // Regression test for the tapLeafScript fix.
      // Before the fix, finalize() threw "No inputs signed" because tapLeafScript
      // was spread (...revealScript.tapLeafScript) instead of assigned directly.
      const commitResult = buildTestCommit();
      const revealResult = buildTestReveal(commitResult);

      expect(revealResult.tx).toBeInstanceOf(btc.Transaction);

      revealResult.tx.sign(testKeyPair.privateKey);
      expect(() => revealResult.tx.finalize()).not.toThrow();
    });

    it("should produce correct fee and output amount that sum to commit amount", () => {
      const commitResult = buildTestCommit();
      const revealResult = buildTestReveal(commitResult);

      expect(revealResult.fee).toBeGreaterThan(0);
      expect(revealResult.outputAmount).toBeGreaterThan(0);
      expect(revealResult.outputAmount + revealResult.fee).toBe(commitResult.revealAmount);
    });

    it("should throw for invalid commit txid (too short)", () => {
      const commitResult = buildTestCommit();

      expect(() =>
        buildRevealTransaction({
          commitTxid: "tooshort",
          commitVout: 0,
          commitAmount: commitResult.revealAmount,
          revealScript: commitResult.revealScript,
          recipientAddress: testTaprootAddress,
          feeRate: 10,
          network: "mainnet",
        })
      ).toThrow("Invalid commit transaction ID");
    });

    it("should throw for negative fee rate", () => {
      const commitResult = buildTestCommit();

      expect(() =>
        buildRevealTransaction({
          commitTxid: "d".repeat(64),
          commitVout: 0,
          commitAmount: commitResult.revealAmount,
          revealScript: commitResult.revealScript,
          recipientAddress: testTaprootAddress,
          feeRate: -5,
          network: "mainnet",
        })
      ).toThrow("Fee rate must be positive");
    });

    it("should throw when commit amount is too small to cover fee and dust", () => {
      const commitResult = buildTestCommit();

      expect(() =>
        buildRevealTransaction({
          commitTxid: "e".repeat(64),
          commitVout: 0,
          commitAmount: 600,
          revealScript: commitResult.revealScript,
          recipientAddress: testTaprootAddress,
          feeRate: 10,
          network: "mainnet",
        })
      ).toThrow("dust threshold");
    });
  });

  describe("buildCommitTransaction", () => {
    it("should return valid commit result with tapLeafScript, reveal address, and transaction", () => {
      const result = buildTestCommit();

      expect(result.tx).toBeInstanceOf(btc.Transaction);
      expect(result.fee).toBeGreaterThan(0);
      expect(result.revealAmount).toBeGreaterThan(0);
      expect(result.revealAddress).toMatch(/^bc1p/);
      expect(result.revealScript.tapLeafScript).toBeDefined();
      expect(Array.isArray(result.revealScript.tapLeafScript)).toBe(true);
      expect(result.revealScript.tapLeafScript!.length).toBeGreaterThan(0);
    });

    it("should throw for empty UTXOs", () => {
      expect(() =>
        buildCommitTransaction({
          utxos: [],
          inscription: TEST_INSCRIPTION,
          feeRate: 10,
          senderPubKey: testPubKey,
          senderAddress: testKeyPair.address,
          network: "mainnet",
        })
      ).toThrow("No UTXOs provided");
    });

    it("should throw for invalid pubkey length (not 33 bytes)", () => {
      expect(() =>
        buildCommitTransaction({
          utxos: [createMockUtxo(MOCK_TXID, 0, 500000)],
          inscription: TEST_INSCRIPTION,
          feeRate: 10,
          senderPubKey: new Uint8Array(16),
          senderAddress: testKeyPair.address,
          network: "mainnet",
        })
      ).toThrow("Sender public key must be 33 bytes");
    });

    it("should throw for no confirmed UTXOs", () => {
      expect(() =>
        buildCommitTransaction({
          utxos: [createMockUtxo(MOCK_TXID, 0, 500000, false)],
          inscription: TEST_INSCRIPTION,
          feeRate: 10,
          senderPubKey: testPubKey,
          senderAddress: testKeyPair.address,
          network: "mainnet",
        })
      ).toThrow("No confirmed UTXOs available");
    });
  });

  describe("commit-reveal round trip", () => {
    it("should complete the full commit-reveal flow with signing and finalization", () => {
      const commitResult = buildTestCommit();

      expect(commitResult.revealAddress).toMatch(/^bc1p/);
      expect(commitResult.revealAmount).toBeGreaterThan(0);
      expect(commitResult.fee).toBeGreaterThan(0);

      commitResult.tx.sign(testKeyPair.privateKey);
      expect(() => commitResult.tx.finalize()).not.toThrow();

      const revealResult = buildTestReveal(commitResult);

      expect(revealResult.outputAmount).toBeGreaterThan(0);
      expect(revealResult.fee).toBeGreaterThan(0);

      // tapLeafScript must be correctly set for signing to work
      revealResult.tx.sign(testKeyPair.privateKey);
      expect(() => revealResult.tx.finalize()).not.toThrow();
    });

    it("should derive the same reveal address in commit and standalone deriveRevealScript", () => {
      const commitResult = buildTestCommit();

      const standaloneScript = deriveRevealScript({
        inscription: TEST_INSCRIPTION,
        senderPubKey: testPubKey,
        network: "mainnet",
      });

      expect(commitResult.revealAddress).toBe(standaloneScript.address);
    });
  });
});

// Formerly reveal-fee-ceiling.test.ts
describe("reveal-fee-ceiling", () => {
  // #759: the ceiling a commit reports must be the ceiling its reveal enforces,
  // and both must match what the reveal builder actually accepts.
  describe("computeMaxRevealFeeRate", () => {
    const MNEMONIC =
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    const keyPair = deriveBitcoinKeyPair(MNEMONIC, "mainnet");
    const recipient = deriveTaprootAddress(MNEMONIC, "mainnet").address;
    const utxos: UTXO[] = [
      { txid: "0".repeat(64), vout: 0, value: 5_000_000, status: { confirmed: true, block_height: 800000 } },
    ];
    const inscription: InscriptionData = {
      contentType: "text/markdown;charset=utf-8",
      body: new TextEncoder().encode("# Story\n\n" + "news ".repeat(300)),
    };
    const parentInscriptionId = `${"b".repeat(64)}i0`;

    function plainCommit(feeRate: number) {
      return buildCommitTransaction({
        utxos,
        inscription,
        feeRate,
        senderPubKey: keyPair.publicKeyBytes,
        senderAddress: keyPair.address,
        network: "mainnet",
      });
    }

    function plainReveal(commit: ReturnType<typeof plainCommit>, feeRate: number) {
      return buildRevealTransaction({
        commitTxid: "a".repeat(64),
        commitVout: 0,
        commitAmount: commit.revealAmount,
        revealScript: commit.revealScript,
        recipientAddress: recipient,
        feeRate,
        network: "mainnet",
      });
    }

    function childCommit(feeRate: number) {
      return buildChildCommitTransaction({
        utxos,
        inscription,
        parentInscriptionId,
        feeRate,
        senderPubKey: keyPair.publicKeyBytes,
        senderAddress: keyPair.address,
        network: "mainnet",
      });
    }

    function childReveal(commit: ReturnType<typeof childCommit>, parentValue: number, feeRate: number) {
      return buildChildRevealTransaction({
        commitTxid: "a".repeat(64),
        commitVout: 0,
        commitAmount: commit.revealAmount,
        revealScript: commit.revealScript,
        parentUtxo: { txid: "b".repeat(64), vout: 0, value: parentValue },
        parentOwnerTaprootInternalPubKey: keyPair.publicKeyBytes.slice(1),
        recipientAddress: recipient,
        feeRate,
        network: "mainnet",
      });
    }

    it.each([1, 2, 3, 5, 10, 50])("is at least the commit rate (%i sat/vB)", (rate) => {
      const commit = plainCommit(rate);
      expect(computeMaxRevealFeeRate(commit.revealAmount, commit.revealScript)).toBeGreaterThanOrEqual(rate);
    });

    it("is exactly the highest rate the plain reveal builder accepts", () => {
      const commit = plainCommit(5);
      const ceiling = computeMaxRevealFeeRate(commit.revealAmount, commit.revealScript);
      expect(() => plainReveal(commit, ceiling)).not.toThrow();
      expect(() => plainReveal(commit, ceiling + 1)).toThrow(/below dust threshold/);
    });

    // #826 review: the child ceiling must not count the parent UTXO as fee
    // budget. The parent is a provenance input that comes back whole; only the
    // reveal's own commit value (revealAmount - one dust output) funds the fee.
    it("leaves the parent UTXO out of the child reveal ceiling", () => {
      const commit = childCommit(5);
      const childVsize = estimateChildRevealVsize(commit.revealScript);
      // Same formula as the plain path (revealAmount - dust), only the child vsize.
      const expected = Math.floor((commit.revealAmount - DUST_THRESHOLD) / childVsize);
      expect(expected).toBeGreaterThanOrEqual(5);

      // The ceiling does not move with the parent's value.
      for (const parentValue of [546, 10_000, 1_000_000]) {
        expect(
          computeMaxRevealFeeRate(commit.revealAmount, commit.revealScript, parentValue)
        ).toBe(expected);
      }
    });

    it("keeps both inscriptions under first-in-first-out sat assignment", () => {
      const commit = childCommit(5);
      // Includes a 546-sat parent at a rate where the reveal fee exceeds the
      // parent's value: the old commit-first layout sent the parent's sat to the fee.
      for (const [parentValue, rate] of [[546, 5], [330, 5], [10_000, 1]] as const) {
        const built = childReveal(commit, parentValue, rate);
        const tx = built.tx;
        const inputs = [0, 1].map((i) => Number(tx.getInput(i).witnessUtxo!.amount));
        const outputs = [0, 1].map((i) => Number(tx.getOutput(i).amount!));
        expect(inputs).toEqual([parentValue, commit.revealAmount]);
        const parentSat = 0; // first sat of input 0
        const childSat = inputs[0]; // a new inscription is made on the first sat of its input (1)
        const outputOf = (sat: number) => (sat < outputs[0] ? 0 : sat < outputs[0] + outputs[1] ? 1 : -1);
        expect(outputOf(parentSat)).toBe(0);
        expect(outputOf(childSat)).toBe(1);
        expect(outputs[0] + outputs[1] + built.fee).toBe(inputs[0] + inputs[1]);
      }
    });

    it("never spends the parent's postage at the child ceiling, so it comes back whole", () => {
      const commit = childCommit(5);
      const ceiling = computeMaxRevealFeeRate(commit.revealAmount, commit.revealScript, 10_000);

      // A parent far larger than the reveal's own spendable: the fee stays below
      // it, proving no part of the parent funds the fee (the old ceiling made the
      // fee revealAmount + parentValue - 1092, always more than parentValue).
      const parentValue = 1_000_000;
      const built = childReveal(commit, parentValue, ceiling);
      expect(built.fee).toBeLessThan(parentValue);
      // The reveal only ever spends its own budget: revealAmount - one dust output.
      expect(built.fee).toBeLessThanOrEqual(commit.revealAmount - DUST_THRESHOLD);
      // The parent comes back whole in output 0, and the fee is paid by the commit.
      expect(built.tx.getOutput(0).amount).toBe(BigInt(parentValue));
      expect(built.outputAmount).toBe(commit.revealAmount - built.fee);

      // The existing fee-cap behaviour still holds: the ceiling builds, a named
      // tier above it is clamped down, and an explicit number above it is refused.
      expect(() => childReveal(commit, 546, ceiling)).not.toThrow();
      expect(
        capRevealFeeRate({
          requested: "fast",
          resolvedFeeRate: ceiling + 5,
          maxRevealFeeRate: ceiling,
          revealAmount: commit.revealAmount,
        })
      ).toEqual({ feeRate: ceiling, clamped: true });
      expect(() =>
        capRevealFeeRate({
          requested: ceiling + 1,
          resolvedFeeRate: ceiling + 1,
          maxRevealFeeRate: ceiling,
          revealAmount: commit.revealAmount,
        })
      ).toThrow(/above the reveal ceiling/);
    });

    // The parent-return output is a fixed dust amount, so a parent below dust
    // (330-sat P2TR postage) leaves the child output at 330 + rounding slack,
    // under dust, unless the ceiling gives up the difference.
    it.each([10, 1000])(
      "builds a child reveal with a 330-sat parent at the clamped ceiling (%i-byte body)",
      (bodyLength) => {
        const commit = buildChildCommitTransaction({
          utxos,
          inscription: {
            contentType: "text/plain",
            body: new TextEncoder().encode("x".repeat(bodyLength)),
          },
          parentInscriptionId,
          feeRate: 5,
          senderPubKey: keyPair.publicKeyBytes,
          senderAddress: keyPair.address,
          network: "mainnet",
        });
        const parentValue = 330;
        const ceiling = computeMaxRevealFeeRate(commit.revealAmount, commit.revealScript, parentValue);
        const { feeRate } = capRevealFeeRate({
          requested: "fast",
          resolvedFeeRate: ceiling + 50,
          maxRevealFeeRate: ceiling,
          revealAmount: commit.revealAmount,
        });

        const built = childReveal(commit, parentValue, feeRate);
        expect(built.outputAmount).toBeGreaterThanOrEqual(DUST_THRESHOLD);
        expect(() => childReveal(commit, parentValue, ceiling + 1)).toThrow(/below dust threshold/);
      }
    );
  });
});

// Formerly reveal-vsize.test.ts
describe("reveal-vsize", () => {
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
});
