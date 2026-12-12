import { describe, it, expect } from "vitest";
import {
  buildCommitTransaction,
  buildRevealTransaction,
  type InscriptionData,
} from "../../src/transactions/inscription-builder.js";
import {
  buildChildCommitTransaction,
  buildChildRevealTransaction,
  capRevealFeeRate,
  computeMaxRevealFeeRate,
  estimateChildRevealVsize,
} from "../../src/transactions/child-inscription-builder.js";
import { deriveBitcoinKeyPair, deriveTaprootAddress } from "../../src/utils/bitcoin.js";
import { DUST_THRESHOLD } from "../../src/config/bitcoin-constants.js";
import type { UTXO } from "../../src/services/mempool-api.js";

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
    // The full parent value survives in the outputs (childOutput >= parentValue,
    // plus the dust parent-return): input - fee leaves the whole parent intact.
    const totalIn = commit.revealAmount + parentValue;
    expect(totalIn - built.fee).toBeGreaterThanOrEqual(parentValue + DUST_THRESHOLD);
    expect(built.outputAmount).toBeGreaterThanOrEqual(parentValue);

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
