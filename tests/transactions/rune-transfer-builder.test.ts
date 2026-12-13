import { describe, it, expect } from "vitest";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Address, p2tr, p2wpkh, p2sh, p2pkh, NETWORK as BTC_MAINNET } from "@scure/btc-signer";
import { buildRuneTransfer, signRuneTransfer } from "../../src/transactions/rune-transfer-builder.js";
import { DUST_THRESHOLD } from "../../src/config/bitcoin-constants.js";
import type { UTXO } from "../../src/services/mempool-api.js";

const bytes = (fill: number) => new Uint8Array(32).fill(fill);
const taprootPrivateKey = bytes(3);
const segwitPrivateKey = bytes(7);

const taprootPubKey = secp256k1.getPublicKey(taprootPrivateKey, true).slice(1);
const segwitPubKey = secp256k1.getPublicKey(segwitPrivateKey, true);
const recipientCompressedPubKey = secp256k1.getPublicKey(bytes(9), true);
const recipientPubKey = recipientCompressedPubKey.slice(1);

const senderTaprootAddress = p2tr(taprootPubKey, undefined, BTC_MAINNET).address!;
const senderTaprootScript = p2tr(taprootPubKey, undefined, BTC_MAINNET).script;
const senderSegwitAddress = p2wpkh(segwitPubKey, BTC_MAINNET).address!;
const senderSegwitScript = p2wpkh(segwitPubKey, BTC_MAINNET).script;
const recipientAddress = p2tr(recipientPubKey, undefined, BTC_MAINNET).address!;

function utxo(value: number, vout: number): UTXO {
  return {
    txid: "11".repeat(32),
    vout,
    value,
    status: { confirmed: true, block_height: 800_000, block_hash: "", block_time: 0 },
  };
}

/** Decode an OP_RETURN OP_13 output into the LEB128 integer sequence of its runestone. */
function runestoneIntegers(script: Uint8Array): number[] {
  expect(script[0]).toBe(0x6a); // OP_RETURN
  expect(script[1]).toBe(0x5d); // OP_PUSHNUM_13
  const payloadLength = script[2];
  const payload = script.slice(3, 3 + payloadLength);

  const integers: number[] = [];
  let value = 0n;
  let shift = 0n;
  for (const byte of payload) {
    value |= BigInt(byte & 0x7f) << shift;
    if (byte & 0x80) {
      shift += 7n;
    } else {
      integers.push(Number(value));
      value = 0n;
      shift = 0n;
    }
  }
  return integers;
}

/** The pointer field is tag 22 followed by its value, written before the Body tag. */
function runestonePointer(tx: ReturnType<typeof transfer>["tx"]): number {
  const integers = runestoneIntegers(tx.getOutput(0).script!);
  expect(integers[0]).toBe(22); // tag 22: pointer
  return integers[1];
}

function outputScripts(tx: ReturnType<typeof transfer>["tx"]): number[][] {
  const scripts: number[][] = [];
  for (let i = 0; i < tx.outputsLength; i++) {
    scripts.push(Array.from(tx.getOutput(i).script!));
  }
  return scripts;
}

function transfer(
  runeSats: number,
  feeSats: number,
  { runeBalance = 20n } = {}
) {
  return buildRuneTransfer({
    runeId: "840000:1",
    amount: 10n,
    runeUtxos: [utxo(runeSats, 0)],
    runeBalance,
    feeUtxos: [utxo(feeSats, 1)],
    recipientAddress,
    feeRate: 2,
    senderPubKey: segwitPubKey,
    senderTaprootPubKey: taprootPubKey,
    senderAddress: senderSegwitAddress,
    senderTaprootAddress,
    network: "mainnet",
  });
}

describe("buildRuneTransfer", () => {
  it("builds a transaction that carries the runestone at output 0", () => {
    // A runestone lives in an OP_RETURN output, which @scure/btc-signer only
    // accepts on a Transaction built with allowUnknownOutputs.
    const result = transfer(DUST_THRESHOLD, 10_000);

    expect(result.tx.outputsLength).toBeGreaterThanOrEqual(2);
    expect(Array.from(result.tx.getOutput(0).script!.slice(0, 2))).toEqual([0x6a, 0x5d]);
  });

  it("encodes the pointer field, then one Body tag followed by the edict", () => {
    // Runes message: tag 22 (Pointer) and its value, then tag 0 (Body) once,
    // then the four edict integers (rune id block, rune id tx index, amount,
    // output). The Body tag ends the field list — anything after it is read as
    // edict integers — so a pointer written after it makes ord decipher a
    // cenotaph, which burns every rune in the transaction.
    const result = transfer(DUST_THRESHOLD, 10_000);
    const integers = runestoneIntegers(result.tx.getOutput(0).script!);

    expect(integers).toEqual([22, 2, 0, 840_000, 1, 10, 1]);
  });

  it("keeps a sender Taproot rune change output for a single 546-sat rune UTXO", () => {
    // One 546-sat rune UTXO leaves nothing after the recipient's dust, so the
    // rune change output has to be topped up from the fee inputs: leftover
    // runes need a sender-owned Taproot output to land on.
    const result = transfer(DUST_THRESHOLD, 10_000);

    expect(result.tx.outputsLength).toBe(4);
    expect(Array.from(result.tx.getOutput(2).script!)).toEqual(Array.from(senderTaprootScript));
    expect(Number(result.tx.getOutput(2).amount)).toBe(DUST_THRESHOLD);
  });

  it("points the change at the sender's Taproot script, not the SegWit change", () => {
    // With a single 546-sat rune UTXO and normal BTC change, output 2 is the
    // rune change and output 3 is the SegWit change. Leftover runes on the
    // P2WPKH change would be spendable as plain BTC, so the pointer must name
    // the Taproot output.
    const result = transfer(DUST_THRESHOLD, 10_000);
    const pointer = runestonePointer(result.tx);
    const scripts = outputScripts(result.tx);

    const segwitChangeIndex = scripts.findIndex(
      (script) => script.join(",") === Array.from(senderSegwitScript).join(",")
    );
    expect(segwitChangeIndex).toBeGreaterThan(-1);

    expect(pointer).toBeLessThan(result.tx.outputsLength);
    expect(pointer).not.toBe(segwitChangeIndex);
    expect(Array.from(result.tx.getOutput(pointer).script!)).toEqual(
      Array.from(senderTaprootScript)
    );
  });

  it("points the change at a sender Taproot output when the BTC change is dropped as dust", () => {
    // 1,200 sats of fee input: after the fee and the rune change top-up only 48
    // sats are left, so the BTC change output is not created. A pointer to that
    // missing index would make ord read the runestone as a cenotaph and burn
    // every rune in the transaction.
    const result = transfer(DUST_THRESHOLD, 1_200);
    const scripts = outputScripts(result.tx);
    const pointer = runestonePointer(result.tx);

    expect(result.btcChange).toBe(0);
    // The 48 sats of dropped change go to the miner, so the reported fee is
    // inputs minus outputs (606 + 48), not the 606-sat estimate.
    expect(result.fee).toBe(654);
    expect(result.tx.outputsLength).toBe(3);
    expect(scripts).not.toContainEqual(Array.from(senderSegwitScript));

    expect(pointer).toBeLessThan(result.tx.outputsLength);
    expect(Array.from(result.tx.getOutput(pointer).script!)).toEqual(
      Array.from(senderTaprootScript)
    );
  });

  it("points the change at the rune change output when the rune UTXOs fund it", () => {
    // Two 546-sat rune UTXOs leave 546 sats for the rune change, so no top-up is
    // needed and the pointer still names that Taproot output.
    const result = buildRuneTransfer({
      runeId: "840000:1",
      amount: 10n,
      runeUtxos: [utxo(DUST_THRESHOLD, 0), utxo(DUST_THRESHOLD, 2)],
      runeBalance: 20n,
      feeUtxos: [utxo(10_000, 1)],
      recipientAddress,
      feeRate: 2,
      senderPubKey: segwitPubKey,
      senderTaprootPubKey: taprootPubKey,
      senderAddress: senderSegwitAddress,
      senderTaprootAddress,
      network: "mainnet",
    });
    const pointer = runestonePointer(result.tx);

    expect(Number(result.tx.getOutput(pointer).amount)).toBe(DUST_THRESHOLD + DUST_THRESHOLD - DUST_THRESHOLD);
    expect(Array.from(result.tx.getOutput(pointer).script!)).toEqual(
      Array.from(senderTaprootScript)
    );
    // Sized for exactly two P2TR outputs (recipient, rune change) plus the
    // SegWit change, with the Runestone OP_RETURN measured instead of assumed:
    // 10.5 + 2*57.5 + 68 + 21 + 2*43 + 31 = 331.5 vB, and the fee is charged on
    // the rounded-up size the signed transaction has (332 vB), not on the
    // fraction: ceil(331.5) * 2 = 664, where charging the fraction paid 663 and
    // only 1.997 sat/vB.
    expect(result.vsize).toBe(332);
    expect(result.fee).toBe(664);
    expect(result.fee).toBeGreaterThanOrEqual(result.vsize * 2);
  });

  it("keeps the Taproot rune change output on a full-balance transfer", () => {
    // The per-rune UTXO listing may not show other runes or inscriptions on the
    // same UTXO, so the pointer always names a sender Taproot output.
    const result = transfer(DUST_THRESHOLD, 10_000, { runeBalance: 10n });
    const pointer = runestonePointer(result.tx);

    expect(result.tx.outputsLength).toBe(4);
    expect(Array.from(result.tx.getOutput(pointer).script!)).toEqual(
      Array.from(senderTaprootScript)
    );
  });

  it("charges the no-change fee when change is dropped and the with-change fee does not fit", () => {
    // Without a change output: 10.5 + 57.5 + 68 + 21 + 2*43 = 243 vB -> 486 sats,
    // plus the 546-sat rune change top-up = 1,032. With change it would need
    // 545 + 546 = 1,091, so 1,060 sats only fit without the change output.
    const result = transfer(DUST_THRESHOLD, 1_060);

    expect(result.tx.outputsLength).toBe(3);
    expect(result.btcChange).toBe(0);
    expect(result.vsize).toBe(243);
    expect(result.fee).toBe(1_060 - DUST_THRESHOLD);
  });

  it("refuses a transfer larger than the indexed rune balance", () => {
    expect(() => transfer(DUST_THRESHOLD, 10_000, { runeBalance: 5n })).toThrow(
      /Insufficient rune balance/
    );
  });

  it("sizes each recipient type from its own script and pays the requested rate", () => {
    // The recipient output used to be sized as P2TR (43 vB) whatever the address
    // was: a P2WPKH/P2WSH recipient then overpaid by 12 vB × feeRate and a P2PKH
    // recipient underpaid by 9 vB × feeRate. Build and sign for every address
    // type and require the signed vsize to match the estimate and the paid rate
    // to reach the requested rate.
    const feeRate = 5;
    const recipients: Array<[string, string]> = [
      ["P2WPKH", p2wpkh(recipientCompressedPubKey, BTC_MAINNET).address!],
      ["P2WSH", Address(BTC_MAINNET).encode({ type: "wsh", hash: new Uint8Array(32).fill(1) })],
      ["P2TR", recipientAddress],
      ["P2SH", p2sh(p2wpkh(recipientCompressedPubKey, BTC_MAINNET), BTC_MAINNET).address!],
      ["P2PKH", p2pkh(recipientCompressedPubKey, BTC_MAINNET).address!],
    ];

    for (const [kind, address] of recipients) {
      const result = buildRuneTransfer({
        runeId: "840000:1",
        amount: 10n,
        runeUtxos: [utxo(DUST_THRESHOLD, 0)],
        runeBalance: 20n,
        feeUtxos: [utxo(100_000, 1)],
        recipientAddress: address,
        feeRate,
        senderPubKey: segwitPubKey,
        senderTaprootPubKey: taprootPubKey,
        senderAddress: senderSegwitAddress,
        senderTaprootAddress,
        network: "mainnet",
      });
      const signed = signRuneTransfer(
        result.tx,
        taprootPrivateKey,
        segwitPrivateKey,
        result.taprootInputIndices,
        result.feeInputIndices
      );

      expect(Math.abs(result.vsize - signed.vsize), `${kind} estimate vs signed`).toBeLessThanOrEqual(1);
      expect(result.fee / signed.vsize, `${kind} paid rate`).toBeGreaterThanOrEqual(feeRate);
    }
  });

  it("still pays the requested rate with an even number of rune inputs", () => {
    // TX_OVERHEAD_VBYTES (10.5) + 57.5 per input is a .5 fraction on an even
    // input count. Charging feeRate on that fraction paid 0.5 vB x feeRate less
    // than the signed transaction needs (663 for 332 vB at rate 2); the fee is
    // now charged on the rounded-up size.
    for (const runeInputs of [1, 2, 3, 4]) {
      for (const feeRate of [2, 5, 10]) {
        const result = buildRuneTransfer({
          runeId: "840000:1",
          amount: 10n,
          runeUtxos: Array.from({ length: runeInputs }, (_, i) => utxo(DUST_THRESHOLD, i)),
          runeBalance: BigInt(runeInputs) * 20n,
          feeUtxos: [utxo(100_000, 40)],
          recipientAddress,
          feeRate,
          senderPubKey: segwitPubKey,
          senderTaprootPubKey: taprootPubKey,
          senderAddress: senderSegwitAddress,
          senderTaprootAddress,
          network: "mainnet",
        });
        const signed = signRuneTransfer(
          result.tx,
          taprootPrivateKey,
          segwitPrivateKey,
          result.taprootInputIndices,
          result.feeInputIndices
        );
        expect(result.vsize, `${runeInputs} inputs @ ${feeRate}: estimate`).toBe(signed.vsize);
        expect(result.fee / signed.vsize, `${runeInputs} inputs @ ${feeRate}: paid rate`)
          .toBeGreaterThanOrEqual(feeRate);
      }
    }
  });

  it("signs the mixed taproot and segwit inputs", () => {
    // A P2TR input needs its untweaked internal key (tapInternalKey), or
    // signIdx cannot derive the tweaked key and throws "No taproot scripts signed".
    const result = transfer(DUST_THRESHOLD, 10_000);

    const signed = signRuneTransfer(
      result.tx,
      taprootPrivateKey,
      segwitPrivateKey,
      result.taprootInputIndices,
      result.feeInputIndices
    );

    expect(signed.txHex).toMatch(/^[0-9a-f]+$/);
    expect(signed.txid).toHaveLength(64);
  });
});
