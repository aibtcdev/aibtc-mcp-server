import {
  HttpPaymentStatusResponseSchema,
  type HttpPaymentStatusResponse,
} from "@aibtc/tx-schemas/http";
import type { TerminalReason } from "@aibtc/tx-schemas/core";
import { timedFetch } from "./http.js";

const IN_FLIGHT_STATUSES = new Set(["queued", "broadcasting", "mempool"]);
// sender_nonce_duplicate is not here: it rebuilds only when the relay marks it
// retryable:false, and waits otherwise (see classifyCanonicalPaymentStatus).
const SENDER_NONCE_REASONS = new Set([
  "sender_nonce_stale",
  "sender_nonce_gap",
]);
const BOUNDED_RETRY_REASONS = new Set([
  "queue_unavailable",
  "sponsor_failure",
  "internal_error",
  "broadcast_failure",
  "chain_abort",
]);

type UnknownRecord = Record<string, unknown>;
type HeaderValue = string | string[] | number | undefined | null;
type HeaderBag = Record<string, HeaderValue> | undefined;

export type CanonicalPaymentAction =
  | "poll_same_payment"
  | "success"
  | "rebuild_sender"
  | "wait_sender_pending"
  | "retry_bounded"
  | "stop_replaced"
  | "restart_payment"
  | "stop";

export interface CanonicalPaymentDecision {
  action: CanonicalPaymentAction;
  retryable: boolean;
  shouldReusePaymentId: boolean;
  shouldRebuild: boolean;
  shouldStopPollingOldPaymentId: boolean;
  summary: string;
}

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as UnknownRecord;
}

function extractCandidateRecord(value: unknown): UnknownRecord | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }

  if (
    typeof record.paymentId === "string" ||
    typeof record.status === "string" ||
    typeof record.paymentStatus === "string"
  ) {
    return {
      ...record,
      ...(typeof record.status !== "string" && typeof record.paymentStatus === "string"
        ? { status: record.paymentStatus }
        : {}),
    };
  }

  const inbox = asRecord(record.inbox);
  if (
    inbox &&
    (typeof inbox.paymentId === "string" ||
      typeof inbox.paymentStatus === "string" ||
      typeof inbox.checkStatusUrl === "string")
  ) {
    return {
      paymentId: inbox.paymentId,
      status: inbox.paymentStatus,
      checkStatusUrl:
        (typeof inbox.checkStatusUrl === "string" ? inbox.checkStatusUrl : undefined) ??
        (typeof record.checkStatusUrl === "string" ? record.checkStatusUrl : undefined),
      txid: record.txid,
    };
  }

  const x402 = asRecord(record.x402);
  if (x402 && (typeof x402.paymentId === "string" || typeof x402.status === "string")) {
    return x402;
  }

  return null;
}

function getHeaderValue(headers: HeaderBag, name: string): string | undefined {
  if (!headers) {
    return undefined;
  }

  const target = name.toLowerCase();
  for (const [headerName, rawValue] of Object.entries(headers)) {
    if (headerName.toLowerCase() !== target || rawValue === undefined || rawValue === null) {
      continue;
    }
    if (Array.isArray(rawValue)) {
      return rawValue.find((value) => typeof value === "string" && value.length > 0);
    }
    return String(rawValue);
  }

  return undefined;
}

export function normalizeCallerFacingStatus(
  status: unknown
): HttpPaymentStatusResponse["status"] | undefined {
  if (typeof status !== "string") {
    return undefined;
  }

  if (status === "pending" || status === "submitted" || status === "queued_with_warning") {
    return "queued";
  }

  const parsed = HttpPaymentStatusResponseSchema.shape.status.safeParse(status);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The status URL to poll, resolved against the endpoint. The endpoint chooses
 * this URL and this client then fetches it, so only https URLs, or URLs on
 * the endpoint's own origin, are followed: a plain http URL could aim the
 * request at a service on the user's machine or network.
 */
function normalizeCheckStatusUrl(checkStatusUrl: string | undefined, baseUrl?: string): string | undefined {
  if (!checkStatusUrl) {
    return undefined;
  }
  let url: URL;
  try {
    url = baseUrl ? new URL(checkStatusUrl, baseUrl) : new URL(checkStatusUrl);
  } catch {
    return undefined;
  }
  const sameOrigin = baseUrl !== undefined && url.origin === new URL(baseUrl).origin;
  if (url.protocol !== "https:" && !sameOrigin) {
    return undefined;
  }
  return url.toString();
}

export function extractCanonicalPaymentHints(options: {
  payload?: unknown;
  paymentId?: string;
  responseHeaders?: HeaderBag;
  baseUrl?: string;
}): {
  paymentId?: string;
  status?: HttpPaymentStatusResponse["status"];
  checkStatusUrl?: string;
  txid?: string;
} {
  const candidate = extractCandidateRecord(options.payload);
  const headerPaymentId = getHeaderValue(options.responseHeaders, "x-payment-id");
  const headerCheckStatusUrl = getHeaderValue(options.responseHeaders, "x-payment-check-url");
  const headerStatus = getHeaderValue(options.responseHeaders, "x-payment-status");

  return {
    paymentId:
      (typeof candidate?.paymentId === "string" ? candidate.paymentId : undefined) ??
      headerPaymentId ??
      options.paymentId,
    status:
      normalizeCallerFacingStatus(candidate?.status) ??
      normalizeCallerFacingStatus(headerStatus),
    checkStatusUrl: normalizeCheckStatusUrl(
      (typeof candidate?.checkStatusUrl === "string" ? candidate.checkStatusUrl : undefined) ??
        headerCheckStatusUrl,
      options.baseUrl
    ),
    txid: typeof candidate?.txid === "string" ? candidate.txid : undefined,
  };
}

function tryParsePaymentStatus(candidate: UnknownRecord): HttpPaymentStatusResponse | null {
  const result = HttpPaymentStatusResponseSchema.safeParse(candidate);
  return result.success ? result.data : null;
}

/** Poll a payment-status URL; on failure, `error` says why (network, HTTP status, body). */
async function fetchPaymentStatus(
  checkStatusUrl: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>
): Promise<{ status: HttpPaymentStatusResponse | null; error?: string }> {
  let response: Response;
  try {
    response = await fetchImpl(checkStatusUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    return { status: null, error: error instanceof Error ? error.message : String(error) };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    return {
      status: null,
      error: `HTTP ${response.status}, body is not JSON (${error instanceof Error ? error.message : String(error)})`,
    };
  }
  if (!response.ok) {
    return { status: null, error: `HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}` };
  }
  const parsed = HttpPaymentStatusResponseSchema.safeParse(body);
  return parsed.success
    ? { status: parsed.data }
    : { status: null, error: `response is not a payment status: ${JSON.stringify(body).slice(0, 300)}` };
}

export async function resolveCanonicalPaymentStatus(options: {
  payload?: unknown;
  paymentId?: string;
  responseHeaders?: HeaderBag;
  baseUrl?: string;
  fallbackCheckStatusUrl?: string;
  fetchImpl?: typeof fetch;
  onPoll?: (details: {
    paymentId?: string;
    checkStatusUrl: string;
    source: "canonical_hint" | "compat_fallback";
  }) => void;
  /** Called when polling the status URL fails, with the reason. */
  onPollError?: (details: { checkStatusUrl: string; error: string }) => void;
}): Promise<HttpPaymentStatusResponse | null> {
  const fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = options.fetchImpl ?? timedFetch;
  const directCandidate = extractCandidateRecord(options.payload);
  if (directCandidate) {
    const parsed = tryParsePaymentStatus({
      ...directCandidate,
      ...(typeof directCandidate.paymentId !== "string" && options.paymentId
        ? { paymentId: options.paymentId }
        : {}),
      ...(typeof directCandidate.checkStatusUrl === "string"
        ? {
            checkStatusUrl:
              normalizeCheckStatusUrl(directCandidate.checkStatusUrl, options.baseUrl) ??
              directCandidate.checkStatusUrl,
          }
        : {}),
    });
    if (parsed) {
      return parsed;
    }
  }

  const hints = extractCanonicalPaymentHints(options);

  const canonicalCheckStatusUrl = hints.checkStatusUrl;
  const compatFallbackCheckStatusUrl = canonicalCheckStatusUrl
    ? undefined
    : normalizeCheckStatusUrl(options.fallbackCheckStatusUrl, options.baseUrl);
  const checkStatusUrl = canonicalCheckStatusUrl ?? compatFallbackCheckStatusUrl;
  if (checkStatusUrl) {
    options.onPoll?.({
      paymentId: hints.paymentId,
      checkStatusUrl,
      source: canonicalCheckStatusUrl ? "canonical_hint" : "compat_fallback",
    });
    const polled = await fetchPaymentStatus(checkStatusUrl, fetchImpl);
    if (polled.status) {
      return polled.status;
    }
    if (polled.error) {
      options.onPollError?.({ checkStatusUrl, error: polled.error });
    }
  }

  if (hints.paymentId && hints.status) {
    const parsed = tryParsePaymentStatus({
      paymentId: hints.paymentId,
      status: hints.status,
      ...(hints.checkStatusUrl ? { checkStatusUrl: hints.checkStatusUrl } : {}),
      ...(hints.txid ? { txid: hints.txid } : {}),
    });
    if (parsed) {
      return parsed;
    }
  }

  return null;
}

export function classifyCanonicalPaymentStatus(
  status: HttpPaymentStatusResponse
): CanonicalPaymentDecision {
  if (IN_FLIGHT_STATUSES.has(status.status)) {
    return {
      action: "poll_same_payment",
      retryable: true,
      shouldReusePaymentId: true,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: false,
      summary: `Payment ${status.paymentId} is still ${status.status}. Keep polling the same paymentId; do not rebuild or sign a second payment.`,
    };
  }

  if (status.status === "confirmed") {
    return {
      action: "success",
      retryable: false,
      shouldReusePaymentId: false,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: false,
      summary: `Payment ${status.paymentId} is confirmed.`,
    };
  }

  // The relay terminalizes sender_nonce_duplicate with retryable:true when a tx at this sender nonce is still
  // pending and may be this same payment (x402-sponsor-relay src/queue-consumer.ts, "our own earlier send of this
  // one is unseen yet"). Signing a new payment then uses the next nonce, and both txs can confirm. Only the
  // retryable:false variants (the nonce went to another tx, or was used by a tx that aborted on chain) mean this
  // payment can no longer land. A missing retryable waits: the interceptor's sender hold
  // (x402-sender-hold.ts) releases as soon as the sender has nothing pending, so a wrong wait costs one check.
  if (status.status === "failed" && status.terminalReason === "sender_nonce_duplicate") {
    if (status.retryable === false) {
      return {
        action: "rebuild_sender",
        retryable: true,
        shouldReusePaymentId: false,
        shouldRebuild: true,
        shouldStopPollingOldPaymentId: false,
        summary: `Payment ${status.paymentId} failed with sender_nonce_duplicate and cannot land: its nonce was used by another transaction. Retry the request to sign a new payment.`,
      };
    }
    const howToCheck = status.txid
      ? `check whether txid ${status.txid} confirmed`
      : `check your account's recent transactions for this payment`;
    return {
      action: "wait_sender_pending",
      retryable: true,
      shouldReusePaymentId: false,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: false,
      summary: `Payment ${status.paymentId}: your account has a pending transaction at the same nonce, and it may be this payment. Do not retry yet: a new payment would be signed at the next nonce and both could confirm, paying twice. New x402 payments from this account are held until nothing is pending. Then ${howToCheck}; retry the request only if it did not.`,
    };
  }

  if (status.status === "failed" && status.terminalReason && SENDER_NONCE_REASONS.has(status.terminalReason)) {
    return {
      action: "rebuild_sender",
      retryable: true,
      shouldReusePaymentId: false,
      shouldRebuild: true,
      shouldStopPollingOldPaymentId: false,
      summary: `Payment ${status.paymentId} failed with sender-owned nonce reason ${status.terminalReason}. Rebuild and re-sign with a fresh sender nonce.`,
    };
  }

  if (status.status === "failed" && status.terminalReason && BOUNDED_RETRY_REASONS.has(status.terminalReason)) {
    return {
      action: "retry_bounded",
      retryable: status.retryable === true,
      shouldReusePaymentId: false,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: false,
      summary: `Payment ${status.paymentId} failed with relay/settlement reason ${status.terminalReason}. Use only bounded retry if the route allows it; otherwise stop.`,
    };
  }

  if (status.status === "replaced") {
    return {
      action: "stop_replaced",
      retryable: false,
      shouldReusePaymentId: false,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: true,
      summary: `Payment ${status.paymentId} was replaced${status.terminalReason ? ` (${status.terminalReason})` : ""}. Stop polling the old paymentId.`,
    };
  }

  if (status.status === "not_found") {
    return {
      action: "restart_payment",
      retryable: false,
      shouldReusePaymentId: false,
      shouldRebuild: false,
      shouldStopPollingOldPaymentId: true,
      summary: `Payment ${status.paymentId} is not_found${status.terminalReason ? ` (${status.terminalReason})` : ""}. Treat the old identity as gone or expired and restart only if the higher-level operation still wants to pay.`,
    };
  }

  const reason = status.terminalReason as TerminalReason | undefined;
  return {
    action: "stop",
    retryable: false,
    shouldReusePaymentId: false,
    shouldRebuild: false,
    shouldStopPollingOldPaymentId: status.status === "failed",
    summary: `Payment ${status.paymentId} reached terminal status ${status.status}${reason ? ` (${reason})` : ""}. Stop and decide next action explicitly.`,
  };
}

export function formatCanonicalPaymentStatus(status: HttpPaymentStatusResponse): string {
  const lines = [
    `paymentId: ${status.paymentId}`,
    `status: ${status.status}`,
  ];

  if (status.terminalReason) {
    lines.push(`terminalReason: ${status.terminalReason}`);
  }
  if (status.txid) {
    lines.push(`txid: ${status.txid}`);
  }
  if (status.checkStatusUrl) {
    lines.push(`checkStatusUrl: ${status.checkStatusUrl}`);
  }
  if (status.errorCode) {
    lines.push(`errorCode: ${status.errorCode}`);
  }
  if (status.error) {
    lines.push(`error: ${status.error}`);
  }
  if (status.retryable !== undefined) {
    lines.push(`retryable: ${status.retryable}`);
  }

  return lines.join("\n");
}
