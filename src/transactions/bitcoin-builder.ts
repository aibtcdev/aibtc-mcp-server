/**
 * Bitcoin transaction building and signing
 *
 * Uses @scure/btc-signer for P2WPKH (native SegWit) transactions.
 * Follows Leather/Xverse wallet patterns.
 */

import * as btc from "@scure/btc-signer";
import type { Network } from "../config/networks.js";
import {
  P2WPKH_INPUT_VBYTES,
  P2WPKH_OUTPUT_VBYTES,
  TX_OVERHEAD_VBYTES,
  DUST_THRESHOLD,
} from "../config/bitcoin-constants.js";
import type { UTXO } from "../services/mempool-api.js";

/**
 * Options for building a Bitcoin transaction
 */
export interface BuildBtcTransactionOptions {
  /**
   * UTXOs to spend from
   */
  utxos: UTXO[];
  /**
   * Recipient Bitcoin address (bc1q... or tb1q...)
   */
  recipient: string;
  /**
   * Amount to send in satoshis
   */
  amount: number;
  /**
   * Fee rate in sat/vB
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
 * Result from building a Bitcoin transaction
 */
export interface BuildBtcTransactionResult {
  /**
   * Unsigned transaction object (ready for signing)
   */
  tx: btc.Transaction;
  /**
   * Fee paid in satoshis
   */
  fee: number;
  /**
   * Change amount in satoshis (0 if no change output)
   */
  change: number;
  /**
   * Sats paid to the miner above the requested rate because change was
   * below dust and dropped (0 when there is a change output)
   */
  dustAbsorbed: number;
  /**
   * Transaction size estimate in virtual bytes
   */
  vsize: number;
  /**
   * UTXOs used as inputs
   */
  inputUtxos: UTXO[];
}

/**
 * Result from signing a Bitcoin transaction
 */
export interface SignBtcTransactionResult {
  /**
   * Signed transaction as hex string (ready for broadcast)
   */
  txHex: string;
  /**
   * Transaction ID
   */
  txid: string;
  /**
   * Transaction size in virtual bytes
   */
  vsize: number;
}

/**
 * Fee for a size estimate. The estimate is fractional (weight / 4) while a real
 * transaction's vsize is a whole number that rounds up, so charge on the ceil:
 * at 140.5 vB and 10 sat/vB the signed transaction is 141 vB and a fee of 1405
 * is 9.96 sat/vB, under the rate the caller asked for.
 */
/**
 * Why coin selection found nothing to spend: no UTXOs at all, or only unconfirmed
 * ones (named with their total), which become spendable after the next block.
 */
export function noConfirmedUtxosMessage(utxos: UTXO[]): string {
  const pending = utxos.filter((u) => !u.status.confirmed);
  if (pending.length === 0) return "No UTXOs available to spend";
  const total = pending.reduce((sum, u) => sum + u.value, 0);
  return (
    `No confirmed UTXOs available: ${pending.length} unconfirmed (${total} sats) ` +
    "become spendable once their transaction confirms"
  );
}

export function feeForEstimatedVsize(vsize: number, feeRate: number): number {
  return Math.ceil(Math.ceil(vsize) * feeRate);
}

/**
 * Virtual size of one output that pays `address`: 8-byte value + 1-byte
 * scriptPubKey length + the script itself. Falls back to the P2WPKH size for
 * an address this build of @scure/btc-signer cannot encode.
 */
export function outputVbytes(address: string, network: Network): number {
  try {
    const script = btc.OutScript.encode(
      btc.Address(getBtcNetwork(network)).decode(address)
    );
    return 8 + 1 + script.length;
  } catch {
    return P2WPKH_OUTPUT_VBYTES;
  }
}

/**
 * Estimate the size of a transaction in virtual bytes
 *
 * Formula: overhead + (inputs * input_size) + recipient_output + (change outputs * P2WPKH output size)
 *
 * Inputs are P2WPKH and the change output is always the sender's P2WPKH, so
 * only the recipient output varies: a P2TR recipient is 43 vB, not 31, and
 * sizing it as 31 underpays the fee by ~8%.
 *
 * @param inputCount - Number of inputs
 * @param outputCount - Number of outputs
 * @param recipientOutputVbytes - Size of the recipient output (default: P2WPKH)
 * @returns Estimated size in virtual bytes
 *
 * @example
 * ```typescript
 * // 1 input, 2 outputs (recipient + change)
 * const vsize = estimateTxSize(1, 2);
 * console.log(vsize); // ~140.5 vB
 * ```
 */
export function estimateTxSize(
  inputCount: number,
  outputCount: number,
  recipientOutputVbytes: number = P2WPKH_OUTPUT_VBYTES
): number {
  if (inputCount < 1) {
    throw new Error("Transaction must have at least 1 input");
  }
  if (outputCount < 1) {
    throw new Error("Transaction must have at least 1 output");
  }

  const inputsSize = inputCount * P2WPKH_INPUT_VBYTES;
  const outputsSize =
    recipientOutputVbytes + (outputCount - 1) * P2WPKH_OUTPUT_VBYTES;

  return TX_OVERHEAD_VBYTES + inputsSize + outputsSize;
}

/**
 * Get the @scure/btc-signer network object for a network name
 */
export function getBtcNetwork(network: Network): typeof btc.NETWORK {
  return network === "testnet" ? btc.TEST_NETWORK : btc.NETWORK;
}

/**
 * Build an unsigned Bitcoin transaction
 *
 * Creates a P2WPKH transaction with:
 * - Selected UTXOs as inputs
 * - Recipient output
 * - Change output (if above dust threshold)
 *
 * @param options - Transaction building options
 * @returns Unsigned transaction and metadata
 * @throws Error if insufficient funds or invalid parameters
 *
 * @example
 * ```typescript
 * const result = buildBtcTransaction({
 *   utxos: [...],
 *   recipient: "bc1q...",
 *   amount: 50000,
 *   feeRate: 10,
 *   senderPubKey: pubKeyBytes,
 *   senderAddress: "bc1q...",
 *   network: "mainnet",
 * });
 * ```
 */
export function buildBtcTransaction(
  options: BuildBtcTransactionOptions
): BuildBtcTransactionResult {
  const { utxos, recipient, amount, feeRate, senderPubKey, senderAddress, network } =
    options;

  // Validate inputs
  if (utxos.length === 0) {
    throw new Error("No UTXOs provided");
  }
  if (amount <= 0) {
    throw new Error("Amount must be positive");
  }
  if (amount < DUST_THRESHOLD) {
    throw new Error(`Amount ${amount} is below dust threshold (${DUST_THRESHOLD} sats)`);
  }
  if (feeRate <= 0) {
    throw new Error("Fee rate must be positive");
  }

  // Sort UTXOs by value descending for better coin selection
  const sortedUtxos = [...utxos]
    .filter((utxo) => utxo.status.confirmed) // Only use confirmed UTXOs
    .sort((a, b) => b.value - a.value);

  if (sortedUtxos.length === 0) {
    throw new Error(noConfirmedUtxosMessage(utxos));
  }

  // Calculate total available
  const totalAvailable = sortedUtxos.reduce((sum, utxo) => sum + utxo.value, 0);

  // The recipient output is sized from its own script; the change output is
  // always the sender's P2WPKH.
  const recipientOutputVbytes = outputVbytes(recipient, network);

  const feeForVsize = (vsize: number): number => feeForEstimatedVsize(vsize, feeRate);

  // Select UTXOs using simple accumulator (largest first). The funds check
  // comes after, priced on the inputs actually selected: pricing every UTXO
  // as an input refused dust-heavy wallets that one UTXO could cover.
  let selectedTotal = 0;
  const selectedUtxos: UTXO[] = [];

  for (const utxo of sortedUtxos) {
    selectedUtxos.push(utxo);
    selectedTotal += utxo.value;

    // Check if we have enough (with potential change)
    const vsizeWithChange = estimateTxSize(selectedUtxos.length, 2, recipientOutputVbytes);
    const feeWithChange = feeForVsize(vsizeWithChange);
    const neededWithChange = amount + feeWithChange;

    if (selectedTotal >= neededWithChange) {
      break;
    }
  }

  // Even every UTXO may not cover the amount and the fee of a one-output
  // transaction (the smallest it can be).
  const minimumFee = feeForVsize(estimateTxSize(selectedUtxos.length, 1, recipientOutputVbytes));
  if (selectedTotal < amount + minimumFee) {
    throw new Error(
      `Insufficient funds: have ${totalAvailable} sats, need ${amount + minimumFee} sats ` +
        `(${amount} + ${minimumFee} fee for ${selectedUtxos.length} input${selectedUtxos.length === 1 ? "" : "s"})`
    );
  }

  // Final calculation
  const finalVsizeWithChange = estimateTxSize(selectedUtxos.length, 2, recipientOutputVbytes);
  const finalFeeWithChange = feeForVsize(finalVsizeWithChange);
  const changeAmount = selectedTotal - amount - finalFeeWithChange;

  // Determine if we should include a change output
  const hasChange = changeAmount >= DUST_THRESHOLD;
  const outputCount = hasChange ? 2 : 1;

  // Recalculate fee if no change output
  const finalVsize = estimateTxSize(selectedUtxos.length, outputCount, recipientOutputVbytes);
  // Without a change output every leftover sat goes to the miner, so the
  // fee actually paid is selectedTotal - amount — not the smaller
  // one-output estimate. Report the real number.
  const finalFee = hasChange ? finalFeeWithChange : selectedTotal - amount;

  const finalChange = hasChange ? changeAmount : 0;
  const dustAbsorbed = hasChange
    ? 0
    : Math.max(0, finalFee - feeForVsize(finalVsize));

  if (finalFee <= 0 || selectedTotal < amount + finalFee) {
    throw new Error(
      `Insufficient funds after UTXO selection: have ${selectedTotal} sats, need ${amount + finalFee} sats`
    );
  }

  // Build the transaction
  const btcNetwork = getBtcNetwork(network);
  const tx = new btc.Transaction();

  // Create sender's P2WPKH script for inputs
  const senderP2wpkh = btc.p2wpkh(senderPubKey, btcNetwork);

  // Add inputs
  for (const utxo of selectedUtxos) {
    tx.addInput({
      txid: utxo.txid,
      index: utxo.vout,
      witnessUtxo: {
        script: senderP2wpkh.script,
        amount: BigInt(utxo.value),
      },
    });
  }

  // Add recipient output
  tx.addOutputAddress(recipient, BigInt(amount), btcNetwork);

  // Add change output if above dust
  if (hasChange) {
    tx.addOutputAddress(senderAddress, BigInt(finalChange), btcNetwork);
  }

  return {
    tx,
    fee: finalFee,
    change: finalChange,
    dustAbsorbed,
    vsize: finalVsize,
    inputUtxos: selectedUtxos,
  };
}

/**
 * Sign a Bitcoin transaction with a private key
 *
 * Signs all inputs and finalizes the transaction for broadcast.
 *
 * SECURITY: The private key should be a Uint8Array from the wallet session.
 * Never serialize the private key to WIF/hex.
 *
 * @param tx - Unsigned transaction from buildBtcTransaction
 * @param privateKey - Private key as Uint8Array (32 bytes)
 * @returns Signed transaction hex and metadata
 *
 * @example
 * ```typescript
 * const { tx } = buildBtcTransaction({...});
 * const result = signBtcTransaction(tx, privateKeyBytes);
 * console.log(result.txHex); // Ready for broadcast
 * console.log(result.txid);  // Transaction ID
 * ```
 */
export function signBtcTransaction(
  tx: btc.Transaction,
  privateKey: Uint8Array
): SignBtcTransactionResult {
  if (privateKey.length !== 32) {
    throw new Error("Private key must be 32 bytes");
  }

  // Sign all inputs
  tx.sign(privateKey);

  // Finalize the transaction
  tx.finalize();

  // Get the signed transaction hex
  const txHex = tx.hex;

  // Get the transaction ID
  const txid = tx.id;

  // Get actual vsize from the finalized transaction
  const vsize = tx.vsize;

  return {
    txHex,
    txid,
    vsize,
  };
}

/**
 * Build and sign a Bitcoin transaction in one step
 *
 * Convenience function that combines buildBtcTransaction and signBtcTransaction.
 *
 * @param options - Transaction building options
 * @param privateKey - Private key as Uint8Array (32 bytes)
 * @returns Signed transaction ready for broadcast
 *
 * @example
 * ```typescript
 * const result = buildAndSignBtcTransaction(
 *   { utxos, recipient, amount, feeRate, senderPubKey, senderAddress, network },
 *   privateKey
 * );
 * // Broadcast result.txHex
 * ```
 */
export function buildAndSignBtcTransaction(
  options: BuildBtcTransactionOptions,
  privateKey: Uint8Array
): SignBtcTransactionResult & { fee: number; change: number; dustAbsorbed: number } {
  const buildResult = buildBtcTransaction(options);
  const signResult = signBtcTransaction(buildResult.tx, privateKey);

  return {
    ...signResult,
    fee: buildResult.fee,
    change: buildResult.change,
    dustAbsorbed: buildResult.dustAbsorbed,
  };
}
