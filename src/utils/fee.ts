/**
 * Fee utility for resolving fee presets to micro-STX values.
 *
 * Supports both numeric strings (e.g., "100000") and preset strings
 * ("low", "medium", "high") that are resolved by fetching current
 * fee estimates from the Stacks mempool.
 */

import {
  fetchFeeEstimateTransaction,
  fetchFeeEstimateTransfer,
  serializePayloadBytes,
  estimateTransactionByteLength,
  type StacksTransactionWire,
} from "@stacks/transactions";
import { bytesToHex } from "@stacks/common";
import { getHiroApi, type MempoolFeePriorities, type MempoolFeeResponse } from "../services/hiro-api.js";
import type { MempoolApi } from "../services/mempool-api.js";
import { getStacksNetwork, type Network } from "../config/networks.js";

/**
 * Fee floor and ceiling clamps by transaction type (in micro-STX).
 * Prevents absurd fees during mempool spikes while allowing reasonable variation.
 *
 * Ceilings are set conservatively:
 *   token_transfer: 3,000 uSTX (0.003 STX) — simple transfer
 *   contract_call:  50,000 uSTX (0.05 STX)  — complex contract call
 *   smart_contract: 50,000 uSTX (0.05 STX)  — deployment
 * These match the x402-sponsor-relay reference implementation.
 *
 * sbtc_transfer is a plain sBTC `transfer` call. It is priced from Hiro's
 * contract_call tier, whose medium estimate is skewed by heavy calls and sat
 * at 2.5 STX, so every x402 sBTC payment paid the 0.05 STX ceiling. Mainnet
 * sBTC transfers confirm at 500-3,000 uSTX.
 */
const FEE_CLAMPS = {
  token_transfer: { floor: 180n, ceiling: 3000n },
  contract_call: { floor: 500n, ceiling: 50000n },
  sbtc_transfer: { floor: 500n, ceiling: 3000n },
  smart_contract: { floor: 10000n, ceiling: 50000n },
  all: { floor: 180n, ceiling: 50000n }, // Widest range for aggregate fees
} as const;

type FeeTxType = keyof typeof FEE_CLAMPS;

/** Hiro mempool fee tier each clamp type is estimated from. */
const FEE_TIER: Record<FeeTxType, keyof MempoolFeeResponse> = {
  token_transfer: "token_transfer",
  contract_call: "contract_call",
  sbtc_transfer: "contract_call",
  smart_contract: "smart_contract",
  all: "all",
};

/**
 * Valid fee preset strings.
 * These map to the mempool fee priorities:
 * - "low" -> low_priority
 * - "medium" -> medium_priority
 * - "high" -> high_priority
 */
export type FeePreset = "low" | "medium" | "high";

/**
 * Check if a string is a valid fee preset.
 */
export function isFeePreset(value: string): value is FeePreset {
  return ["low", "medium", "high"].includes(value.toLowerCase());
}

/**
 * Map fee preset to mempool priority key.
 */
function presetToPriorityKey(preset: FeePreset): keyof MempoolFeePriorities {
  const normalized = preset.toLowerCase() as FeePreset;
  const mapping: Record<FeePreset, keyof MempoolFeePriorities> = {
    low: "low_priority",
    medium: "medium_priority",
    high: "high_priority",
  };
  return mapping[normalized];
}

/**
 * Clamp a fee value between floor and ceiling.
 */
function clampFee(value: bigint, floor: bigint, ceiling: bigint): bigint {
  if (value < floor) return floor;
  if (value > ceiling) return ceiling;
  return value;
}

/**
 * Resolve a fee string to a bigint value in micro-STX.
 *
 * @param fee - Either a numeric string (micro-STX) or preset ("low" | "medium" | "high")
 * @param network - The network to fetch fee estimates from
 * @param txType - The transaction type for more accurate fee estimates.
 *                 Defaults to "all" which uses aggregate fees.
 * @returns The fee in micro-STX as bigint, or undefined if fee is undefined
 *
 * @example
 * // Numeric string - returns as-is
 * await resolveFee("100000", "mainnet") // -> 100000n
 *
 * // Preset string - fetches from mempool
 * await resolveFee("high", "mainnet") // -> fetches high_priority fee
 *
 * // Undefined - returns undefined (auto-estimate)
 * await resolveFee(undefined, "mainnet") // -> undefined
 */
export async function resolveFee(
  fee: string | undefined,
  network: Network,
  txType: FeeTxType = "all"
): Promise<bigint | undefined> {
  if (!fee) {
    return undefined;
  }

  if (isFeePreset(fee)) {
    const hiroApi = getHiroApi(network);

    try {
      const mempoolFees = await hiroApi.getMempoolFees();
      const feeTier = mempoolFees[FEE_TIER[txType]];
      const priorityKey = presetToPriorityKey(fee);
      const rawFee = BigInt(Math.ceil(feeTier[priorityKey]));
      const clamps = FEE_CLAMPS[txType];
      return clampFee(rawFee, clamps.floor, clamps.ceiling);
    } catch (error) {
      console.error(
        `Failed to fetch mempool fees (using fallback): ${error instanceof Error ? error.message : String(error)}`
      );

      const clamps = FEE_CLAMPS[txType];
      const multipliers: Record<FeePreset, bigint> = { low: 1n, medium: 2n, high: 3n };
      const fallbackFee = clamps.floor * multipliers[fee.toLowerCase() as FeePreset];

      console.error(
        `Using fallback fee: ${fallbackFee} uSTX (${fee} preset, ${txType} type)`
      );

      return fallbackFee;
    }
  }

  const normalizedFee = fee.trim();
  if (!/^\d+$/.test(normalizedFee)) {
    throw new Error(
      `Invalid fee value "${fee}" – expected a non-negative integer string in micro-STX or preset ("low", "medium", "high").`
    );
  }

  // Clamp numeric overrides to the txType ceiling so user-specified fees
  // can't accidentally produce NotEnoughFunds on complex calls.
  const numericFee = BigInt(normalizedFee);
  const clamps = FEE_CLAMPS[txType];
  return clampFee(numericFee, clamps.floor, clamps.ceiling);
}

/**
 * Resolve a default medium-priority fee for a given transaction type.
 *
 * Used by builder functions when the caller does not supply an explicit fee,
 * so that ALL write paths receive a clamped fee rather than relying on the
 * unclamped @stacks/transactions auto-estimation which can over-shoot.
 *
 * Falls back gracefully: if the Hiro mempool API is unreachable, returns the
 * floor × 2 (medium multiplier) for the tx type.
 *
 * @param network - The Stacks network to fetch fee estimates from
 * @param txType - The transaction type for ceiling/floor selection
 * @returns Fee in micro-STX as bigint
 */
export async function resolveDefaultFee(
  network: Network,
  txType: Exclude<FeeTxType, "all"> = "contract_call"
): Promise<bigint> {
  const resolved = await resolveFee("medium", network, txType);
  // resolveFee("medium", ...) always returns a value (never undefined) because
  // "medium" is a valid preset — the cast is safe.
  // Fallback path (when Hiro is unreachable): returns floor × 2 for the txType.
  // This risks slow inclusion during congestion but prevents hard failures.
  return resolved as bigint;
}

/** Headroom over the node's estimate: 125%, so a fee-rate tick between estimate and broadcast doesn't strand the tx. */
const ESTIMATE_MARGIN_NUM = 5n;
const ESTIMATE_MARGIN_DEN = 4n;

/**
 * A fee as callers pass it down to the transaction builders: an exact amount in
 * micro-STX, or a preset the builder prices from the node's estimate for the
 * transaction once it exists.
 */
export type FeeSetting = bigint | FeePreset;

/** The node's low/medium/high estimates (5th/50th/95th percentile of recent block fee rates) for one transaction. */
async function fetchNodeEstimates(
  transaction: StacksTransactionWire,
  network: Network
): Promise<Record<FeePreset, bigint>> {
  const stacksNetwork = getStacksNetwork(network);
  try {
    const estimations = await fetchFeeEstimateTransaction({
      payload: bytesToHex(serializePayloadBytes(transaction.payload)),
      estimatedLength: estimateTransactionByteLength(transaction),
      network: stacksNetwork,
    });
    return {
      low: BigInt(estimations[0].fee),
      medium: BigInt(estimations[1].fee),
      high: BigInt(estimations[2].fee),
    };
  } catch (error) {
    // Early in a node's life it has no cost estimate; stacks.js falls back to the flat transfer rate.
    // stacks.js does not export the error class, only its name.
    if (!(error instanceof Error && error.name === "NoEstimateAvailableError")) throw error;
    const flat = await fetchFeeEstimateTransfer({ transaction, network: stacksNetwork });
    return { low: flat, medium: flat, high: flat };
  }
}

/**
 * Size a fee to one specific transaction.
 *
 * Asks the node (`POST /v2/fees/transaction`) to price the actual payload
 * (its execution cost and byte length) and takes the estimate for the preset
 * (default `medium`). On mainnet that is ~180 uSTX for an STX transfer and a few
 * hundred for a token transfer call. The mempool tiers behind `resolveFee`
 * describe what other senders are paying per type, and a few heavy payers push
 * the contract_call tier past 50,000 uSTX, so they overpay ~100x for light calls.
 *
 * The estimate already tracks network load: the node prices the payload's cost
 * at a rate taken from the last few blocks (weighted 5th/50th/95th percentile
 * of the fee rates paid, with unused block space counted at the minimum rate),
 * so it rises when blocks fill and falls to the relay minimum when they don't.
 * It looks back a handful of blocks, so a sudden spike is priced one block late;
 * `high` is the 95th percentile of those blocks, for when speed matters.
 *
 * The result is the estimate plus 25%, never below the type floor or the
 * transaction's own byte length (the 1 uSTX/byte relay minimum), never above
 * the type ceiling. If the node can't price it, falls back to the floor x1/x2/x3
 * for low/medium/high, as {@link resolveFee} does.
 *
 * @param transaction - The built transaction, any fee and nonce (only the payload and length are priced)
 * @param preset - Which node estimate to use
 */
export async function estimateFeeForTransaction(
  transaction: StacksTransactionWire,
  network: Network,
  txType: Exclude<FeeTxType, "all"> = "contract_call",
  preset: FeePreset = "medium"
): Promise<bigint> {
  const clamps = FEE_CLAMPS[txType];
  const byteLength = BigInt(transaction.serializeBytes().byteLength);
  const floor = byteLength > clamps.floor ? byteLength : clamps.floor;

  try {
    const estimate = (await fetchNodeEstimates(transaction, network))[preset];
    return clampFee((estimate * ESTIMATE_MARGIN_NUM) / ESTIMATE_MARGIN_DEN, floor, clamps.ceiling);
  } catch (error) {
    const multipliers: Record<FeePreset, bigint> = { low: 1n, medium: 2n, high: 3n };
    const fallbackFee = floor * multipliers[preset];
    console.error(
      `Failed to estimate fee from node (using fallback ${fallbackFee} uSTX, ${preset} preset, ${txType}): ${error instanceof Error ? error.message : String(error)}`
    );
    return fallbackFee;
  }
}

/**
 * Tool-level fee resolution for the builders that price from the node.
 *
 * A numeric string is an exact amount, clamped to the type's floor/ceiling like
 * {@link resolveFee}. A preset is passed through untouched: it can only be
 * priced against the transaction itself, which the builder constructs later
 * (see {@link estimateFeeForTransaction}). Undefined stays undefined (the
 * builder then uses `medium`).
 */
export async function resolveFeeSetting(
  fee: string | undefined,
  network: Network,
  txType: FeeTxType = "all"
): Promise<FeeSetting | undefined> {
  if (!fee) return undefined;
  if (isFeePreset(fee)) return fee.toLowerCase() as FeePreset;
  return resolveFee(fee, network, txType);
}

/**
 * Resolve a BTC fee rate in sat/vB from a named tier or explicit positive number.
 */
export async function resolveBtcFeeRate(
  mempoolApi: MempoolApi,
  feeRate?: "fast" | "medium" | "slow" | number | string
): Promise<number> {
  let resolved: number;
  if (typeof feeRate === "number") {
    resolved = feeRate;
  } else {
    const fees = await mempoolApi.getFeeEstimates();
    resolved =
      feeRate === "fast"
        ? fees.fastestFee
        : feeRate === "slow"
          ? fees.hourFee
          : fees.halfHourFee;
    if (!Number.isFinite(resolved) || resolved <= 0) {
      throw new Error(
        `mempool.space returned an unusable fee estimate (${resolved}) for the ` +
          `"${feeRate ?? "medium"}" tier. Pass an explicit feeRate in sat/vB.`
      );
    }
  }
  if (!Number.isFinite(resolved) || resolved <= 0) {
    throw new Error(`feeRate must be a positive number of sat/vB, got ${resolved}.`);
  }
  return resolved;
}
