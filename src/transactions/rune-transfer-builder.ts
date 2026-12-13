/**
 * Rune Transfer Builder
 *
 * Builds a transaction to transfer runes from one address to another.
 * Transaction structure:
 * - P2TR inputs: rune UTXOs (signed with taproot key)
 * - P2WPKH inputs: cardinal UTXOs for fees (signed with segwit key)
 * - OP_RETURN output: Runestone with edict + change pointer
 * - P2TR output: recipient receives runes (dust amount)
 * - P2TR output: rune change back to sender (always present, the runestone
 *   pointer targets it)
 * - P2WPKH output: BTC change back to sender
 */

import * as btc from "@scure/btc-signer";
import type { Network } from "../config/networks.js";
import {
  P2WPKH_INPUT_VBYTES,
  P2TR_INPUT_BASE_VBYTES,
  TX_OVERHEAD_VBYTES,
  DUST_THRESHOLD,
} from "../config/bitcoin-constants.js";
import type { UTXO } from "../services/mempool-api.js";
import { buildRunestoneScript, parseRuneId, type RuneEdict } from "./runestone-builder.js";
import { getBtcNetwork, outputVbytes } from "./bitcoin-builder.js";

export interface RuneTransferOptions {
  runeId: string;
  amount: bigint;
  runeUtxos: UTXO[];
  /** Indexed balance of `runeId` across `runeUtxos`, in the rune's smallest unit. */
  runeBalance: bigint;
  feeUtxos: UTXO[];
  recipientAddress: string;
  feeRate: number;
  senderPubKey: Uint8Array;
  senderTaprootPubKey: Uint8Array;
  senderAddress: string;
  senderTaprootAddress: string;
  network: Network;
}

export interface RuneTransferResult {
  tx: btc.Transaction;
  fee: number;
  btcChange: number;
  vsize: number;
  taprootInputIndices: number[];
  feeInputIndices: number[];
}

function sameScript(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return a.every((byte, i) => byte === b[i]);
}

export function buildRuneTransfer(options: RuneTransferOptions): RuneTransferResult {
  const {
    runeId,
    amount,
    runeUtxos,
    runeBalance,
    feeUtxos,
    recipientAddress,
    feeRate,
    senderPubKey,
    senderTaprootPubKey,
    senderAddress,
    senderTaprootAddress,
    network,
  } = options;

  if (runeUtxos.length === 0) throw new Error("No rune UTXOs provided");
  if (feeUtxos.length === 0) throw new Error("No fee UTXOs provided");
  if (feeRate <= 0) throw new Error("Fee rate must be positive");
  if (amount <= 0n) throw new Error("Amount must be positive");
  if (runeBalance < amount) {
    throw new Error(
      `Insufficient rune balance: the rune UTXOs hold ${runeBalance} of ${runeId}, transfer needs ${amount}`
    );
  }

  const btcNetwork = getBtcNetwork(network);
  // OP_RETURN outputs decode as an unknown script type in @scure/btc-signer, and
  // addOutput refuses unknown scripts unless this is set, so the runestone output
  // could never be added without it.
  const tx = new btc.Transaction({ allowUnknownOutputs: true });

  const { block, txIndex } = parseRuneId(runeId);

  // Rune UTXOs (P2TR inputs)
  const taprootPayment = btc.p2tr(senderTaprootPubKey, undefined, btcNetwork);
  const taprootInputIndices: number[] = [];

  for (let i = 0; i < runeUtxos.length; i++) {
    const utxo = runeUtxos[i];
    tx.addInput({
      txid: utxo.txid,
      index: utxo.vout,
      witnessUtxo: { script: taprootPayment.script, amount: BigInt(utxo.value) },
      // signIdx needs the untweaked internal key to derive the tweaked key-path
      // key; without it a P2TR input cannot be signed ("No taproot scripts signed").
      tapInternalKey: senderTaprootPubKey,
    });
    taprootInputIndices.push(i);
  }

  // Fee UTXOs (P2WPKH inputs)
  const senderP2wpkh = btc.p2wpkh(senderPubKey, btcNetwork);
  const sortedFeeUtxos = [...feeUtxos]
    .filter((u) => u.status.confirmed)
    .sort((a, b) => b.value - a.value);

  if (sortedFeeUtxos.length === 0) throw new Error("No confirmed fee UTXOs available");

  // Runes that no edict allocates go to the Runestone pointer output, and they
  // must land on an output the sender controls as Taproot: sats on a P2WPKH
  // output are spendable as plain BTC, so leftover runes there are effectively
  // lost. The rune change output is therefore always built (the per-rune UTXO
  // listing need not show other runes or inscriptions on the same UTXO, and the
  // rune-input sats past the recipient's dust stay on a Taproot output), topped
  // up from the fee inputs when the rune UTXOs are too small to keep it above
  // dust (the common single 546-sat rune UTXO leaves nothing after the
  // recipient's dust).
  const runeSats = runeUtxos.reduce((sum, u) => sum + u.value, 0);
  const runeChangeOutputSats = Math.max(runeSats - DUST_THRESHOLD, DUST_THRESHOLD);
  // Sats the fee inputs must add to cover the recipient dust and rune change:
  // the rune change top-up (0 when the rune inputs already cover both outputs).
  const runeOutputsShortfall = DUST_THRESHOLD + runeChangeOutputSats - runeSats;

  // The output layout is fixed, so the Runestone (and therefore its exact
  // OP_RETURN size) is known before fee selection:
  //   0: OP_RETURN Runestone
  //   1: Recipient (rune dust)
  //   2: Rune change (sender Taproot)
  //   3: BTC change (sender SegWit, only when it is at least dust)
  // Sizing the recipient as P2TR was only right for bc1p recipients: a bc1q or
  // P2WSH recipient is 12 vB smaller, so the fee was overpaid by 12 vB × rate
  // (and a P2PKH recipient is 9 vB larger, which underpaid). Each output is now
  // sized from its own scriptPubKey, and the OP_RETURN from the script itself
  // (the single-edict Runestone in the tests is a 12-byte script, 21 vB as an
  // output, not the old fixed 50).
  const recipientOutputIndex = 1;
  const runeChangeOutputIndex = 2;
  const edict: RuneEdict = { block, txIndex, amount, outputIndex: recipientOutputIndex };
  const runestoneScript = buildRunestoneScript({ edict, changeOutput: runeChangeOutputIndex });
  const opReturnVbytes = 8 + 1 + runestoneScript.length;
  const recipientOutputVbytes = outputVbytes(recipientAddress, network);
  const runeChangeOutputVbytes = outputVbytes(senderTaprootAddress, network);
  const btcChangeOutputVbytes = outputVbytes(senderAddress, network);

  // Charge on the size the signed transaction will actually have. `vsizeFor`
  // returns a fraction (weight / 4: TX_OVERHEAD_VBYTES 10.5 + 57.5 per input),
  // while a real transaction's vsize is a whole number rounded up, so charging
  // the fraction directly pays 0.5 vB x feeRate under the requested rate at an
  // even input count (1.997 sat/vB at rate 2 with two rune inputs).
  const feeForVsize = (vsize: number): number => Math.ceil(Math.ceil(vsize) * feeRate);

  const vsizeFor = (feeInputCount: number, withBtcChange: boolean) =>
    TX_OVERHEAD_VBYTES +
    runeUtxos.length * P2TR_INPUT_BASE_VBYTES +
    feeInputCount * P2WPKH_INPUT_VBYTES +
    opReturnVbytes +
    recipientOutputVbytes + // recipient, by its own address type
    runeChangeOutputVbytes + // rune change, always the sender's Taproot
    (withBtcChange ? btcChangeOutputVbytes : 0); // BTC change

  const selectedFeeUtxos: UTXO[] = [];
  let feeTotal = 0;
  const feeInputIndices: number[] = [];

  for (const utxo of sortedFeeUtxos) {
    selectedFeeUtxos.push(utxo);
    feeTotal += utxo.value;

    const estimatedVsize = vsizeFor(selectedFeeUtxos.length, true);

    // The fee inputs also carry any rune-output shortfall, so reserve it
    // alongside the fee and the BTC change dust.
    if (
      feeTotal >=
      feeForVsize(estimatedVsize) + runeOutputsShortfall + DUST_THRESHOLD
    ) {
      break;
    }
  }

  const feeInputStartIdx = runeUtxos.length;
  for (let i = 0; i < selectedFeeUtxos.length; i++) {
    const utxo = selectedFeeUtxos[i];
    tx.addInput({
      txid: utxo.txid,
      index: utxo.vout,
      witnessUtxo: { script: senderP2wpkh.script, amount: BigInt(utxo.value) },
    });
    feeInputIndices.push(feeInputStartIdx + i);
  }

  // The outputs are laid out before the Runestone is written, because its
  // pointer field has to name an output index that actually exists:
  //   0: OP_RETURN Runestone
  //   1: Recipient (rune dust)
  //   2: Rune change (sender Taproot)
  //   3: BTC change (sender SegWit, only when it is at least dust)
  // The pointer is taken from this layout instead of a hard-coded index: it must
  // target the sender's Taproot rune change output, never the SegWit BTC change
  // and never an index past the end (a missing pointer output, or runes on a
  // P2WPKH output, is how runes get burned or lost).
  type PlannedOutput =
    | { kind: "runestone" }
    | { kind: "recipient" | "rune-change" | "btc-change"; address: string; sats: number };

  const plannedOutputs: PlannedOutput[] = [
    { kind: "runestone" },
    { kind: "recipient", address: recipientAddress, sats: DUST_THRESHOLD },
    { kind: "rune-change", address: senderTaprootAddress, sats: runeChangeOutputSats },
  ];

  // Sats left over after the recipient and rune change outputs.
  const available = feeTotal - runeOutputsShortfall;
  const feeWithChange = feeForVsize(vsizeFor(selectedFeeUtxos.length, true));
  const feeNoChange = feeForVsize(vsizeFor(selectedFeeUtxos.length, false));
  const changeIfKept = available - feeWithChange;
  const keepBtcChange = changeIfKept >= DUST_THRESHOLD;

  if (!keepBtcChange && available < feeNoChange) {
    throw new Error(
      `Insufficient fee UTXOs: have ${feeTotal} sats, need ${
        feeNoChange + runeOutputsShortfall
      } sats for fee and rune outputs`
    );
  }

  const btcChange = keepBtcChange ? changeIfKept : 0;
  if (keepBtcChange) {
    plannedOutputs.push({ kind: "btc-change", address: senderAddress, sats: btcChange });
  }
  // Without a change output the whole remainder goes to the miner, so the fee
  // actually paid is inputs minus outputs: the no-change fee plus what is left.
  const fee = keepBtcChange ? feeWithChange : available;
  const finalVsize = vsizeFor(selectedFeeUtxos.length, keepBtcChange);

  // The plan must still place the recipient and the rune change at the indexes
  // the Runestone names above, or the pointer would point at the wrong output.
  if (
    plannedOutputs[recipientOutputIndex]?.kind !== "recipient" ||
    plannedOutputs[runeChangeOutputIndex]?.kind !== "rune-change"
  ) {
    throw new Error("Rune transfer output layout does not match the Runestone edict and pointer");
  }

  // Outputs are added in the planned order, so the transaction indexes match the
  // plan's indexes and the pointer written above names the rune change output.
  for (const output of plannedOutputs) {
    if (output.kind === "runestone") {
      tx.addOutput({ script: runestoneScript, amount: 0n });
    } else {
      tx.addOutputAddress(output.address, BigInt(output.sats), btcNetwork);
    }
  }

  const pointerOutput =
    runeChangeOutputIndex >= 0 && runeChangeOutputIndex < tx.outputsLength
      ? tx.getOutput(runeChangeOutputIndex)
      : undefined;
  if (!pointerOutput?.script || !sameScript(pointerOutput.script, taprootPayment.script)) {
    throw new Error(
      `Runestone pointer must target the sender's Taproot rune change output, but output ${runeChangeOutputIndex} is not it`
    );
  }

  return {
    tx,
    fee,
    btcChange,
    vsize: Math.ceil(finalVsize),
    taprootInputIndices,
    feeInputIndices,
  };
}

/**
 * Sign a rune transfer transaction with mixed key types (P2TR + P2WPKH).
 */
export function signRuneTransfer(
  tx: btc.Transaction,
  taprootPrivateKey: Uint8Array,
  btcPrivateKey: Uint8Array,
  taprootInputIndices: number[],
  feeInputIndices: number[]
): { txHex: string; txid: string; vsize: number } {
  for (const idx of taprootInputIndices) {
    tx.signIdx(taprootPrivateKey, idx);
  }
  for (const idx of feeInputIndices) {
    tx.signIdx(btcPrivateKey, idx);
  }
  tx.finalize();

  return { txHex: tx.hex, txid: tx.id, vsize: tx.vsize };
}
