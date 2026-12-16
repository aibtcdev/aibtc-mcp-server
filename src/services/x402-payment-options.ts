/**
 * Reading the payment options of an x402 402 response: which token each
 * asks for, what it costs, and which one this client would pay.
 */
import { getNetworkFromStacksChainId } from "../config/caip.js";
import { type PaymentRequirementsV2 } from "../utils/x402-protocol.js";
import { NETWORK } from "../config/networks.js";
import { formatStx, formatSbtc } from "../utils/formatting.js";
import { getContracts } from "../config/contracts.js";

/**
 * Token rails this client can actually build and sign a payment for.
 * Anything else is `unsupported` — see detectTokenType.
 */
export type PaymentTokenType = 'STX' | 'sBTC' | 'unsupported';

/**
 * Detect token type from asset identifier.
 *
 * STX must be identified POSITIVELY, never as a fallback. This function used
 * to return 'STX' for any unrecognized asset, which meant a USDCx-denominated
 * 402 (asset `SP120...usdcx`, amount `29000000`) was routed to the interceptor's
 * native-STX branch and signed as a 29 STX transfer — real funds, wrong asset,
 * and the endpoint never credits it. Unknown assets are now `unsupported` so
 * the payment is refused instead of silently mis-sent (#613).
 *
 * @param asset - Full contract identifier or token name
 */
export function detectTokenType(
  asset: string,
  /**
   * The sBTC contract the payment builder pays in. #760: classification used
   * to accept ANY asset id ending in `.sbtc-token` / `::token-sbtc`, but the
   * builder pays in `contracts.SBTC_TOKEN`, so a 402 quoting a lookalike
   * (`SP000…Q6VF78.sbtc-token`) made the agent send real sBTC for an asset the
   * server never asked for. sBTC is now decided by this exact contract.
   */
  sbtcContract: string = getContracts(NETWORK).SBTC_TOKEN,
): PaymentTokenType {
  const assetLower = asset.trim().toLowerCase();
  const contract = sbtcContract.toLowerCase();
  // The bare symbol names no contract, so it cannot be a lookalike. Otherwise
  // only the canonical contract id counts, bare or qualified with the asset
  // name; any other deployer's `.sbtc-token` is unsupported, which
  // selectPaymentOption skips or reports as "No payable asset".
  if (
    assetLower === 'sbtc' ||
    assetLower === contract ||
    assetLower === `${contract}::sbtc-token` ||
    assetLower === `${contract}::token-sbtc`
  ) {
    return 'sBTC';
  }
  // Native STX: the bare symbol, or a CAIP-19-style native reference
  // ("stacks:1/native" / ".../slip44:5773") used by some manifests.
  if (assetLower === 'stx' || /(^|\/)(native|slip44:5773)$/.test(assetLower)) {
    return 'STX';
  }
  return 'unsupported';
}

/**
 * Whether an x402 payment requirement offers gas sponsorship (sign with fee 0,
 * the relay co-signs and pays the STX fee). x402-stacks documents a non-empty
 * `extra.feePayer` as the signal; `extra.sponsored === true` is also honored
 * for endpoints that send only that, and an explicit `sponsored: false` wins.
 * Shared by createApiClient and x402-post so both paths use one rule.
 */
export function isSponsoredRequirement(extra?: Record<string, unknown>): boolean {
  if (extra?.sponsored === false) return false;
  return (typeof extra?.feePayer === "string" && extra.feePayer !== "") || extra?.sponsored === true;
}

const STACKS_MEMO_MAX_BYTES = 34;

/**
 * Memo for an x402 payment from the server's `extra.payment_id`, cut to the
 * first 34 UTF-8 bytes (the Stacks memo limit) on a character boundary.
 * Gateways that bind payments on the memo match that prefix.
 */
export function paymentIdMemo(extra?: Record<string, unknown>): string | undefined {
  const id = extra?.payment_id;
  if (typeof id !== "string" || id.length === 0) return undefined;
  let memo = "";
  let bytes = 0;
  for (const ch of id) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > STACKS_MEMO_MAX_BYTES) break;
    memo += ch;
    bytes += size;
  }
  return memo;
}

/**
 * Best-effort display symbol for an asset. Servers advertise a friendly name in
 * `extra.tokenType` (arc0btc sends "USDCx"); otherwise fall back to the contract
 * name, then the raw identifier.
 */
export function resolveAssetSymbol(asset: string, extra?: Record<string, unknown>): string {
  const advertised = extra?.tokenType;
  if (typeof advertised === 'string' && advertised.trim()) {
    return advertised.trim();
  }
  const tokenType = detectTokenType(asset);
  if (tokenType !== 'unsupported') {
    return tokenType;
  }
  // "SP120....usdcx" -> "usdcx"; strip any "::asset-name" suffix first.
  const withoutAssetName = asset.split('::')[0];
  const contractName = withoutAssetName.split('.')[1];
  return contractName || asset;
}

/**
 * Format payment amount into human-readable string with token symbol.
 *
 * Only STX and sBTC have known decimal scales here. For any other asset the
 * amount is rendered in raw base units with an explicit marker rather than
 * being run through the STX formatter — dividing a USDCx amount by 1e6 and
 * labelling it "STX" is how `29000000` USDCx base units got reported as
 * "29 STX" (#613).
 *
 * @param amount - Raw amount string (microSTX, satoshis, or token base units)
 * @param asset - Token asset identifier
 * @param extra - Scheme-specific `extra` block from the accepts[] entry
 * @returns Formatted string like "0.000001 sBTC", "0.001 STX", or "29000000 USDCx (base units)"
 */
export function formatPaymentAmount(
  amount: string,
  asset: string,
  extra?: Record<string, unknown>
): string {
  const tokenType = detectTokenType(asset);
  if (tokenType === 'sBTC') {
    return formatSbtc(amount);
  }
  if (tokenType === 'unsupported') {
    // Decimals are unknown, so do not invent a scaled figure.
    return `${amount} ${resolveAssetSymbol(asset, extra)} (base units)`;
  }
  return formatStx(amount);
}

/**
 * Does `requested` name this accepts[] entry? Matches on the full asset
 * identifier or on the display symbol, both case-insensitively, so callers can
 * say "sBTC", "usdcx", or the full "SM3V....sbtc-token".
 */
function assetMatches(option: PaymentRequirementsV2, requested: string): boolean {
  const want = requested.trim().toLowerCase();
  if (!want) return false;
  if (option.asset.trim().toLowerCase() === want) return true;
  if (resolveAssetSymbol(option.asset, option.extra).toLowerCase() === want) return true;
  // "sbtc" should also match the full sbtc-token contract id, and "stx" the
  // native entry, without the caller needing the exact string.
  const tokenType = detectTokenType(option.asset);
  return tokenType !== 'unsupported' && tokenType.toLowerCase() === want;
}

/** One payment option, summarised for callers choosing between them. */
export interface PaymentOptionSummary {
  asset: string;
  symbol: string;
  amount: string;
  formatted: string;
  payTo: string;
  /** CAIP-2 network id, e.g. "stacks:1". */
  network: string;
  /** False when this client cannot build a transaction for the asset. */
  payable: boolean;
}

export function summarizePaymentOptions(
  accepts: PaymentRequirementsV2[]
): PaymentOptionSummary[] {
  return accepts.map((opt) => ({
    asset: opt.asset,
    symbol: resolveAssetSymbol(opt.asset, opt.extra),
    amount: opt.amount,
    formatted: formatPaymentAmount(opt.amount, opt.asset, opt.extra),
    payTo: opt.payTo,
    network: opt.network,
    payable: detectTokenType(opt.asset) !== 'unsupported',
  }));
}

/**
 * Choose which entry of `accepts[]` to pay.
 *
 * Previously this was hardcoded to the first Stacks-network entry, so on a
 * multi-asset endpoint the caller got whatever the server happened to list
 * first — USDCx on arc0btc — with no way to ask for anything else (#613).
 *
 * - `preferredAsset` set: that asset or an explicit error naming what IS on
 *   offer. Never silently substitutes a different asset than the one asked for.
 * - unset: the first entry this client can actually pay for, in the server's
 *   own preference order. Deliberately NOT balance-aware — auto-selecting by
 *   wallet contents would let a manifest reorder change which asset leaves the
 *   wallet without the caller ever naming it.
 */
export function selectPaymentOption(
  accepts: PaymentRequirementsV2[],
  preferredAsset?: string
): PaymentRequirementsV2 {
  const stacksOptions = accepts.filter((opt) => opt.network?.startsWith('stacks:'));
  if (stacksOptions.length === 0) {
    const networks = accepts.map((a) => a.network).join(', ') || 'none';
    throw new Error(
      `No compatible Stacks payment option found. Available networks: ${networks}`
    );
  }

  const describe = (opts: PaymentRequirementsV2[]) =>
    opts
      .map((o) => `${resolveAssetSymbol(o.asset, o.extra)} (${o.asset})`)
      .join(', ');

  if (preferredAsset) {
    const match = stacksOptions.find((opt) => assetMatches(opt, preferredAsset));
    if (!match) {
      throw new Error(
        `Endpoint does not accept "${preferredAsset}". Accepted assets: ${describe(stacksOptions)}.`
      );
    }
    if (detectTokenType(match.asset) === 'unsupported') {
      throw new Error(
        `Payment in ${resolveAssetSymbol(match.asset, match.extra)} (${match.asset}) is not supported — ` +
          `this client can only sign STX and sBTC payments. ` +
          `Accepted assets: ${describe(stacksOptions)}.`
      );
    }
    return match;
  }

  const payable = stacksOptions.find(
    (opt) => detectTokenType(opt.asset) !== 'unsupported'
  );
  if (!payable) {
    throw new Error(
      `No payable asset offered: this client can only sign STX and sBTC payments, ` +
        `but the endpoint accepts ${describe(stacksOptions)}.`
    );
  }
  return payable;
}

/**
 * The option the x402 interceptor would pay once the Stacks wallet is unlocked:
 * selectPaymentOption plus the interceptor's network check, made against the
 * configured network since there is no unlocked account yet. Throws why x402
 * could not pay it.
 */
export function selectX402OptionAfterUnlock(
  accepts: PaymentRequirementsV2[],
  preferredAsset?: string
): PaymentRequirementsV2 {
  const option = selectPaymentOption(accepts, preferredAsset);
  const paymentNetwork = getNetworkFromStacksChainId(option.network);
  if (paymentNetwork && paymentNetwork !== NETWORK) {
    throw new Error(
      `Network mismatch: endpoint requires ${paymentNetwork} but this server is configured for ${NETWORK}.`
    );
  }
  return option;
}
