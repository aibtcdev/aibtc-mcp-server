import { DEFAULT_MAX_FEE_SATS } from "./lightning/provider.js";
import { type AxiosInstance, type AxiosRequestConfig } from "axios";
import {
  makeSTXTokenTransfer,
  makeContractCall,
  uintCV,
  principalCV,
  noneCV,
  someCV,
  bufferCVFromString,
  Pc,
  PostConditionMode,
} from "@stacks/transactions";
import {
  decodePaymentRequired,
  decodePaymentResponse,
  encodePaymentPayload,
  generatePaymentId,
  buildPaymentIdentifierExtension,
  X402_HEADERS,
  type PaymentRequirementsV2,
} from "../utils/x402-protocol.js";
import { generateWallet, getStxAddress } from "@stacks/wallet-sdk";
import { NETWORK, API_URL, getStacksNetwork, type Network } from "../config/networks.js";
import { getNetworkFromStacksChainId } from "../config/caip.js";
import type { Account } from "../transactions/builder.js";
import { getNextNonce } from "../transactions/builder.js";
import { recordNonceUsed } from "./nonce-tracker.js";
import { getWalletManager } from "./wallet-manager.js";
import { getSpendLimiter, SpendLimitError, type SpendReservation } from "./spend-limiter.js";
import { getHiroApi } from "./hiro-api.js";
import { getContracts, parseContractId } from "../config/contracts.js";
import { resolveDefaultFee } from "../utils/fee.js";
import {
  classifyCanonicalPaymentStatus,
  formatCanonicalPaymentStatus,
  resolveCanonicalPaymentStatus,
} from "../utils/x402-payment-state.js";
import { extractPaymentIdFromPaymentSignature } from "../utils/x402-recovery.js";
import { assertNoSenderHold, recordSenderHold } from "../utils/x402-sender-hold.js";
import {
  emitCanonicalPaymentDecisionLogs,
  emitCanonicalPaymentPollLogs,
  emitPaymentLog,
} from "../utils/x402-payment-logging.js";
import {
  parseL402Challenge,
  buildL402AuthHeader,
  getCachedL402Auth,
  cacheL402Auth,
  invalidateL402Auth,
} from "../utils/l402-protocol.js";
import { getLightningManager } from "./lightning-manager.js";
import { LightningProviderClosedError } from "./lightning/provider.js";
import { L402_MAX_SATS_PER_INVOICE, decodeL402Invoice, X402_MAX_USTX_PER_PAYMENT, X402_MAX_SATS_PER_PAYMENT } from "./x402-limits.js";
import { createBaseAxiosInstance, paymentAttempts } from "./x402-http.js";
import { detectTokenType, isSponsoredRequirement, paymentIdMemo, resolveAssetSymbol, selectPaymentOption, selectX402OptionAfterUnlock } from "./x402-payment-options.js";

// Track L402 payment attempts per {client, request URL} so a retry limit for
// endpoint A doesn't bleed into endpoint B. A single WeakMap<AxiosInstance,
// Map<string, number>> is sufficient because the per-instance map is garbage
// collected with the axios client.
const l402Attempts: WeakMap<AxiosInstance, Map<string, number>> = new WeakMap();

/**
 * How an L402 payment in progress ended, as seen by an identical call that
 * waited for it: `paid` (credential cached), `unknown` (payInvoice threw, the
 * invoice may have routed) or `unpaid` (provably nothing was sent).
 */
type L402InFlightOutcome = "paid" | "unknown" | "unpaid";

/**
 * An L402 payment in progress. `payment` settles with how the payment ended;
 * `done` once the payer's own retry with the new credential has finished too,
 * so a waiter cannot spend a single-use credential before the call that paid.
 */
interface L402InFlight {
  payment: Promise<L402InFlightOutcome>;
  done: Promise<void>;
}

// L402 payments in progress, by `{method}:{url}` (the credential cache key).
// An identical call waits for it: it reuses the credential when it was paid,
// and does not pay when the outcome is unknown.
const l402PaymentsInFlight: Map<string, L402InFlight> = new Map();

/**
 * How long an identical call waits for another call's L402 payment
 * (spend-limit reservation + payInvoice, which has no timeout of its own)
 * before giving up without paying. The payer's paid retry after it is not
 * timed here: axios bounds it.
 */
export const L402_INFLIGHT_WAIT_MS = 55_000;

/** Wait for an in-flight L402 payment, or report "timeout" at the deadline. */
async function waitForL402Payment(
  paying: Promise<L402InFlightOutcome>
): Promise<L402InFlightOutcome | "timeout"> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), L402_INFLIGHT_WAIT_MS);
    // Only ends the wait early; must not hold the event loop open.
    timer.unref?.();
  });
  try {
    return await Promise.race([paying, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The Authorization header the cached L402 credential for `{method}:{url}` would send. */
function cachedL402Header(method: string, url: string): string | null {
  const cached = getCachedL402Auth(method, url);
  return cached ? buildL402AuthHeader(cached.macaroon, cached.preimage) : null;
}

/**
 * Drop the cached L402 credential if it is still the one `sent` carried: a
 * concurrent call may have cached a newer one meanwhile, which stays.
 */
function dropCachedL402Auth(method: string, url: string, sent: unknown): void {
  if (typeof sent === "string" && cachedL402Header(method, url) === sent) {
    invalidateL402Auth(method, url);
  }
}

/**
 * Look up the per-URL L402 attempt count for a client instance.
 */
function getL402AttemptCount(instance: AxiosInstance, key: string): number {
  return l402Attempts.get(instance)?.get(key) ?? 0;
}

/**
 * Increment the per-URL L402 attempt count for a client instance.
 */
function incrementL402AttemptCount(
  instance: AxiosInstance,
  key: string
): number {
  let map = l402Attempts.get(instance);
  if (!map) {
    map = new Map();
    l402Attempts.set(instance, map);
  }
  const next = (map.get(key) ?? 0) + 1;
  map.set(key, next);
  return next;
}

/**
 * Clear the per-URL L402 attempt count for a client instance on successful
 * response, so a later retry (e.g. from an expired cache entry) gets a fresh
 * budget.
 */
function clearL402AttemptCount(instance: AxiosInstance, key: string): void {
  const map = l402Attempts.get(instance);
  if (!map) return;
  map.delete(key);
}

/**
 * Convert mnemonic to account
 */
export async function mnemonicToAccount(
  mnemonic: string,
  network: Network
): Promise<Account> {
  const wallet = await generateWallet({
    secretKey: mnemonic,
    password: "",
  });

  const account = wallet.accounts[0];
  const address = getStxAddress(account, network);

  return {
    address,
    privateKey: account.stxPrivateKey,
    network,
  };
}

/**
 * Payment requirements passed to the onBeforePayment callback.
 * Includes the account so callers can validate balance without a redundant getAccount() call.
 */
export interface PaymentRequirements {
  amount: string;
  asset: string;
  recipient: string;
  network: string;
  account: Account;
  /** True when the endpoint advertised `extra.feePayer` or `extra.sponsored` — the relay pays the STX fee. */
  sponsored: boolean;
  /** The selected payment requirement from the 402 `accepts` list. */
  accepted?: PaymentRequirementsV2;
}

/**
 * Who pays STX gas for the payment the interceptor signed. Sponsored: fee 0,
 * the endpoint's relay pays at settlement. Self-paid: the sender's own fee.
 */
export interface X402PaymentGas {
  sponsored: boolean;
  feeUstx: string;
}

declare module "axios" {
  interface AxiosRequestConfig {
    /** Set by the x402 interceptor on the paid retry; read with getPaymentGas. */
    x402PaymentGas?: X402PaymentGas;
    /** Set by the L402 interceptor on its retry; read with getL402Payment. */
    l402Payment?: L402PaymentInfo;
    /**
     * Internal: the L402 Authorization this request reused and the server
     * answered with 402. The request does not reuse it again.
     */
    l402RejectedAuth?: string;
  }
}

export interface L402PaymentInfo {
  /** Invoice amount paid, in sats (0 when a cached macaroon was reused). */
  amountSats: number;
  /** Lightning routing fees paid, in sats. */
  feesPaidSats: number;
  /** True when a cached macaroon from an earlier payment was reused. */
  reusedCachedCredential: boolean;
  /** The server rejected the paid credential and it was dropped: an identical call pays again. */
  credentialDropped?: boolean;
  /** payInvoice threw: the invoice may or may not have been paid. */
  outcomeUnknown?: boolean;
}

/**
 * Read the L402 payment the interceptor attached to a request's config
 * (`response.config` on success, `error.config` on failure). Undefined when
 * the request did not go through the L402 rail.
 */
export function getL402Payment(config: AxiosRequestConfig | undefined): L402PaymentInfo | undefined {
  return config?.l402Payment;
}

/**
 * Read the gas decision the interceptor attached to a paid request's config
 * (`response.config` on success, `error.config` on failure). Undefined when
 * no payment was signed.
 */
export function getPaymentGas(config: AxiosRequestConfig | undefined): X402PaymentGas | undefined {
  return config?.x402PaymentGas;
}

/**
 * Options for createApiClient
 */
export interface CreateApiClientOptions {
  /**
   * Optional callback invoked after a 402 is received and payment requirements are
   * parsed, but BEFORE the transaction is signed/broadcast. Throwing from this
   * callback aborts the payment (e.g. insufficient balance check).
   */
  onBeforePayment?: (requirements: PaymentRequirements) => Promise<void>;
  toolName?: string;
  /**
   * Which asset to pay with when the endpoint offers several — an asset
   * identifier ("SM3V....sbtc-token") or a symbol ("sBTC", "STX", "USDCx").
   * Unset means the first entry this client can pay for.
   */
  asset?: string;
}

/**
 * Build a canonical absolute URL for a request so that the L402 attempt
 * counter and macaroon cache are keyed by the actual endpoint, not the
 * relative path. Without this, two `createApiClient(differentBaseURL)`
 * instances both 402-ing on `/foo` would collide on the same cache entry.
 *
 * `URL` constructor would be cleaner but throws on inputs that aren't valid
 * absolute URLs — paths like `/foo` are exactly the case we need to handle,
 * so a forgiving string concat is the right shape here.
 */
function canonicalUrl(config: {
  baseURL?: string;
  url?: string;
}): string {
  const url = config.url ?? "";
  const baseURL = config.baseURL ?? "";
  if (!baseURL || /^https?:\/\//i.test(url)) {
    return url;
  }
  if (baseURL.endsWith("/") && url.startsWith("/")) {
    return baseURL + url.slice(1);
  }
  if (!baseURL.endsWith("/") && !url.startsWith("/")) {
    return baseURL + "/" + url;
  }
  return baseURL + url;
}

/**
 * Resolve the canonical request URL from an axios config, returning an empty
 * string when the config or url is missing. Wrapper around `canonicalUrl`
 * for the common axios-config shape.
 */
function canonicalRequestUrl(config: unknown): string {
  if (!config || typeof config !== "object") return "";
  const c = config as { baseURL?: string; url?: string };
  return canonicalUrl({ baseURL: c.baseURL, url: c.url });
}

/**
 * Create an API client with x402 payment interceptor.
 * Creates a fresh client instance per call with max-1-payment-attempt guard.
 */
/** Carries a failure of the paid retry past the payment handler's own catch. */
class X402RetryError extends Error {
  constructor(readonly cause: unknown) {
    super("x402 paid request failed");
  }
}

/** Carries a failure of the caller's onBeforePayment hook past the wrapper catch. */
class X402BeforePaymentError extends Error {
  constructor(readonly cause: unknown) {
    super("x402 before-payment check failed");
  }
}

/**
 * Whether a failed paid retry consumed its payment nonce. x402 endpoints can
 * settle the payment before their handler answers, so an error status alone
 * proves nothing: a txid in the payment status, the `payment-response` header
 * or the body's `transaction` means it went out. Only a 4xx with none of these
 * counts as never broadcast; anything else (timeout, network error, 5xx) is
 * treated as sent.
 */
function paymentNonceOutcome(error: unknown): { spent: boolean; txid?: string } {
  type ErrResponse = { status?: number; headers?: Record<string, unknown>; data?: unknown };
  const err = error as {
    response?: ErrResponse;
    x402RetryResponse?: ErrResponse;
    x402PaymentStatus?: { status?: string; txid?: string };
  };
  const status = err?.x402PaymentStatus;
  if (status?.txid) return { spent: true, txid: status.txid };

  const response = err?.response ?? err?.x402RetryResponse;
  const header = response?.headers?.[X402_HEADERS.PAYMENT_RESPONSE];
  const settledTxid =
    decodePaymentResponse(typeof header === "string" ? header : undefined)?.transaction ||
    (response?.data as { transaction?: unknown } | undefined)?.transaction;
  if (typeof settledTxid === "string" && settledTxid !== "") {
    return { spent: true, txid: settledTxid };
  }

  if (status) return { spent: status.status !== "failed" };
  const httpStatus = response?.status;
  if (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500) {
    return { spent: false };
  }
  return { spent: true };
}

/**
 * Record a sent payment's nonce. Bookkeeping only: a failure is logged and
 * never replaces the endpoint's response or error (as advancePendingNonce).
 */
async function recordPaymentNonce(address: string, nonce: bigint, txid: string): Promise<void> {
  try {
    await recordNonceUsed(address, Number(nonce), txid);
  } catch (err) {
    console.error(`[nonce] Failed to record x402 payment nonce ${nonce} for ${address}:`, err);
  }
}

export async function createApiClient(baseUrl?: string, options?: CreateApiClientOptions): Promise<AxiosInstance> {
  const url = baseUrl || API_URL;
  const toolName = options?.toolName ?? "createApiClient";

  // Account is lazy-loaded on first 402 so free endpoints work without a wallet.
  let account: Account | null = null;
  const ensureAccount = async (): Promise<Account> => {
    if (!account) {
      account = await getAccount();
    }
    return account;
  };

  const axiosInstance = createBaseAxiosInstance(url);

  // L402 rail interceptor (registered before the x402 chain so it can inspect
  // the raw 402 response). Preference rule:
  //   - If the response advertises a Stacks x402 payment-required header AND a
  //     Stacks wallet is unlocked, pass through and let the x402 chain handle
  //     it (x402-stacks is preferred).
  //   - Otherwise, if the response advertises an L402 challenge AND an LN
  //     wallet is unlocked, pay the invoice and retry with the L402
  //     Authorization header.
  //   - Otherwise, pass through (the x402 chain will reject if it can't pay).
  axiosInstance.interceptors.response.use(
    (response) => {
      // Reset the per-URL L402 attempt counter on any success so the next
      // unrelated 402 on the same client gets a full retry budget.
      const method = (response.config?.method ?? "get").toUpperCase();
      const canonical = canonicalRequestUrl(response.config);
      if (canonical) {
        clearL402AttemptCount(axiosInstance, `${method}:${canonical}`);
      }
      return response;
    },
    async (error) => {
      if (error.response?.status !== 402) {
        return Promise.reject(error);
      }

      // A 402 on a request that already carried an L402 credential it paid
      // for: settle it here, before any rail or provider check. Otherwise a
      // wallet_unlock or lock mid-request could hand it to the x402 chain
      // (paying twice) or lose the report of the invoice already paid.
      //
      // A 402 on a reused credential (cached, or shared by an identical call)
      // is the server asking for a fresh payment (expired, revoked or
      // single-use credential): drop the credential and handle this 402 like
      // any other below, so the call pays at most this one invoice.
      const sentL402 = error.config?.l402Payment as L402PaymentInfo | undefined;
      if (sentL402) {
        const method = (error.config?.method ?? "get").toUpperCase();
        const sentAuth = error.config.headers?.["Authorization"];
        dropCachedL402Auth(method, canonicalRequestUrl(error.config), sentAuth);
        if (!sentL402.reusedCachedCredential) {
          sentL402.credentialDropped = true;
          // Keep the request config (it carries l402Payment); not `response`,
          // which the x402 interceptor below would treat as a new 402.
          return Promise.reject(
            Object.assign(
              new Error("L402 retry limit exceeded (max 1 attempt). Server returned 402 again after preimage was submitted."),
              { config: error.config }
            )
          );
        }
        delete error.config.l402Payment;
        delete error.config.headers["Authorization"];
        if (typeof sentAuth === "string") error.config.l402RejectedAuth = sentAuth;
      }

      // Check for an L402 challenge FIRST. If there isn't one, there is
      // nothing for this interceptor to do — pass through to the x402
      // chain without touching the wallet manager. This keeps tests that
      // mock only the x402-stacks surface area from tripping over
      // wallet-manager methods they didn't stub.
      const wwwAuth =
        error.response?.headers?.["www-authenticate"] ??
        error.response?.headers?.["WWW-Authenticate"];
      const challenge = parseL402Challenge(
        typeof wwwAuth === "string" ? wwwAuth : null
      );
      if (!challenge) {
        // No L402 header — nothing we can do, pass through.
        return Promise.reject(error);
      }

      // This request already carried an x402 payment: paying the L402
      // invoice too would pay twice for one request. The x402 chain reports
      // the outcome of the payment it sent.
      if (error.config?.headers?.[X402_HEADERS.PAYMENT_SIGNATURE]) {
        return Promise.reject(error);
      }

      // We have an L402 challenge. Decide whether x402-stacks is a
      // preferred rail for this response — only now do we need to touch
      // the wallet manager.
      const x402HeaderValue = error.response?.headers?.[X402_HEADERS.PAYMENT_REQUIRED];
      const x402PaymentRequired = decodePaymentRequired(x402HeaderValue);
      const hasStacksOption = !!x402PaymentRequired?.accepts?.some(
        (opt) => opt.network?.startsWith("stacks:")
      );
      const stacksWalletUnlocked = getWalletManager().isUnlocked();

      if (hasStacksOption && stacksWalletUnlocked) {
        // Let the x402 interceptor chain handle it.
        return Promise.reject(error);
      }

      const lnProvider = getLightningManager().getProvider();
      if (!lnProvider) {
        // Unlocking the Stacks wallet would switch this endpoint to its x402
        // rail (that interceptor runs after this one), so say so instead of
        // sending the agent into a rail change it did not ask for.
        let railSwitchNote = "";
        if (hasStacksOption && !stacksWalletUnlocked && x402PaymentRequired) {
          try {
            const opt = selectX402OptionAfterUnlock(x402PaymentRequired.accepts, options?.asset);
            railSwitchNote = ` This endpoint also accepts Stacks x402: wallet_unlock would pay it over x402 (${resolveAssetSymbol(opt.asset, opt.extra)}) instead of Lightning.`;
          } catch (selectError) {
            const reason = selectError instanceof Error ? selectError.message : String(selectError);
            railSwitchNote = ` This endpoint also lists a Stacks x402 option, so after wallet_unlock it is sent to x402, which cannot pay it: ${reason} Use lightning_unlock to pay it over Lightning.`;
          }
        }
        return Promise.reject(
          new Error(
            "L402 payment required but the Lightning wallet is not unlocked. " +
              (NETWORK !== "mainnet"
                ? "Lightning (L402) is mainnet-only."
                : getWalletManager().isUnlocked()
                  ? "Run lightning_unlock (lightning_status shows why it is locked)."
                  : "Run wallet_unlock (it unlocks a Lightning wallet derived from it), or lightning_unlock.") +
              railSwitchNote
          )
        );
      }

      const method = (error.config?.method ?? "get").toUpperCase();
      const canonicalUrlKey = canonicalRequestUrl(error.config);
      const attemptKey = `${method}:${canonicalUrlKey}`;

      // An identical call may be paying this endpoint right now: wait for its
      // payment and its paid retry to settle. Paid: reuse the credential it
      // cached (below). Unknown: the invoice may have routed, so do not pay a
      // second one. Unpaid: nothing was sent; go on as if there had been no
      // other call. No await separates the end of this wait from registering
      // our own payment further down, so two calls cannot both miss each other.
      const inFlightKey = `${method}:${canonicalUrlKey}`;
      let waitedOn: L402InFlightOutcome | "timeout" | undefined;
      for (let other = l402PaymentsInFlight.get(inFlightKey); other; other = l402PaymentsInFlight.get(inFlightKey)) {
        waitedOn = await waitForL402Payment(other.payment);
        if (waitedOn !== "timeout") await other.done;
        if (waitedOn === "timeout") {
          return Promise.reject(
            new Error(
              "An identical L402 call to this endpoint is still paying an invoice, so this call did not pay a second one. " +
                "Check lightning_status and retry once it has finished."
            )
          );
        }
      }
      if (waitedOn === "unknown") {
        return Promise.reject(
          new Error(
            "An identical L402 call to this endpoint was paying an invoice and its outcome is unknown, " +
              "so this call did not pay a second one. Check lightning_status before retrying."
          )
        );
      }

      // Reuse the cached macaroon+preimage without paying, unless it is the one
      // the server just answered with 402 (above). A 401 or 403 on it drops it
      // and fails the call without paying: those codes carry no payment
      // request, and may be about the request rather than the credential.
      const cachedAuth = cachedL402Header(method, canonicalUrlKey);
      if (cachedAuth && cachedAuth !== error.config?.l402RejectedAuth) {
        const originalRequest = error.config;
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers["Authorization"] = cachedAuth;
        originalRequest.l402Payment = { amountSats: 0, feesPaidSats: 0, reusedCachedCredential: true };
        return axiosInstance.request(originalRequest).catch((retryErr) => {
          const status = retryErr?.response?.status;
          if (status === 401 || status === 403) {
            dropCachedL402Auth(method, canonicalUrlKey, cachedAuth);
          }
          return Promise.reject(retryErr);
        });
      }

      // Guard against L402 payment loops on one client — counted per URL so
      // paying endpoint A doesn't poison endpoint B, and only for payments
      // (a reused credential is not one).
      const attempts = getL402AttemptCount(axiosInstance, attemptKey);
      if (attempts >= 1) {
        // (A request that carried an L402 credential was settled above.)
        return Promise.reject(
          new Error(
            "L402 retry limit exceeded (max 1 attempt). Server returned 402 again after preimage was submitted."
          )
        );
      }
      incrementL402AttemptCount(axiosInstance, attemptKey);

      // Validate the invoice amount BEFORE paying. A malicious server can
      // issue a BOLT-11 invoice for an arbitrary amount; Spark's maxFeeSats
      // only caps routing fees, not the payable amount itself.
      let amountSats: number;
      try {
        amountSats = decodeL402Invoice(challenge.invoice).amountSats;
      } catch (decodeErr) {
        return Promise.reject(decodeErr);
      }
      if (amountSats === 0) {
        return Promise.reject(
          new Error(
            "L402 invoice has no amount; refusing to pay amountless invoices for safety."
          )
        );
      }
      if (amountSats > L402_MAX_SATS_PER_INVOICE) {
        return Promise.reject(
          new Error(
            `L402 invoice amount (${amountSats} sats) exceeds the configured cap ` +
              `of ${L402_MAX_SATS_PER_INVOICE} sats (L402_MAX_SATS_PER_INVOICE). ` +
              `Refusing to pay.`
          )
        );
      }

      // Cumulative spending limit (sats ledger) — bounds a drain-by-loop of
      // sub-cap L402 invoices. Keyed by the wallet's Stacks address so all sats
      // spends (BTC L1, sBTC, L402) share one ledger, or the __lightning__
      // bucket when the STX wallet is locked (as lightning_pay_invoice does).
      // Kept even if the payment throws: that does not prove it did not route.
      //
      // Registered synchronously after the wait above (see there). Settled once
      // the payment and our own paid retry have finished, so the credential is
      // used here before an identical call can reuse it (a single-use one
      // would otherwise be spent by the waiter, failing the call that paid).
      let outcome: L402InFlightOutcome = "unpaid";
      let settlePayment!: (value: L402InFlightOutcome) => void;
      let settleDone!: () => void;
      const inFlight: L402InFlight = {
        payment: new Promise<L402InFlightOutcome>((resolve) => {
          settlePayment = resolve;
        }),
        done: new Promise<void>((resolve) => {
          settleDone = resolve;
        }),
      };
      l402PaymentsInFlight.set(inFlightKey, inFlight);
      try {
        const l402Addr = getWalletManager().getActiveAccount()?.address ?? "__lightning__";
        const reservation = await getSpendLimiter().reserve(
          [{ unit: "sats", amount: BigInt(amountSats) + BigInt(DEFAULT_MAX_FEE_SATS) }],
          l402Addr
        );
        // reserve() can wait on a lease: pay with the session open now, not the one read before.
        const payProvider = getLightningManager().getProvider();
        if (!payProvider) {
          await getSpendLimiter().release(reservation);
          return Promise.reject(new Error("The Lightning wallet was locked before the L402 invoice was paid; nothing was sent."));
        }

        // Pay the Lightning invoice.
        let payment: { preimage: string; feesPaid: number };
        try {
          payment = await payProvider.payInvoice(challenge.invoice);
        } catch (payErr) {
          const message = `L402 payment failed: ${payErr instanceof Error ? payErr.message : String(payErr)}`;
          // Refused before sending (wallet locked meanwhile): provably unspent.
          if (payErr instanceof LightningProviderClosedError) {
            await getSpendLimiter().release(reservation);
            return Promise.reject(new Error(message));
          }
          // Otherwise it may have routed: carry that to the caller so it warns
          // and blocks an identical retry.
          outcome = "unknown";
          settlePayment(outcome);
          return Promise.reject(
            Object.assign(new Error(message), {
              config: {
                ...error.config,
                l402Payment: { amountSats, feesPaidSats: 0, reusedCachedCredential: false, outcomeUnknown: true },
              },
            })
          );
        }

        cacheL402Auth(method, canonicalUrlKey, challenge.macaroon, payment.preimage);
        outcome = "paid";
        settlePayment(outcome);

        const paidAuth = buildL402AuthHeader(challenge.macaroon, payment.preimage);
        const originalRequest = error.config;
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers["Authorization"] = paidAuth;
        originalRequest.l402Payment = {
          amountSats,
          feesPaidSats: payment.feesPaid,
          reusedCachedCredential: false,
        };
        // If the freshly paid retry is itself rejected with 401 / 402 / 403
        // (macaroon caveat violation, IP binding, expired auth, ...), the
        // credential just cached is dead: drop it so later calls pay again
        // instead of looping on it. (A 402 is settled at the top of this
        // interceptor, which drops it the same way.)
        return await axiosInstance.request(originalRequest).catch((retryErr) => {
          const status = retryErr?.response?.status;
          if (status === 401 || status === 403) {
            dropCachedL402Auth(method, canonicalUrlKey, paidAuth);
            if (retryErr?.config?.l402Payment) retryErr.config.l402Payment.credentialDropped = true;
          }
          return Promise.reject(retryErr);
        });
      } finally {
        if (l402PaymentsInFlight.get(inFlightKey) === inFlight) {
          l402PaymentsInFlight.delete(inFlightKey);
        }
        settlePayment(outcome); // no-op when already settled above
        settleDone();
      }
    }
  );

  // Interceptor 1 (FIFO): max-1-payment-attempt guard.
  // On the first 402, increments the counter and re-rejects so Interceptor 2 can handle it.
  // On a second 402 (would-be retry loop), rejects with a user-facing error.
  axiosInstance.interceptors.response.use(
    (response) => response,
    async (error) => {
      // Only intercept 402 payment errors
      if (error.response?.status !== 402) {
        return Promise.reject(error);
      }

      // Check attempt counter
      const attempts = paymentAttempts.get(axiosInstance) || 0;

      if (attempts >= 1) {
        const paymentSignature = error.config?.headers?.[X402_HEADERS.PAYMENT_SIGNATURE];
        const paymentId = typeof paymentSignature === "string"
          ? extractPaymentIdFromPaymentSignature(paymentSignature)
          : null;
        let compatShimUsed = false;
        let statusPollError: string | undefined;
        const canonicalStatus = await resolveCanonicalPaymentStatus({
          payload: error.response?.data,
          paymentId: paymentId ?? undefined,
          responseHeaders: error.response?.headers,
          baseUrl: url,
          onPoll: ({ paymentId: polledPaymentId, checkStatusUrl, source }) => {
            compatShimUsed = emitCanonicalPaymentPollLogs({
              tool: toolName,
              paymentId: polledPaymentId ?? paymentId,
              checkStatusUrl,
              source,
            });
          },
          onPollError: ({ checkStatusUrl, error: pollError }) => {
            statusPollError = `polling ${checkStatusUrl} failed: ${pollError}`;
          },
        });

        let retryError: Error;
        if (canonicalStatus) {
          const decision = classifyCanonicalPaymentStatus(canonicalStatus);
          if (decision.action === "wait_sender_pending") {
            // A payment was signed to get here, so the account is loaded.
            const acct = await ensureAccount();
            recordSenderHold(acct.address, {
              paymentId: canonicalStatus.paymentId,
              txid: canonicalStatus.txid,
            });
          }
          emitCanonicalPaymentDecisionLogs({
            tool: toolName,
            status: canonicalStatus,
            decision,
            compatShimUsed,
          });
          retryError = new Error(
            `Payment retry limit exceeded (max 1 attempt).\n` +
              `${decision.summary}\n` +
              `${formatCanonicalPaymentStatus(canonicalStatus)}`
          );
          (retryError as any).x402PaymentStatus = canonicalStatus;
          (retryError as any).x402PaymentDecision = decision;
        } else {
          const settleDetails = error.response?.data
            ? ` Settlement response: ${JSON.stringify(error.response.data)}`
            : "";
          retryError = new Error(
            `Payment retry limit exceeded (max 1 attempt). The endpoint returned 402 again after payment, and no canonical payment status was available` +
              (statusPollError ? ` (${statusPollError})` : "") +
              `.${settleDetails}`
          );
        }

        (retryError as any).config = error.config;
        (retryError as any).x402RetryResponse = error.response;
        return Promise.reject(retryError);
      }

      // Increment counter and pass through to the native payment interceptor
      paymentAttempts.set(axiosInstance, attempts + 1);
      return Promise.reject(error);
    }
  );

  // Interceptor 2 (FIFO): native x402 payment handler.
  // Decodes payment requirements, builds a sponsored signed transaction, encodes the
  // PaymentPayloadV2 into the payment-signature header, and retries the original request.
  axiosInstance.interceptors.response.use(
    (response) => response,
    async (error) => {
      if (error.response?.status !== 402) {
        return Promise.reject(error);
      }

      // Booked before signing; given back if the payment fails before the
      // signed transaction is handed to the endpoint.
      let reservation: SpendReservation | undefined;
      try {
        // Decode payment requirements from header
        const headerValue = error.response?.headers?.[X402_HEADERS.PAYMENT_REQUIRED];
        const paymentRequired = decodePaymentRequired(headerValue);

        if (!paymentRequired || !paymentRequired.accepts || paymentRequired.accepts.length === 0) {
          return Promise.reject(
            new Error("Invalid x402 402 response: missing or empty payment-required header")
          );
        }

        // Select the payment option: the caller's requested asset, else the
        // first entry this client can actually sign for. Throws with the list
        // of accepted assets rather than falling back to a different one.
        let selectedOption: PaymentRequirementsV2;
        try {
          selectedOption = selectPaymentOption(paymentRequired.accepts, options?.asset);
        } catch (selectionError) {
          return Promise.reject(selectionError);
        }

        // Guaranteed non-'unsupported' by selectPaymentOption, so the branch
        // below can never route a third-party token into the native-STX path.
        const tokenType = detectTokenType(selectedOption.asset) as 'STX' | 'sBTC';
        const amount = BigInt(selectedOption.amount);
        const isSbtc = tokenType === "sBTC";
        const cap = isSbtc ? X402_MAX_SATS_PER_PAYMENT : X402_MAX_USTX_PER_PAYMENT;
        const unit = isSbtc ? "sats" : "uSTX";
        if (amount > BigInt(Math.floor(cap))) {
          return Promise.reject(
            new Error(
              `x402 payment of ${amount} ${unit} exceeds the per-payment cap of ${cap} ${unit}. ` +
              `If this cost is expected, raise the cap via the ` +
              `${isSbtc ? "X402_MAX_SATS_PER_PAYMENT" : "X402_MAX_USTX_PER_PAYMENT"} env var.`
            )
          );
        }

        // Lazy-load account on first 402 — free endpoints never reach here
        const acct = await ensureAccount();

        // Verify the payment network matches our configured network
        const paymentNetwork = getNetworkFromStacksChainId(selectedOption.network);
        if (paymentNetwork && paymentNetwork !== acct.network) {
          return Promise.reject(
            new Error(
              `Network mismatch: endpoint requires ${paymentNetwork} but wallet is configured for ${acct.network}. ` +
              `Switch to a ${paymentNetwork} wallet or use a ${acct.network} endpoint.`
            )
          );
        }

        // Refuse while an earlier payment from this account may still land
        // (sender_nonce_duplicate, #757): a new one would take the next nonce.
        await assertNoSenderHold(acct.address, getHiroApi(acct.network));

        // The endpoint offers gas sponsorship: sign with `sponsored: true, fee: 0`
        // and its relay co-signs and pays the STX fee at settlement.
        const sponsored = isSponsoredRequirement(selectedOption.extra);

        // Invoke pre-payment callback (e.g. balance check) before signing/broadcasting.
        // If the callback throws, the payment is aborted and the error propagates to the caller.
        if (options?.onBeforePayment) {
          try {
            await options.onBeforePayment({
              amount: selectedOption.amount,
              asset: selectedOption.asset,
              recipient: selectedOption.payTo,
              network: paymentNetwork ?? acct.network,
              account: acct,
              sponsored,
              accepted: selectedOption,
            });
          } catch (beforeError) {
            throw new X402BeforePaymentError(beforeError);
          }
        }

        // Clamped fee — do NOT let @stacks auto-estimate, since Hiro's
        // contract_call tiers are polluted by outliers (observed >2000 STX).
        // The sbtc_transfer clamp caps it at 0.003 STX.
        const fee = sponsored
          ? 0n
          : await resolveDefaultFee(acct.network, isSbtc ? "sbtc_transfer" : "token_transfer");

        // Cumulative spending limit: the per-payment cap above bounds a single
        // 402, but a malicious endpoint can loop sub-cap payments. This blocks
        // once the session/day total would be exceeded. A self-paying sender
        // pays the fee, so it is booked in ustx alongside the amount.
        reservation = await getSpendLimiter().reserve(
          [
            { unit: isSbtc ? "sats" : "ustx", amount },
            ...(sponsored ? [] : [{ unit: "ustx" as const, amount: fee }]),
          ],
          acct.address
        );

        // Build the signed transaction. Self-paid: the sender pays its own STX
        // gas and the facilitator verifies and broadcasts it. Sponsored: the
        // sponsor slot is left empty for the endpoint's relay to fill.
        const networkName = getStacksNetwork(acct.network);

        const memo = paymentIdMemo(selectedOption.extra);

        // Take the nonce from the local tracker, like every other builder path.
        // Leaving it unset made makeContractCall / makeSTXTokenTransfer fetch the
        // raw chain nonce, ignoring reservations made by other builders, so an
        // x402 payment could reuse a nonce and be rejected with
        // sender_nonce_duplicate.
        const nonce = await getNextNonce(acct.address, acct.network);

        let transaction;
        if (tokenType === "sBTC") {
          const contracts = getContracts(acct.network);
          const { address: contractAddress, name: contractName } = parseContractId(
            contracts.SBTC_TOKEN
          );

          transaction = await makeContractCall({
            contractAddress,
            contractName,
            functionName: "transfer",
            functionArgs: [
              uintCV(amount),
              principalCV(acct.address),
              principalCV(selectedOption.payTo),
              memo ? someCV(bufferCVFromString(memo)) : noneCV(),
            ],
            senderKey: acct.privateKey,
            network: networkName,
            // The payment amount is known at build time, so pin it: a
            // compromised token contract must not be able to pull more.
            postConditionMode: PostConditionMode.Deny,
            postConditions: [
              Pc.principal(acct.address)
                .willSendEq(amount)
                .ft(contracts.SBTC_TOKEN as `${string}.${string}`, "sbtc-token"),
            ],
            fee,
            nonce,
            sponsored,
          });
        } else {
          transaction = await makeSTXTokenTransfer({
            recipient: selectedOption.payTo,
            amount,
            senderKey: acct.privateKey,
            network: networkName,
            memo: memo ?? "",
            fee,
            nonce,
            sponsored,
          });
        }

        const txHex = "0x" + transaction.serialize();

        // Generate a stable idempotency key for this logical request.
        // The relay uses it to deduplicate retries without requiring tx hex variation.
        const paymentId = generatePaymentId();

        // Encode PaymentPayloadV2 into payment-signature header
        const encodedPayload = encodePaymentPayload({
          x402Version: 2,
          resource: paymentRequired.resource,
          accepted: selectedOption,
          payload: { transaction: txHex },
          extensions: buildPaymentIdentifierExtension(paymentId),
        });
        emitPaymentLog("payment.accepted", {
          tool: toolName,
          paymentId,
          action: "payment_submitted",
          compatShimUsed: false,
        });

        // The signed payment tx is handed to the facilitator from here on, so
        // the booked spend stands.
        reservation = undefined;

        // Retry the original request with the payment header
        const originalRequest = error.config;
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers[X402_HEADERS.PAYMENT_SIGNATURE] = encodedPayload;
        originalRequest.x402PaymentGas = { sponsored, feeUstx: fee.toString() };

        // Once the signed payment is sent, its nonce counts as used, the same
        // rule the spend limiter follows: it is recorded on success and on any
        // failure (timeout, network error, 5xx) except an explicit rejection,
        // which proves the facilitator never broadcast it. A sponsored tx's
        // txid changes when the relay co-signs, so only the settlement's txid
        // is recorded for it.
        const signedTxid = sponsored ? "" : transaction.txid();
        let response;
        try {
          response = await axiosInstance.request(originalRequest);
        } catch (retryError) {
          const outcome = paymentNonceOutcome(retryError);
          if (outcome.spent) {
            await recordPaymentNonce(acct.address, nonce, outcome.txid ?? signedTxid);
          }
          throw new X402RetryError(retryError);
        }
        const settlement = decodePaymentResponse(
          response.headers?.[X402_HEADERS.PAYMENT_RESPONSE]
        );
        await recordPaymentNonce(acct.address, nonce, settlement?.transaction || signedTxid);
        return response;
      } catch (paymentError) {
        // A failure of the paid request itself surfaces unchanged.
        if (paymentError instanceof X402RetryError) return Promise.reject(paymentError.cause);
        if (reservation) await getSpendLimiter().release(reservation);
        if (paymentError instanceof X402BeforePaymentError) return Promise.reject(paymentError.cause);
        if (paymentError instanceof SpendLimitError) return Promise.reject(paymentError);
        return Promise.reject(
          new Error(
            `x402 payment failed: ${paymentError instanceof Error ? paymentError.message : String(paymentError)}`
          )
        );
      }
    }
  );

  return axiosInstance;
}

/**
 * Get wallet address - checks managed wallet first, then env mnemonic
 */
export async function getWalletAddress(): Promise<string> {
  const account = await getAccount();
  return account.address;
}

/**
 * Get account - checks managed wallet first, then env mnemonic
 */
export async function getAccount(): Promise<Account> {
  // Check managed wallet session first
  const walletManager = getWalletManager();
  const sessionAccount = walletManager.getActiveAccount();

  if (sessionAccount) {
    return sessionAccount;
  }

  // Fall back to environment mnemonic
  const mnemonic = process.env.CLIENT_MNEMONIC || "";
  if (!mnemonic) {
    throw new Error(
      "No wallet available. Either unlock a managed wallet (wallet_unlock) " +
        "or set CLIENT_MNEMONIC environment variable."
    );
  }
  return mnemonicToAccount(mnemonic, NETWORK);
}

export { NETWORK, API_URL };
export { L402_MAX_SATS_PER_INVOICE, decodeL402Invoice } from "./x402-limits.js";
export { X402RateLimitError, createPlainClient } from "./x402-http.js";
export { X402_DEDUP_TTL_MS, setDedupStateFile, generateDedupKey, checkDedupCache, recordTransaction } from "./x402-dedup.js";
export { detectTokenType, isSponsoredRequirement, paymentIdMemo, resolveAssetSymbol, formatPaymentAmount, summarizePaymentOptions, selectPaymentOption, type PaymentTokenType, type PaymentOptionSummary } from "./x402-payment-options.js";
export { probeEndpoint, type ProbeResult, type ProbeResultFree, type ProbeResultPaymentRequired, type ProbeResultL402Required, type L402Quote } from "./x402-probe.js";
export { checkSufficientBalance } from "./x402-balance.js";
