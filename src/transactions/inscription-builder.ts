/**
 * Inscription transaction building
 *
 * Implements the commit/reveal pattern for Bitcoin inscriptions using micro-ordinals.
 * Uses @scure/btc-signer for Taproot (P2TR) transactions.
 *
 * Reference: https://github.com/paulmillr/micro-ordinals
 */

import * as btc from "@scure/btc-signer";
import { hex } from "@scure/base";
import { p2tr_ord_reveal } from "micro-ordinals";
import type { Network } from "../config/networks.js";
import {
  P2WPKH_INPUT_VBYTES,
  P2WPKH_OUTPUT_VBYTES,
  P2TR_OUTPUT_VBYTES,
  TX_OVERHEAD_VBYTES,
  DUST_THRESHOLD,
  P2TR_INPUT_NONWITNESS_VBYTES,
  WITNESS_OVERHEAD_VBYTES,
  RBF_SEQUENCE,
} from "../config/bitcoin-constants.js";
import type { UTXO } from "../services/mempool-api.js";
import { getBtcNetwork, noConfirmedUtxosMessage } from "./bitcoin-builder.js";

/**
 * Inscription data structure
 */
export interface InscriptionData {
  /**
   * Content type (MIME type, e.g., "text/plain", "image/png")
   */
  contentType: string;
  /**
   * Content body as Uint8Array
   */
  body: Uint8Array;
}

/**
 * Options for deriving the reveal script from inscription data
 */
export interface DeriveRevealScriptOptions {
  /**
   * Inscription data to encode in the script
   */
  inscription: InscriptionData;
  /**
   * Sender's public key (compressed, 33 bytes)
   */
  senderPubKey: Uint8Array;
  /**
   * Network (mainnet or testnet)
   */
  network: Network;
}

/**
 * Options for building a commit transaction
 */
export interface BuildCommitTransactionOptions {
  /**
   * UTXOs to fund the commit transaction
   */
  utxos: UTXO[];
  /**
   * Inscription data to commit
   */
  inscription: InscriptionData;
  /**
   * Fee rate in sat/vB for the commit transaction
   */
  feeRate: number;
  /**
   * Sender's public key (compressed, 33 bytes)
   */
  senderPubKey: Uint8Array;
  /**
   * Sender's address for change output
   */
  senderAddress: string;
  /**
   * Network (mainnet or testnet)
   */
  network: Network;
}

/**
 * Result from building a commit transaction
 */
export interface BuildCommitTransactionResult {
  /**
   * Unsigned commit transaction object (ready for signing)
   */
  tx: btc.Transaction;
  /**
   * Fee paid in satoshis
   */
  fee: number;
  /**
   * Taproot reveal address (where commit tx sends funds)
   */
  revealAddress: string;
  /**
   * Amount sent to reveal address (in satoshis)
   */
  revealAmount: number;
  /**
   * Taproot P2TR output for reveal transaction
   */
  revealScript: ReturnType<typeof btc.p2tr>;
}

/**
 * Options for building a reveal transaction
 */
export interface BuildRevealTransactionOptions {
  /**
   * Commit transaction ID
   */
  commitTxid: string;
  /**
   * Output index in commit transaction (usually 0)
   */
  commitVout: number;
  /**
   * Amount in the commit output (satoshis)
   */
  commitAmount: number;
  /**
   * Taproot P2TR output from commit transaction
   */
  revealScript: ReturnType<typeof btc.p2tr>;
  /**
   * Recipient address for the inscription (Taproot address to receive)
   */
  recipientAddress: string;
  /**
   * Fee rate in sat/vB for the reveal transaction
   */
  feeRate: number;
  /**
   * Network (mainnet or testnet)
   */
  network: Network;
}

/**
 * Result from building a reveal transaction
 */
export interface BuildRevealTransactionResult {
  /**
   * Unsigned reveal transaction object (ready for signing)
   */
  tx: btc.Transaction;
  /**
   * Fee paid in satoshis
   */
  fee: number;
  /**
   * Amount sent to recipient (in satoshis)
   */
  outputAmount: number;
}

/**
 * Derive the Taproot P2TR reveal script from inscription data and sender public key.
 *
 * This is the deterministic portion of the commit/reveal setup: given the same
 * inscription content and sender key, it always produces the same reveal address.
 * Both `buildCommitTransaction` and the `inscribe_reveal` tool call this to obtain
 * the reveal script without coupling through a full commit transaction build.
 *
 * @param options - Inscription data, sender public key, and network
 * @returns Taproot P2TR output ready for use in the reveal transaction
 * @throws Error if the reveal address cannot be generated
 */
export function deriveRevealScript(
  options: DeriveRevealScriptOptions
): ReturnType<typeof btc.p2tr> {
  const { inscription, senderPubKey, network } = options;

  const btcNetwork = getBtcNetwork(network);
  const inscriptionData = {
    tags: { contentType: inscription.contentType },
    body: inscription.body,
  };

  // Convert compressed pubkey (33 bytes) to x-only pubkey (32 bytes) for Taproot
  const xOnlyPubkey = senderPubKey.slice(1);

  const revealScriptData = p2tr_ord_reveal(xOnlyPubkey, [inscriptionData]);

  // Create P2TR output for script-path spending
  const p2trReveal = btc.p2tr(xOnlyPubkey, revealScriptData, btcNetwork, true);

  if (!p2trReveal.address) {
    throw new Error("Failed to generate reveal address");
  }

  return p2trReveal;
}

/**
 * Build a commit transaction for an inscription
 *
 * The commit transaction sends funds to a Taproot address derived from the
 * inscription reveal script. This locks the funds until the reveal transaction
 * is broadcast.
 *
 * @param options - Commit transaction building options
 * @returns Unsigned commit transaction and reveal script
 * @throws Error if insufficient funds or invalid parameters
 *
 * @example
 * ```typescript
 * const inscription = {
 *   contentType: "text/plain",
 *   body: new TextEncoder().encode("Hello, Ordinals!"),
 * };
 *
 * const result = buildCommitTransaction({
 *   utxos: [...],
 *   inscription,
 *   feeRate: 10,
 *   senderPubKey: pubKeyBytes,
 *   senderAddress: "bc1q...",
 *   network: "mainnet",
 * });
 * ```
 */
export function buildCommitTransaction(
  options: BuildCommitTransactionOptions
): BuildCommitTransactionResult {
  const { utxos, inscription, feeRate, senderPubKey, senderAddress, network } =
    options;

  // Validate inputs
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

  // Derive the reveal script deterministically from inscription + sender key
  const p2trReveal = deriveRevealScript({ inscription, senderPubKey, network });
  const btcNetwork = getBtcNetwork(network);

  // Size the reveal with the same estimate buildRevealTransaction charges, so
  // the commit locks exactly that fee plus the output below.
  const revealFee = Math.ceil(estimateRevealVsize(p2trReveal) * feeRate);

  // Amount to send to reveal address (must cover reveal fee + dust for output)
  const revealAmount = revealFee + DUST_THRESHOLD + 1000; // Extra padding for reveal output

  const { selectedUtxos, fee: finalFee, changeAmount } = selectCommitInputs(
    sortedUtxos,
    revealAmount,
    feeRate
  );

  // Build the commit transaction
  const tx = new btc.Transaction();

  // Create sender's P2WPKH script for inputs
  const senderP2wpkh = btc.p2wpkh(senderPubKey, btcNetwork);

  // Add inputs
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

  // Add reveal output (Taproot address from reveal script)
  tx.addOutputAddress(p2trReveal.address, BigInt(revealAmount), btcNetwork);

  // Change output, unless it would be dust (then it went to the fee)
  if (changeAmount > 0) {
    tx.addOutputAddress(senderAddress, BigInt(changeAmount), btcNetwork);
  }

  return {
    tx,
    fee: finalFee,
    revealAddress: p2trReveal.address,
    revealAmount,
    revealScript: p2trReveal,
  };
}

/**
 * Pick commit inputs (largest first, as given) until they pay the reveal output
 * and the commit fee for the inputs actually picked. Change below dust is not
 * created: it goes to the fee, and fee reports what is really paid.
 */
export function selectCommitInputs(
  sortedUtxos: UTXO[],
  revealAmount: number,
  feeRate: number
): { selectedUtxos: UTXO[]; fee: number; changeAmount: number } {
  const feeFor = (inputs: number, withChange: boolean) =>
    Math.ceil(
      (TX_OVERHEAD_VBYTES +
        inputs * P2WPKH_INPUT_VBYTES +
        P2TR_OUTPUT_VBYTES +
        (withChange ? P2WPKH_OUTPUT_VBYTES : 0)) *
        feeRate
    );

  const selectedUtxos: UTXO[] = [];
  let selectedTotal = 0;
  for (const utxo of sortedUtxos) {
    selectedUtxos.push(utxo);
    selectedTotal += utxo.value;
    if (selectedTotal >= revealAmount + feeFor(selectedUtxos.length, false)) break;
  }

  const n = selectedUtxos.length;
  if (selectedTotal < revealAmount + feeFor(n, false)) {
    const totalAvailable = sortedUtxos.reduce((sum, u) => sum + u.value, 0);
    throw new Error(
      `Insufficient funds: have ${totalAvailable} sats, need ${revealAmount + feeFor(n, false)} sats ` +
        `(${revealAmount} reveal + ${feeFor(n, false)} commit fee for ${n} inputs)`
    );
  }

  const changeAmount = selectedTotal - revealAmount - feeFor(n, true);
  if (changeAmount >= DUST_THRESHOLD) {
    return { selectedUtxos, fee: feeFor(n, true), changeAmount };
  }
  return { selectedUtxos, fee: selectedTotal - revealAmount, changeAmount: 0 };
}

/**
 * Compressed secp256k1 generator point. A reveal script's size does not depend
 * on the key it commits to, so fee estimates made without the wallet's key
 * derive the script with this one.
 */
export const SIZING_PUBKEY = hex.decode(
  "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
);

/** Size of the CompactSize length prefix in front of a witness item. */
function compactSizeBytes(length: number): number {
  if (length < 0xfd) return 1;
  if (length <= 0xffff) return 3;
  return 5;
}

/**
 * Witness vbytes of the reveal input's script-path spend: one signature, the
 * leaf script and the control block, each with its length prefix, plus the
 * item count. Shared by the plain and child reveal size estimates.
 *
 * A script-path spend reveals exactly one leaf, so the script must have
 * exactly one; anything else would be priced wrong and is refused.
 */
export function revealWitnessVsize(revealScript: ReturnType<typeof btc.p2tr>): number {
  const leaves = revealScript.tapLeafScript;
  if (!leaves || leaves.length !== 1) {
    throw new Error(
      `Reveal script must have exactly one tapscript leaf to size its witness, ` +
        `got ${leaves ? leaves.length : "none"}.`
    );
  }
  const [controlBlock, scriptWithVersion] = leaves[0];
  // tapLeafScript holds the leaf script followed by its 1-byte leaf version
  const scriptLength = scriptWithVersion.length - 1;
  const controlBlockLength = 33 + 32 * controlBlock.merklePath.length;
  const leafBytes = compactSizeBytes(scriptLength) + scriptLength + controlBlockLength;
  return WITNESS_OVERHEAD_VBYTES + leafBytes / 4;
}

/**
 * Estimated vsize of the reveal transaction buildRevealTransaction builds:
 * 1 input (Taproot script path with the inscription witness) + 1 P2TR output.
 * It depends only on the script, not the fee rate, so a commit and its reveal
 * can agree on the fee ceiling.
 */
export function estimateRevealVsize(revealScript: ReturnType<typeof btc.p2tr>): number {
  return Math.ceil(
    TX_OVERHEAD_VBYTES +
      P2TR_INPUT_NONWITNESS_VBYTES +
      revealWitnessVsize(revealScript) +
      P2TR_OUTPUT_VBYTES
  );
}

/**
 * Build a reveal transaction for an inscription
 *
 * The reveal transaction spends the commit output and includes the inscription
 * data in the witness. This creates the inscription on-chain.
 *
 * @param options - Reveal transaction building options
 * @returns Unsigned reveal transaction
 * @throws Error if invalid parameters
 *
 * @example
 * ```typescript
 * const result = buildRevealTransaction({
 *   commitTxid: "abc123...",
 *   commitVout: 0,
 *   commitAmount: 10000,
 *   revealScript: revealScriptFromCommit,
 *   recipientAddress: "bc1p...",
 *   feeRate: 10,
 *   network: "mainnet",
 * });
 * ```
 */
export function buildRevealTransaction(
  options: BuildRevealTransactionOptions
): BuildRevealTransactionResult {
  const {
    commitTxid,
    commitVout,
    commitAmount,
    revealScript,
    recipientAddress,
    feeRate,
    network,
  } = options;

  // Validate inputs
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

  const revealFee = Math.ceil(estimateRevealVsize(revealScript) * feeRate);

  // Calculate output amount
  const outputAmount = commitAmount - revealFee;

  if (outputAmount < DUST_THRESHOLD) {
    throw new Error(
      `Output amount ${outputAmount} is below dust threshold (${DUST_THRESHOLD} sats)`
    );
  }

  // Build the reveal transaction
  const btcNetwork = getBtcNetwork(network);
  const tx = new btc.Transaction({ allowUnknownOutputs: true, allowUnknownInputs: true });

  // Add input spending from commit transaction
  // For Taproot script path spending, we need to provide the witness data
  tx.addInput({
    txid: commitTxid,
    index: commitVout,
    sequence: RBF_SEQUENCE,
    witnessUtxo: {
      script: revealScript.script,
      amount: BigInt(commitAmount),
    },
    // Include taproot script path info for script-path spending
    tapLeafScript: revealScript.tapLeafScript,
  });

  // Add output to recipient (Taproot address)
  tx.addOutputAddress(recipientAddress, BigInt(outputAmount), btcNetwork);

  return {
    tx,
    fee: revealFee,
    outputAmount,
  };
}
