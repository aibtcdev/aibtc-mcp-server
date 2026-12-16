/**
 * Parent-child inscription transaction building
 *
 * Implements the commit/reveal pattern for child inscriptions per the
 * Ordinals provenance spec (https://docs.ordinals.com/inscriptions/provenance.html).
 *
 * The owner of a parent inscription creates child inscriptions, establishing
 * on-chain provenance. Uses micro-ordinals parent tag (tag 3) support.
 */

import * as btc from "@scure/btc-signer";
import { p2tr_ord_reveal } from "micro-ordinals";
import type { Network } from "../config/networks.js";
import {
  P2WPKH_INPUT_VBYTES,
  P2WPKH_OUTPUT_VBYTES,
  P2TR_OUTPUT_VBYTES,
  P2TR_INPUT_BASE_VBYTES,
  P2TR_INPUT_NONWITNESS_VBYTES,
  TX_OVERHEAD_VBYTES,
  DUST_THRESHOLD,
  RBF_SEQUENCE,
} from "../config/bitcoin-constants.js";
import type { UTXO } from "../services/mempool-api.js";
import { getBtcNetwork, noConfirmedUtxosMessage } from "./bitcoin-builder.js";
import {
  estimateRevealVsize,
  revealWitnessVsize,
  type InscriptionData,
} from "./inscription-builder.js";

/**
 * Parent id for sizing a child reveal when the real parent is not known (fee
 * estimates). The parent tag holds the 32-byte txid plus the index as a
 * minimal little-endian u32, so the largest index gives the longest tag (36
 * bytes) and the estimate is an upper bound for any parent, including where
 * the longer tag pushes the leaf script past a CompactSize boundary.
 */
export const WORST_CASE_PARENT_INSCRIPTION_ID = `${"0".repeat(64)}i4294967295`;

/**
 * Parent inscription info from Xverse API lookup
 */
export interface ParentInscriptionInfo {
  txid: string;
  vout: number;
  value: number;
  address: string;
  output: string;
}

/**
 * Options for deriving a child reveal script
 */
export interface DeriveChildRevealScriptOptions {
  inscription: InscriptionData;
  parentInscriptionId: string;
  senderPubKey: Uint8Array;
  network: Network;
}

/**
 * Options for building a child commit transaction
 */
export interface BuildChildCommitTransactionOptions {
  utxos: UTXO[];
  inscription: InscriptionData;
  parentInscriptionId: string;
  feeRate: number;
  senderPubKey: Uint8Array;
  senderAddress: string;
  network: Network;
}

/**
 * Result from building a child commit transaction
 */
export interface BuildChildCommitTransactionResult {
  tx: btc.Transaction;
  fee: number;
  revealAddress: string;
  revealAmount: number;
  revealScript: ReturnType<typeof btc.p2tr>;
}

/**
 * Options for building a child reveal transaction
 */
export interface BuildChildRevealTransactionOptions {
  commitTxid: string;
  commitVout: number;
  commitAmount: number;
  revealScript: ReturnType<typeof btc.p2tr>;
  parentUtxo: { txid: string; vout: number; value: number };
  parentOwnerTaprootInternalPubKey: Uint8Array;
  recipientAddress: string;
  feeRate: number;
  network: Network;
}

/**
 * Result from building a child reveal transaction
 */
export interface BuildChildRevealTransactionResult {
  tx: btc.Transaction;
  fee: number;
  outputAmount: number;
}

/**
 * Derive the Taproot P2TR reveal script for a child inscription.
 *
 * Same as deriveRevealScript but includes the parent inscription ID tag,
 * establishing provenance per the Ordinals spec.
 */
export function deriveChildRevealScript(
  options: DeriveChildRevealScriptOptions
): ReturnType<typeof btc.p2tr> {
  const { inscription, parentInscriptionId, senderPubKey, network } = options;

  const btcNetwork = getBtcNetwork(network);
  // micro-ordinals handles parent tag encoding (tag 3) including txid byte
  // reversal and index serialization. At runtime, TagCoders.parent.encode()
  // accepts a string inscription ID, but the TS types resolve parent to
  // Coder<string, Uint8Array> due to UnwrapCoder not unwrapping asymmetric coders.
  const inscriptionData = {
    tags: {
      contentType: inscription.contentType,
      parent: parentInscriptionId as any,
    },
    body: inscription.body,
  };

  // Convert compressed pubkey (33 bytes) to x-only pubkey (32 bytes) for Taproot
  const xOnlyPubkey = senderPubKey.slice(1);

  const revealScriptData = p2tr_ord_reveal(xOnlyPubkey, [inscriptionData]);

  // Create P2TR output for script-path spending
  const p2trReveal = btc.p2tr(xOnlyPubkey, revealScriptData, btcNetwork, true);

  if (!p2trReveal.address) {
    throw new Error("Failed to generate child reveal address");
  }

  return p2trReveal;
}

/**
 * Build a commit transaction for a child inscription.
 *
 * Same logic as buildCommitTransaction but accounts for the extra input
 * (parent UTXO) and extra output (parent return) in the reveal tx fee estimate.
 */
export function buildChildCommitTransaction(
  options: BuildChildCommitTransactionOptions
): BuildChildCommitTransactionResult {
  const {
    utxos,
    inscription,
    parentInscriptionId,
    feeRate,
    senderPubKey,
    senderAddress,
    network,
  } = options;

  if (utxos.length === 0) {
    throw new Error("No UTXOs provided");
  }
  if (feeRate <= 0) {
    throw new Error("Fee rate must be positive");
  }
  if (!inscription.contentType) {
    throw new Error("Content type is required");
  }
  if (!inscription.body || inscription.body.length === 0) {
    throw new Error("Content body is required");
  }
  if (senderPubKey.length !== 33) {
    throw new Error("Sender public key must be 33 bytes (compressed)");
  }

  // Sort UTXOs by value descending for better coin selection
  const sortedUtxos = [...utxos]
    .filter((utxo) => utxo.status.confirmed)
    .sort((a, b) => b.value - a.value);

  if (sortedUtxos.length === 0) {
    throw new Error(noConfirmedUtxosMessage(utxos));
  }

  // Derive the child reveal script
  const p2trReveal = deriveChildRevealScript({
    inscription,
    parentInscriptionId,
    senderPubKey,
    network,
  });
  const btcNetwork = getBtcNetwork(network);

  // Size the reveal (2 inputs, 2 outputs) with the same estimate
  // buildChildRevealTransaction charges, so the commit locks exactly that fee
  // plus the outputs below.
  const revealFee = Math.ceil(estimateChildRevealVsize(p2trReveal) * feeRate);

  // Amount to send to reveal address must cover reveal fee + dust for both outputs
  const revealAmount = revealFee + DUST_THRESHOLD * 2 + 1000;

  // Calculate total available
  const totalAvailable = sortedUtxos.reduce((sum, utxo) => sum + utxo.value, 0);

  // Estimate commit transaction size with change output
  const estimatedVsize =
    TX_OVERHEAD_VBYTES +
    sortedUtxos.length * P2WPKH_INPUT_VBYTES +
    P2TR_OUTPUT_VBYTES + // Reveal output
    P2WPKH_OUTPUT_VBYTES; // Change output

  const estimatedFee = Math.ceil(estimatedVsize * feeRate);

  const requiredTotal = revealAmount + estimatedFee;
  if (totalAvailable < requiredTotal) {
    throw new Error(
      `Insufficient funds: have ${totalAvailable} sats, need ${requiredTotal} sats (${revealAmount} reveal + ${estimatedFee} commit fee)`
    );
  }

  // Select UTXOs
  let selectedTotal = 0;
  const selectedUtxos: UTXO[] = [];

  for (const utxo of sortedUtxos) {
    selectedUtxos.push(utxo);
    selectedTotal += utxo.value;

    if (selectedTotal >= requiredTotal) {
      break;
    }
  }

  // Final calculation
  const finalVsize =
    TX_OVERHEAD_VBYTES +
    selectedUtxos.length * P2WPKH_INPUT_VBYTES +
    P2TR_OUTPUT_VBYTES +
    P2WPKH_OUTPUT_VBYTES;

  const finalFee = Math.ceil(finalVsize * feeRate);
  const changeAmount = selectedTotal - revealAmount - finalFee;

  if (selectedTotal < revealAmount + finalFee) {
    throw new Error(
      `Insufficient funds after UTXO selection: have ${selectedTotal} sats, need ${revealAmount + finalFee} sats`
    );
  }

  if (changeAmount < DUST_THRESHOLD) {
    throw new Error(
      `Change amount ${changeAmount} is below dust threshold (${DUST_THRESHOLD} sats). Need more UTXOs or lower fee rate.`
    );
  }

  // Build the commit transaction
  const tx = new btc.Transaction();
  const senderP2wpkh = btc.p2wpkh(senderPubKey, btcNetwork);

  for (const utxo of selectedUtxos) {
    tx.addInput({
      txid: utxo.txid,
      index: utxo.vout,
      sequence: RBF_SEQUENCE,
      witnessUtxo: {
        script: senderP2wpkh.script,
        amount: BigInt(utxo.value),
      },
    });
  }

  // Reveal output (Taproot address from child reveal script)
  tx.addOutputAddress(p2trReveal.address, BigInt(revealAmount), btcNetwork);

  // Change output
  tx.addOutputAddress(senderAddress, BigInt(changeAmount), btcNetwork);

  return {
    tx,
    fee: finalFee,
    revealAddress: p2trReveal.address,
    revealAmount,
    revealScript: p2trReveal,
  };
}

/**
 * Estimated vsize of the reveal transaction buildChildRevealTransaction builds:
 * the commit input (script path, inscription witness) + the parent input (key
 * path) + 2 P2TR outputs (parent return, child). Independent of the fee rate.
 */
export function estimateChildRevealVsize(revealScript: ReturnType<typeof btc.p2tr>): number {
  return Math.ceil(
    TX_OVERHEAD_VBYTES +
      P2TR_INPUT_NONWITNESS_VBYTES + // commit input; its witness is revealWitnessVsize
      revealWitnessVsize(revealScript) +
      P2TR_INPUT_BASE_VBYTES + // parent input, key path, witness included
      P2TR_OUTPUT_VBYTES * 2
  );
}

/**
 * Build a child reveal transaction.
 *
 * 2 inputs, 2 outputs, laid out so first-in-first-out sat assignment keeps
 * both inscriptions (the same order ord uses):
 *   Input[0]: Parent UTXO (P2TR key-path spend)
 *   Input[1]: Commit output (P2TR script-path spend with inscription witness)
 *   Output[0]: Parent return → owner's P2TR address, the parent UTXO's full
 *              value, so the parent's sat stays in it wherever it sits
 *   Output[1]: Child inscription → recipient P2TR address. The child is made
 *              on the first sat of Input[1], which is the first sat here.
 * The fee comes out of the commit input. With the commit first, the parent's
 * sat landed in the child output, or in the fee (lost to the miner) whenever
 * the fee was at least the parent UTXO's value.
 */
export function buildChildRevealTransaction(
  options: BuildChildRevealTransactionOptions
): BuildChildRevealTransactionResult {
  const {
    commitTxid,
    commitVout,
    commitAmount,
    revealScript,
    parentUtxo,
    parentOwnerTaprootInternalPubKey,
    recipientAddress,
    feeRate,
    network,
  } = options;

  if (!commitTxid || commitTxid.length !== 64) {
    throw new Error("Invalid commit transaction ID");
  }
  if (commitVout < 0) {
    throw new Error("Invalid commit output index");
  }
  if (commitAmount <= 0) {
    throw new Error("Commit amount must be positive");
  }
  if (feeRate <= 0) {
    throw new Error("Fee rate must be positive");
  }

  const revealFee = Math.ceil(estimateChildRevealVsize(revealScript) * feeRate);

  const parentReturnAmount = parentUtxo.value;
  const childOutputAmount = commitAmount - revealFee;

  if (childOutputAmount < DUST_THRESHOLD) {
    throw new Error(
      `Child output amount ${childOutputAmount} is below dust threshold (${DUST_THRESHOLD} sats)`
    );
  }

  // Build the reveal transaction
  const btcNetwork = getBtcNetwork(network);
  const tx = new btc.Transaction({
    allowUnknownOutputs: true,
    allowUnknownInputs: true,
  });

  // Input[0]: Parent UTXO (key-path spend)
  const parentP2tr = btc.p2tr(
    parentOwnerTaprootInternalPubKey,
    undefined,
    btcNetwork
  );
  tx.addInput({
    txid: parentUtxo.txid,
    index: parentUtxo.vout,
    sequence: RBF_SEQUENCE,
    witnessUtxo: {
      script: parentP2tr.script,
      amount: BigInt(parentUtxo.value),
    },
    tapInternalKey: parentOwnerTaprootInternalPubKey,
  });

  // Input[1]: Commit output (script-path spend with inscription witness)
  tx.addInput({
    txid: commitTxid,
    index: commitVout,
    sequence: RBF_SEQUENCE,
    witnessUtxo: {
      script: revealScript.script,
      amount: BigInt(commitAmount),
    },
    tapLeafScript: revealScript.tapLeafScript,
  });

  // Output[0]: Parent return → owner's P2TR address (the parent UTXO's full value)
  tx.addOutputAddress(
    parentP2tr.address!,
    BigInt(parentReturnAmount),
    btcNetwork
  );

  // Output[1]: Child inscription → recipient P2TR address
  tx.addOutputAddress(recipientAddress, BigInt(childOutputAmount), btcNetwork);

  return {
    tx,
    fee: revealFee,
    outputAmount: childOutputAmount,
  };
}

/**
 * Look up a parent inscription's current UTXO location via Xverse API.
 *
 * @param inscriptionId - Inscription ID (e.g., "abc123...i0")
 * @returns Parent inscription UTXO info
 */
export async function lookupParentInscription(
  inscriptionId: string
): Promise<ParentInscriptionInfo> {
  const url = `https://api-3.xverse.app/v1/ordinals/inscriptions/${inscriptionId}`;
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(
      `Failed to look up inscription ${inscriptionId}: ${response.status} ${response.statusText}`
    );
  }

  const data = (await response.json()) as {
    tx_id?: string;
    value?: number;
    address?: string;
    output?: string;
  };

  if (!data.tx_id || !data.output || data.value === undefined || !data.address) {
    throw new Error(
      `Inscription ${inscriptionId} not found or missing UTXO data`
    );
  }

  // Xverse returns output as "txid:vout" — parse vout from it
  const outputParts = data.output.split(":");
  const vout = parseInt(outputParts[1], 10);

  return {
    txid: data.tx_id,
    vout,
    value: data.value,
    address: data.address,
    output: data.output,
  };
}

/**
 * The highest whole fee rate (sat/vB) a reveal can pay out of its own commit
 * output (revealAmount) and still leave the reveal output at dust or above.
 * The fee budget is always the reveal's own spendable, revealAmount minus one
 * dust output — never the parent. A child reveal also spends the parent UTXO,
 * but the parent is a provenance input that must come back whole in the
 * outputs, not fee budget: counting it here let the ceiling spend the parent's
 * postage on fees (#826 review). Passing parentValue selects the child vsize
 * (parent input + two dust outputs); its value is not added to the budget.
 * The child reveal returns the parent UTXO's full value in its own output, so
 * the parent's value never enters the budget. Computed from the reveal script's size, not
 * from a fee rate, so the commit and the reveal always agree on it. Can be 0
 * when nothing is payable.
 */
export function computeMaxRevealFeeRate(
  revealAmount: number,
  revealScript: ReturnType<typeof btc.p2tr>,
  parentValue?: number
): number {
  const revealVsize =
    parentValue === undefined
      ? estimateRevealVsize(revealScript)
      : estimateChildRevealVsize(revealScript);
  // The fee comes out of the commit output alone (the parent keeps its value),
  // so the reveal output must stay at or above dust after it.
  return Math.floor((revealAmount - DUST_THRESHOLD) / revealVsize);
}

/**
 * Pick the reveal fee rate the commit output can pay, the way the Legion
 * reveal does. The commit locks the reveal fee at the commit-time rate plus a
 * fixed padding, so a live tier that rose since then can exceed what the
 * output holds and leave it under dust. A named tier (or the default) is
 * capped at maxRevealFeeRate; an explicit number above it is refused, since
 * it can never produce a spendable reveal.
 */
export function capRevealFeeRate(options: {
  requested: "fast" | "medium" | "slow" | number | undefined;
  resolvedFeeRate: number;
  maxRevealFeeRate: number;
  revealAmount: number;
}): { feeRate: number; clamped: boolean } {
  const { requested, resolvedFeeRate, maxRevealFeeRate, revealAmount } = options;
  if (maxRevealFeeRate < 1) {
    throw new Error(
      `revealAmount ${revealAmount} sats cannot pay a reveal even at 1 sat/vB and ` +
        `leave the ${DUST_THRESHOLD}-sat dust output. Check that revealAmount matches ` +
        `the commit response. Nothing was broadcast.`
    );
  }
  if (typeof requested === "number" && resolvedFeeRate > maxRevealFeeRate) {
    throw new Error(
      `feeRate ${resolvedFeeRate} sat/vB is above the reveal ceiling of ` +
        `${maxRevealFeeRate} sat/vB for revealAmount ${revealAmount} sats: the ` +
        `reveal output would fall below the ${DUST_THRESHOLD}-sat dust threshold. ` +
        `Nothing was broadcast and the commit output is still spendable. Retry with ` +
        `feeRate ${maxRevealFeeRate} or lower.`
    );
  }
  const feeRate = Math.min(resolvedFeeRate, maxRevealFeeRate);
  return { feeRate, clamped: feeRate < resolvedFeeRate };
}
