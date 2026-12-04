/**
 * Bitcoin transaction size constants (virtual bytes)
 *
 * Based on Bitcoin Core and @scure/btc-signer calculations.
 * Used for fee estimation across P2WPKH and P2TR transactions.
 */

/**
 * P2WPKH input size: ~68 vB (includes witness data at 1/4 weight)
 */
export const P2WPKH_INPUT_VBYTES = 68;

/**
 * P2WPKH output size: ~31 vB
 */
export const P2WPKH_OUTPUT_VBYTES = 31;

/**
 * P2TR (Taproot) output size: ~43 vB
 */
export const P2TR_OUTPUT_VBYTES = 43;

/**
 * Base transaction overhead: ~10.5 vB (version, locktime, witness marker/flag)
 */
export const TX_OVERHEAD_VBYTES = 10.5;

/**
 * Minimum output value (dust threshold)
 * Below this value, outputs are non-standard and won't be relayed
 */
export const DUST_THRESHOLD = 546;

/**
 * Taproot key-path input, witness included: 41 vB non-witness (outpoint 36,
 * empty scriptSig length 1, sequence 4) + a 66-byte key-path witness (item
 * count, 64-byte signature with its length byte) at 1/4 weight = 16.5 vB.
 */
export const P2TR_INPUT_BASE_VBYTES = 57.5;

/**
 * Taproot input without any witness data: outpoint 36 + empty scriptSig length 1
 * + sequence 4. Script-path spends add their own witness on top of this.
 */
export const P2TR_INPUT_NONWITNESS_VBYTES = 41;

/**
 * Fixed part of a one-signature Taproot script-path witness (vbytes): item count
 * (1) + signature push (1 + 64, default sighash) + control block length (1) = 67
 * bytes at 1/4 weight. The leaf script with its length prefix and the control
 * block itself are sized per script (revealWitnessVsize).
 *
 * Assumes SIGHASH_DEFAULT: a 64-byte Schnorr signature with no sighash byte,
 * which is what the reveal signers here produce. A signer that appends an
 * explicit sighash byte (65-byte signature) adds 0.25 vB per reveal that this
 * estimate does not cover.
 */
export const WITNESS_OVERHEAD_VBYTES = 16.75;

/**
 * BIP 125 RBF sequence number.
 * Any sequence < 0xfffffffe signals replaceability, allowing fee bumps via RBF.
 */
export const RBF_SEQUENCE = 0xfffffffd;
