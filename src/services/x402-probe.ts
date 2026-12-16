/**
 * Probe an endpoint without paying: report whether it is free, or what x402 /
 * L402 payment it asks for.
 */
import { decodePaymentRequired, X402_HEADERS } from "../utils/x402-protocol.js";
import { NETWORK } from "../config/networks.js";
import { getNetworkFromStacksChainId } from "../config/caip.js";
import { getWalletManager } from "./wallet-manager.js";
import { parseL402Challenge } from "../utils/l402-protocol.js";
import { L402_MAX_SATS_PER_INVOICE, decodeL402Invoice } from "./x402-limits.js";
import { createBaseAxiosInstance } from "./x402-http.js";
import { resolveAssetSymbol, formatPaymentAmount, summarizePaymentOptions, selectPaymentOption, type PaymentOptionSummary, selectX402OptionAfterUnlock } from "./x402-payment-options.js";

/**
 * Probe result types
 */
export type ProbeResultFree = {
  type: 'free';
  data: unknown;
};

export type ProbeResultPaymentRequired = {
  type: 'payment_required';
  amount: string;
  asset: string;
  /** Display symbol for `asset` (e.g. "USDCx"), when derivable. */
  symbol?: string;
  recipient: string;
  network: string;
  endpoint: string;
  /** Every asset the endpoint accepts, so the caller can pick another. */
  accepts?: PaymentOptionSummary[];
  resource?: {
    url: string;
    description?: string;
    mimeType?: string;
  };
  maxTimeoutSeconds?: number;
  /** Present when the endpoint also accepts L402 (Lightning). */
  l402?: L402Quote;
  /** The endpoint sent an L402 challenge that could not be read (why). */
  l402Unavailable?: string;
};

/** Price of an L402 (Lightning) challenge, decoded from its BOLT-11 invoice. */
export type L402Quote = {
  amountSats: number;
  description?: string;
  /** The interceptor refuses invoices above this (L402_MAX_SATS_PER_INVOICE). */
  maxSatsPerInvoice: number;
};

export type ProbeResultL402Required = {
  type: 'l402_required';
  endpoint: string;
  /** The endpoint also offers x402 on Stacks: unlocking the Stacks wallet makes the interceptor pay that instead. */
  stacksUnlockSwitchesRail?: boolean;
  /** What the x402 payment would be after the Stacks wallet is unlocked. */
  x402Alternative?: { amount: string; asset: string; formatted: string };
  /** Why x402 could not pay it, when the Stacks wallet is unlocked. */
  x402Unavailable?: string;
} & L402Quote;

export type ProbeResult = ProbeResultFree | ProbeResultPaymentRequired | ProbeResultL402Required;

/** Decode an L402 `WWW-Authenticate` header into a quote, or undefined if there is none. */
function quoteL402(headers: Record<string, string> | undefined): L402Quote | undefined {
  const wwwAuth = headers?.["www-authenticate"] ?? headers?.["WWW-Authenticate"];
  const challenge = parseL402Challenge(typeof wwwAuth === "string" ? wwwAuth : null);
  if (!challenge) return undefined;
  const { amountSats, description } = decodeL402Invoice(challenge.invoice);
  return {
    amountSats,
    ...(description && { description }),
    maxSatsPerInvoice: L402_MAX_SATS_PER_INVOICE,
  };
}

/**
 * Probe an endpoint without payment interceptor
 * Returns either free response data or payment requirements
 */
export async function probeEndpoint(options: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  params?: Record<string, string>;
  data?: Record<string, unknown>;
  /** Asset to quote (identifier or symbol). Defaults to the first payable entry. */
  asset?: string;
}): Promise<ProbeResult> {
  const { method, url, params, data, asset: preferredAsset } = options;
  const axiosInstance = createBaseAxiosInstance();

  try {
    const response = await axiosInstance.request({ method, url, params, data });

    // 200 response - free endpoint
    return {
      type: 'free',
      data: response.data,
    };
  } catch (error) {
    const axiosError = error as { response?: { status?: number; data?: unknown; headers?: Record<string, string> } };

    // 402 Payment Required - parse payment info
    if (axiosError.response?.status === 402) {
      // The L402 quote is optional when the endpoint also takes x402, so an
      // undecodable invoice only fails an L402-only endpoint (below).
      let l402: L402Quote | undefined;
      let l402Error: unknown;
      try {
        l402 = quoteL402(axiosError.response.headers);
      } catch (err) {
        l402Error = err;
      }

      // Try to parse v2 payment-required header first
      const headerValue = axiosError.response.headers?.[X402_HEADERS.PAYMENT_REQUIRED];
      const paymentRequired = decodePaymentRequired(headerValue);

      // If v2 header is successfully parsed, use it
      if (paymentRequired?.accepts?.length) {
        // Mirrors the interceptor: it takes x402 only with a Stacks option AND
        // the Stacks wallet unlocked; otherwise it pays the L402 invoice. Quote
        // the rail that will actually be paid.
        const hasStacksOption = paymentRequired.accepts.some((opt) => opt.network?.startsWith('stacks:'));
        const x402Wins = hasStacksOption && getWalletManager().isUnlocked();
        // Stacks locked: the interceptor takes the L402 path, so an unreadable
        // challenge makes the endpoint unpayable now. Don't quote x402.
        if (!x402Wins && l402Error) {
          const reason = l402Error instanceof Error ? l402Error.message : String(l402Error);
          throw new Error(
            hasStacksOption
              ? `${reason} With the Stacks wallet locked this endpoint is paid over L402; unlock the Stacks wallet to pay its x402 option instead.`
              : `${reason} None of its x402 options is on Stacks, so it can only be paid over L402, and its invoice cannot be read.`
          );
        }
        if (l402 && !x402Wins) {
          // With a payable Stacks option, unlocking the Stacks wallet switches
          // the payment to x402: say what that would cost.
          let x402Alternative: ProbeResultL402Required['x402Alternative'];
          let x402Unavailable: string | undefined;
          if (hasStacksOption) {
            try {
              const opt = selectX402OptionAfterUnlock(paymentRequired.accepts, preferredAsset);
              x402Alternative = {
                amount: opt.amount,
                asset: opt.asset,
                formatted: formatPaymentAmount(opt.amount, opt.asset, opt.extra),
              };
            } catch (selectError) {
              // Unlocking the Stacks wallet would send this to x402, which
              // cannot pay it: report why rather than quote an alternative.
              x402Unavailable = selectError instanceof Error ? selectError.message : String(selectError);
            }
          }
          return {
            type: 'l402_required',
            endpoint: url,
            ...l402,
            ...(hasStacksOption && { stacksUnlockSwitchesRail: true }),
            ...(x402Alternative && { x402Alternative }),
            ...(x402Unavailable && { x402Unavailable }),
          };
        }

        // Pick the requested asset, or the first one we can actually pay —
        // NOT blindly accepts[0], which quoted USDCx to sBTC-only wallets (#613).
        // Any L402 challenge was settled above (x402 wins here), so a selection
        // error is final.
        const acceptedPayment = selectPaymentOption(paymentRequired.accepts, preferredAsset);

        // Convert CAIP-2 network identifier to human-readable format
        const network = getNetworkFromStacksChainId(acceptedPayment.network) ?? NETWORK;

        return {
          type: 'payment_required',
          amount: acceptedPayment.amount,
          asset: acceptedPayment.asset,
          symbol: resolveAssetSymbol(acceptedPayment.asset, acceptedPayment.extra),
          recipient: acceptedPayment.payTo,
          network,
          endpoint: url,
          resource: paymentRequired.resource,
          maxTimeoutSeconds: acceptedPayment.maxTimeoutSeconds,
          accepts: summarizePaymentOptions(paymentRequired.accepts),
          ...(l402 && { l402 }),
          ...(l402Error !== undefined && {
            l402Unavailable: l402Error instanceof Error ? l402Error.message : String(l402Error),
          }),
        };
      }

      // Fall back to v1 body parsing. L402 servers often answer 402 with a
      // text or empty body, so don't assume the body is an object.
      const body = axiosError.response.data;
      const paymentData = (body && typeof body === 'object' ? body : {}) as {
        amount?: string;
        asset?: string;
        recipient?: string;
        network?: string;
      };

      if (!paymentData.amount || !paymentData.asset || !paymentData.recipient || !paymentData.network) {
        // No x402 terms at all: an L402-only endpoint is paid over Lightning.
        if (l402Error) throw l402Error;
        if (l402) {
          return { type: 'l402_required', endpoint: url, ...l402 };
        }
        const headerDebug = headerValue !== undefined && headerValue !== null
          ? `present (length=${String(headerValue).length})`
          : 'missing';
        throw new Error(
          `Invalid 402 response from ${url}: missing payment fields in both v2 header and v1 body. ` +
          `v2 header: ${headerDebug}; v1 body keys: ${Object.keys(paymentData as object).join(', ') || 'none'}`
        );
      }

      // This client signs x402 only from the v2 header, so the interceptor
      // pays a v1 endpoint that also sends an L402 challenge over Lightning:
      // quote what will actually be paid.
      if (l402Error) throw l402Error;
      if (l402) {
        return { type: 'l402_required', endpoint: url, ...l402 };
      }

      return {
        type: 'payment_required',
        amount: paymentData.amount,
        asset: paymentData.asset,
        recipient: paymentData.recipient,
        network: paymentData.network,
        endpoint: url,
      };
    }

    // Other errors - propagate
    if (axiosError.response) {
      throw new Error(
        `HTTP ${axiosError.response.status} from ${url}: ${JSON.stringify(axiosError.response.data)}`
      );
    }

    throw error;
  }
}
