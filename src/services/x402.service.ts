import axios, { type AxiosInstance, type AxiosRequestConfig } from "axios";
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
  X402_SENSITIVE_HEADERS,
  type PaymentRequirementsV2,
} from "../utils/x402-protocol.js";
import { generateWallet, getStxAddress } from "@stacks/wallet-sdk";
import { NETWORK, API_URL, getStacksNetwork, type Network } from "../config/networks.js";
import { getNetworkFromStacksChainId } from "../config/caip.js";
import type { Account } from "../transactions/builder.js";
import { getNextNonce } from "../transactions/builder.js";
import { recordNonceUsed } from "./nonce-tracker.js";
import { getWalletManager } from "./wallet-manager.js";
import { getSpendLimiter, type SpendReservation } from "./spend-limiter.js";
import { formatStx, formatSbtc } from "../utils/formatting.js";
import { getSbtcService } from "./sbtc.service.js";
import { getHiroApi } from "./hiro-api.js";
import { createHash } from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { InsufficientBalanceError } from "../utils/errors.js";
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
import { decode as decodeBolt11 } from "light-bolt11-decoder";
import { LightningProviderClosedError } from "./lightning/provider.js";

/**
 * Maximum Lightning invoice amount (in sats) the L402 interceptor will pay
 * without user confirmation. Overridable via the L402_MAX_SATS_PER_INVOICE env
 * var. Defaults to 10_000 sats (~$5 at $50k/BTC) — a malicious server can
 * return a BOLT-11 invoice for an arbitrary amount, so this cap bounds the
 * blast radius when the Lightning wallet is unlocked.
 *
 * If the env var is set to a non-numeric, non-finite, or non-positive value,
 * we log a warning to stderr and fall back to the default — `Number(undefined)`
 * is NaN, and `amountSats > NaN` is always false, which would silently disable
 * the cap and allow arbitrary-amount invoices through.
 */
const DEFAULT_L402_MAX_SATS = 10000;
function parseSatsCap(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(
      `[L402] Invalid ${envName}="${raw}", falling back to ${fallback}`
    );
    return fallback;
  }
  return parsed;
}
export const L402_MAX_SATS_PER_INVOICE = parseSatsCap(
  "L402_MAX_SATS_PER_INVOICE",
  DEFAULT_L402_MAX_SATS
);

/**
 * Decode the parts of an L402 BOLT-11 invoice this client acts on.
 * `amountSats` is 0 for an amountless invoice (which is never paid).
 * Throws when the invoice cannot be decoded.
 */
export function decodeL402Invoice(invoice: string): {
  amountSats: number;
  description?: string;
} {
  let decoded: ReturnType<typeof decodeBolt11>;
  try {
    decoded = decodeBolt11(invoice);
  } catch (decodeErr) {
    throw new Error(
      `BOLT-11 invoice could not be decoded: ${decodeErr instanceof Error ? decodeErr.message : String(decodeErr)}`
    );
  }
  // light-bolt11-decoder reports the amount in millisats as a string on the
  // "amount" section; amountless invoices have no (or a zero) amount section.
  const amountSection = decoded.sections.find(
    (s): s is { name: "amount"; letters: string; value: string } => s.name === "amount"
  );
  const amountMsat = amountSection?.value ? BigInt(amountSection.value) : 0n;
  const descriptionSection = decoded.sections.find((s) => s.name === "description");
  const description =
    descriptionSection && "value" in descriptionSection && typeof descriptionSection.value === "string"
      ? descriptionSection.value
      : undefined;
  // Round up: the cap, the spend meter and the quote must not under-count a
  // fractional-sat amount, and a sub-sat invoice is not "amountless".
  return {
    amountSats: Number((amountMsat + 999n) / 1000n),
    ...(description && { description }),
  };
}

/**
 * Per-payment caps for the Stacks x402 interceptor, mirroring the L402 cap
 * above: a malicious endpoint can demand an arbitrary amount in its 402
 * response and an autoApprove'd call would pay it, bounded only by wallet
 * balance. Known registry endpoints cost at most 0.02 STX / 100 sats, so the
 * defaults leave generous headroom. Overridable via env vars.
 */
const X402_MAX_USTX_PER_PAYMENT = parseSatsCap(
  "X402_MAX_USTX_PER_PAYMENT",
  1_000_000 // 1 STX
);
const X402_MAX_SATS_PER_PAYMENT = parseSatsCap(
  "X402_MAX_SATS_PER_PAYMENT",
  10_000
);

// Track payment attempts per client instance (auto-cleanup via WeakMap)
const paymentAttempts: WeakMap<AxiosInstance, number> = new WeakMap();

// Track 429 retry counts per client instance
const rateLimitRetries: WeakMap<AxiosInstance, number> = new WeakMap();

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
export const L402_INFLIGHT_WAIT_MS = 150_000;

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
 * Error thrown when an x402 endpoint returns 429 Too Many Requests and all retries are exhausted.
 */
export class X402RateLimitError extends Error {
  constructor(message: string, public readonly retryAfterSeconds: number) {
    super(message);
    this.name = "X402RateLimitError";
  }
}

/**
 * How long a completed x402 request suppresses an identical repeat.
 *
 * This was 60s, which is shorter than a realistic agent retry: an agent that
 * reports a failure to its operator and retries takes minutes, not seconds.
 * In the incident behind #630 the two payments landed 362s apart — 6x the old
 * window — so the guard never engaged and the endpoint was paid twice.
 *
 * The asymmetry favours a long window: a false dedup hit costs a wait (and
 * still returns the prior txid so the caller can verify), while a miss costs a
 * duplicate on-chain payment that cannot be reversed. Deliberate repeat
 * purchases of the same endpoint with the same params must wait it out or vary
 * a param; raise or lower via X402_DEDUP_TTL_SECONDS.
 */
export const X402_DEDUP_TTL_MS =
  parseSatsCap("X402_DEDUP_TTL_SECONDS", 900) * 1000; // 15 minutes

interface DedupEntry {
  txid: string;
  timestamp: number;
}
type PersistedDedup = Record<string, DedupEntry>;

// Transaction deduplication cache: {dedupKey -> {txid, timestamp}}
const dedupCache: Map<string, DedupEntry> = new Map();

/**
 * Where the dedup cache is persisted.
 *
 * Memory alone left the guard open to the same double-pay it exists to stop: an
 * MCP server restarts routinely (client reconnect, config change, crash), and a
 * restart inside the TTL window dropped every entry. An agent retrying after one
 * sailed past the guard and paid a second time — #630's outcome reached by a
 * different route.
 *
 * Keys are SHA-256 digests (see generateDedupKey) and values are chain txids, so
 * no request content reaches disk. The file is still written 0600 under a 0700
 * directory to match the wallet store.
 *
 * Caveat: entries are keyed by request, not by payer. Switching wallets and
 * repeating a request inside the window reports a hit for the other wallet's
 * payment. That is the asymmetry the TTL already takes — a false hit costs a
 * wait and still surfaces the prior txid to verify, while a miss costs an
 * irreversible duplicate payment.
 *
 * Override the location with X402_DEDUP_STATE_FILE.
 */
let dedupStateFile =
  process.env.X402_DEDUP_STATE_FILE ||
  path.join(os.homedir(), ".aibtc", "x402-dedup.json");

let dedupLoad: Promise<void> | null = null;
let dedupWriteLock: Promise<void> = Promise.resolve();

/**
 * Point the dedup cache at a different state file and drop what is in memory.
 *
 * Also the seam tests use to simulate a restart: re-pointing at the same file
 * clears memory and forces the next read to come off disk.
 */
export function setDedupStateFile(file: string): void {
  dedupStateFile = file;
  dedupLoad = null;
  dedupCache.clear();
}

function isFresh(entry: DedupEntry, now: number): boolean {
  return now - entry.timestamp <= X402_DEDUP_TTL_MS;
}

/** Read persisted entries. A missing file is the normal first-run case. */
async function readDedupState(): Promise<PersistedDedup> {
  let raw: string;
  try {
    raw = await fs.readFile(dedupStateFile, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(
        `[x402-dedup] Could not read ${dedupStateFile}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as PersistedDedup;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed;
  } catch {
    // A corrupt file must not brick every x402 call. Report it and continue
    // with the in-memory guard; the next write replaces the file.
    console.error(`[x402-dedup] Ignoring corrupt state at ${dedupStateFile}`);
    return {};
  }
}

/**
 * Load persisted entries into memory once per state file.
 *
 * Must be awaited before any dedup read: answering from a not-yet-loaded cache
 * would report "no prior payment" for one that is sitting on disk, which is the
 * exact miss this persistence closes.
 */
async function ensureDedupLoaded(): Promise<void> {
  if (!dedupLoad) {
    dedupLoad = (async () => {
      const persisted = await readDedupState();
      const now = Date.now();
      for (const [key, entry] of Object.entries(persisted)) {
        if (
          !entry ||
          typeof entry.txid !== "string" ||
          typeof entry.timestamp !== "number"
        ) {
          continue;
        }
        if (!isFresh(entry, now)) continue;
        // Anything recorded in this process is at least as fresh as disk.
        const existing = dedupCache.get(key);
        if (!existing || existing.timestamp < entry.timestamp) {
          dedupCache.set(key, entry);
        }
      }
    })();
  }
  return dedupLoad;
}

/**
 * Merge memory over disk and write atomically, dropping expired entries.
 *
 * Re-reads inside the lock so a second server instance sharing the file does not
 * lose the entries this one never saw. A failure here is logged rather than
 * thrown: the caller records *after* funds have already moved, so rejecting
 * would turn a recorded payment into a reported error while leaving the
 * in-memory guard intact.
 */
async function persistDedupCache(): Promise<void> {
  dedupWriteLock = dedupWriteLock
    .then(async () => {
      const onDisk = await readDedupState();
      const now = Date.now();
      const merged: PersistedDedup = {};
      for (const [key, entry] of Object.entries(onDisk)) {
        if (
          entry &&
          typeof entry.txid === "string" &&
          typeof entry.timestamp === "number" &&
          isFresh(entry, now)
        ) {
          merged[key] = entry;
        }
      }
      for (const [key, entry] of dedupCache) {
        if (!isFresh(entry, now)) continue;
        const existing = merged[key];
        if (!existing || existing.timestamp <= entry.timestamp) {
          merged[key] = entry;
        }
      }
      await fs.mkdir(path.dirname(dedupStateFile), {
        recursive: true,
        mode: 0o700,
      });
      // pid-suffixed so concurrent servers do not clobber each other's temp.
      const tmp = `${dedupStateFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(merged), { mode: 0o600 });
      await fs.rename(tmp, dedupStateFile);
    })
    .catch((err) => {
      console.error(
        `[x402-dedup] Could not persist ${dedupStateFile}: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  return dedupWriteLock;
}

// Cleanup expired dedup entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of dedupCache) {
    if (!isFresh(value, now)) {
      dedupCache.delete(key);
    }
  }
}, 300000).unref();

/**
 * Safe JSON transform - parses string responses without throwing
 */
function safeJsonTransform(data: unknown): unknown {
  if (typeof data !== "string") {
    return data;
  }
  const trimmed = data.trim();
  if (!trimmed) {
    return data;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return data;
  }
}

/**
 * Create a plain axios instance with JSON parsing for both success and error responses.
 * Used as the base for both payment-wrapped clients and probe requests.
 * Timeout is 120 seconds to accommodate sBTC contract-call settlements which can take 60+ seconds.
 */
function createBaseAxiosInstance(baseURL?: string): AxiosInstance {
  const instance = axios.create({
    baseURL,
    timeout: 120000,
    transformResponse: [safeJsonTransform],
    sensitiveHeaders: X402_SENSITIVE_HEADERS,
  });

  // Ensure error response bodies (especially 402 payloads) are also parsed as JSON
  instance.interceptors.response.use(
    (response) => response,
    (error) => {
      if (error?.response?.data) {
        error.response.data = safeJsonTransform(error.response.data);
      }
      return Promise.reject(error);
    }
  );

  // Handle 429 Too Many Requests with Retry-After header parsing and exponential backoff.
  // Max 2 retries with minimum delays [2s, 5s]. If Retry-After exceeds the cap (30s),
  // skip retries and immediately surface the error so interactive calls aren't blocked.
  // Runs before payment interceptors (response interceptors are FIFO) so payment flows
  // benefit automatically.
  const MAX_RETRY_DELAYS_MS = [2000, 5000];
  const MAX_RETRY_AFTER_CAP_S = 30;
  instance.interceptors.response.use(
    (response) => {
      // Reset retry counter on success so later 429s get the full retry budget
      rateLimitRetries.delete(instance);
      return response;
    },
    async (error) => {
      if (error?.response?.status !== 429) {
        return Promise.reject(error);
      }

      // Never retry 429s once a payment has been attempted on this instance.
      // Without this guard, a spiral forms: the 429 retry re-enters the full
      // interceptor chain, triggers a new 402 → payment → 429 → retry loop
      // that fires onBeforePayment repeatedly and drains the rate-limit budget.
      if (paymentAttempts.get(instance)) {
        return Promise.reject(error);
      }

      const retries = rateLimitRetries.get(instance) ?? 0;

      // Parse Retry-After header; default to 0 when absent so the backoff delay governs
      const parsed = parseInt(error.response.headers?.["retry-after"] ?? "", 10);
      const retryAfterSeconds = isNaN(parsed) ? 0 : parsed;

      // If the server says to wait longer than our cap, don't block — fail immediately
      if (retryAfterSeconds > MAX_RETRY_AFTER_CAP_S) {
        return Promise.reject(
          new X402RateLimitError(
            `x402 endpoint rate limit exceeded. Server requested ${retryAfterSeconds}s wait (exceeds ${MAX_RETRY_AFTER_CAP_S}s cap). ` +
              `Retry after ${retryAfterSeconds}s.`,
            retryAfterSeconds
          )
        );
      }

      if (retries >= MAX_RETRY_DELAYS_MS.length) {
        const reportSeconds = retryAfterSeconds > 0 ? retryAfterSeconds : 10;
        return Promise.reject(
          new X402RateLimitError(
            `x402 endpoint rate limit exceeded. All retries exhausted. ` +
              `Retry after ${reportSeconds}s.`,
            reportSeconds
          )
        );
      }

      rateLimitRetries.set(instance, retries + 1);

      const delay = Math.max(retryAfterSeconds * 1000, MAX_RETRY_DELAYS_MS[retries]);
      await new Promise((resolve) => setTimeout(resolve, delay));

      return instance.request(error.config);
    }
  );

  return instance;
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
        const reservation = await getSpendLimiter().reserve([{ unit: "sats", amount: BigInt(amountSats) }], l402Addr);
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
            `Payment retry limit exceeded (max 1 attempt). The endpoint returned 402 again after payment, and no canonical payment status was available.${settleDetails}`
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
          await options.onBeforePayment({
            amount: selectedOption.amount,
            asset: selectedOption.asset,
            recipient: selectedOption.payTo,
            network: paymentNetwork ?? acct.network,
            account: acct,
            sponsored,
          });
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
 * Create a plain axios client without payment interceptor.
 * Used for known-free endpoints where 402 responses should fail, not auto-pay.
 */
export function createPlainClient(baseUrl?: string): AxiosInstance {
  return createBaseAxiosInstance(baseUrl);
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
function selectX402OptionAfterUnlock(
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

/**
 * Generate a stable deduplication key for a request
 */
export function generateDedupKey(
  method: string,
  url: string,
  params?: Record<string, string>,
  data?: Record<string, unknown>
): string {
  const payload = JSON.stringify({ method, url, params, data });
  return createHash('sha256').update(payload).digest('hex');
}

/**
 * Check if a request was recently processed (within X402_DEDUP_TTL_MS).
 *
 * Loads persisted entries first so a payment broadcast before a server restart
 * still suppresses the retry that follows it.
 *
 * @returns txid if duplicate found, null otherwise
 */
export async function checkDedupCache(key: string): Promise<string | null> {
  await ensureDedupLoaded();
  const cached = dedupCache.get(key);
  if (!cached) {
    return null;
  }
  const now = Date.now();
  if (!isFresh(cached, now)) {
    dedupCache.delete(key);
    return null;
  }
  return cached.txid;
}

/**
 * Record a transaction in the dedup cache and persist it.
 *
 * Awaits the write so the entry survives a crash immediately after a payment —
 * the window where losing it costs a duplicate payment.
 */
export async function recordTransaction(key: string, txid: string): Promise<void> {
  await ensureDedupLoaded();
  dedupCache.set(key, { txid, timestamp: Date.now() });
  await persistDedupCache();
}

/**
 * Check if account has sufficient balance to pay for x402 endpoint.
 * @throws InsufficientBalanceError if balance is too low
 */
export async function checkSufficientBalance(
  account: Account,
  amount: string,
  asset: string,
  sponsored = false
): Promise<void> {
  const tokenType = detectTokenType(asset);
  const requiredAmount = BigInt(amount);

  if (tokenType === 'unsupported') {
    // No balance rail for third-party tokens. Refuse rather than falling
    // through to the STX check, which would validate the wrong asset (#613).
    throw new Error(
      `Cannot validate balance for asset ${asset}: this client only supports STX and sBTC payments.`
    );
  }

  if (tokenType === 'sBTC') {
    const sbtcService = getSbtcService(account.network);
    const balanceInfo = await sbtcService.getBalance(account.address);
    const balance = BigInt(balanceInfo.balance);

    if (balance < requiredAmount) {
      const shortfall = requiredAmount - balance;
      throw new InsufficientBalanceError(
        `Insufficient sBTC balance: need ${formatSbtc(amount)}, have ${formatSbtc(balanceInfo.balance)} (shortfall: ${formatSbtc(shortfall.toString())}). ` +
        `Deposit more sBTC via the bridge at https://bridge.stx.eco or use a different wallet.`,
        'sBTC',
        balanceInfo.balance,
        amount,
        shortfall.toString()
      );
    }

    // sBTC transfers are contract calls that also require STX for gas fees,
    // unless the transaction is sponsored (relay pays gas; fee: 0n).
    if (!sponsored) {
      const hiroApiForSbtc = getHiroApi(account.network);
      const stxInfoForSbtc = await hiroApiForSbtc.getStxBalance(account.address);
      const stxBalanceForSbtc = BigInt(stxInfoForSbtc.balance);
      // Same clamped fee the interceptor actually sets on the sBTC contract
      // call — so this check is exact, not a high-priority over-estimate.
      const estimatedSbtcFee = await resolveDefaultFee(account.network, "sbtc_transfer");

      if (stxBalanceForSbtc < estimatedSbtcFee) {
        const stxShortfall = estimatedSbtcFee - stxBalanceForSbtc;
        throw new InsufficientBalanceError(
          `Insufficient STX balance to cover sBTC transfer fee: need ${formatStx(estimatedSbtcFee.toString())} estimated fee, ` +
          `have ${formatStx(stxInfoForSbtc.balance)} (shortfall: ${formatStx(stxShortfall.toString())}). ` +
          `Deposit more STX or use a different wallet.`,
          'STX',
          stxInfoForSbtc.balance,
          estimatedSbtcFee.toString(),
          stxShortfall.toString()
        );
      }
    }

    return;
  }

  // STX: include estimated fee in the required amount
  const hiroApi = getHiroApi(account.network);
  const balanceInfo = await hiroApi.getStxBalance(account.address);
  const balance = BigInt(balanceInfo.balance);

  let totalRequired = requiredAmount;
  if (!sponsored) {
    // Same clamped fee the interceptor sets on the STX transfer.
    const estimatedFee = await resolveDefaultFee(account.network, "token_transfer");
    totalRequired = requiredAmount + estimatedFee;
  }

  if (balance >= totalRequired) return;

  const shortfall = totalRequired - balance;
  throw new InsufficientBalanceError(
    `Insufficient STX balance: need ${formatStx(totalRequired.toString())} (${formatStx(amount)} payment${!sponsored ? ` + estimated fee` : ''}), ` +
    `have ${formatStx(balanceInfo.balance)} (shortfall: ${formatStx(shortfall.toString())}). ` +
    `Deposit more STX or use a different wallet.`,
    'STX',
    balanceInfo.balance,
    totalRequired.toString(),
    shortfall.toString()
  );
}

export { NETWORK, API_URL };
