/**
 * Xverse API client (https://docs.xverse.app/api) for Bitcoin Runes reads.
 *
 * Hiro shut down its Runes API on 2026-03-09 and pointed users here. Every
 * Xverse endpoint needs one of:
 * - an API key (`XVERSE_API_KEY`, sent as `x-api-key`), or
 * - a Machine Payments Protocol (MPP) Lightning payment: the server answers
 *   402 with `WWW-Authenticate: Payment ... method="lightning"` and a BOLT-11
 *   invoice; the client pays it and retries with
 *   `Authorization: Payment <base64url credential>` carrying the preimage.
 *   https://mpp.dev/payment-methods/lightning
 *
 * With no key, the unlocked Lightning wallet pays (mainnet only). Each
 * payment is booked on the sats spend ledger before it is sent, like L402.
 */

import { decodeL402Invoice } from "./x402.service.js";
import { getLightningManager } from "./lightning-manager.js";
import { LightningProviderClosedError } from "./lightning/provider.js";
import { getSpendLimiter } from "./spend-limiter.js";
import { getWalletManager } from "./wallet-manager.js";
import type { Network } from "../config/networks.js";
import { timedFetch } from "../utils/http.js";

export const XVERSE_API_URL = "https://api.secretkeylabs.io";

/** Xverse prices every call at 1 sat; refuse an invoice above this. */
export const XVERSE_MAX_SATS_PER_CALL = 10;
/** Routing-fee cap for one MPP payment. */
export const XVERSE_MAX_FEE_SATS = 10;

/** Parsed `WWW-Authenticate: Payment ...` challenge (all params kept for the echo). */
export interface MppChallenge {
  params: Record<string, string>;
  invoice: string;
}

const isTokenChar = (c: string): boolean =>
  (c >= "A" && c <= "Z") || (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
const isSpace = (c: string): boolean => c === " " || c === "\t" || c === "\r" || c === "\n";

/** Parse the `name=value` and `name="quoted value"` auth-params of a challenge (RFC 9110 §11.2). */
function parseAuthParams(input: string): Record<string, string> {
  const params: Record<string, string> = {};
  let i = 0;
  const n = input.length;
  while (i < n) {
    while (i < n && (isSpace(input[i]) || input[i] === ",")) i++;
    const nameStart = i;
    while (i < n && isTokenChar(input[i])) i++;
    const name = input.slice(nameStart, i);
    while (i < n && isSpace(input[i])) i++;
    // A token without "=" is the next challenge's scheme: its params are not ours.
    if (name && input[i] !== "=") break;
    if (!name) {
      while (i < n && input[i] !== ",") i++;
      continue;
    }
    i++;
    while (i < n && isSpace(input[i])) i++;
    let value = "";
    if (input[i] === '"') {
      i++;
      while (i < n && input[i] !== '"') {
        if (input[i] === "\\" && i + 1 < n) i++;
        value += input[i];
        i++;
      }
      i++;
    } else {
      const valueStart = i;
      while (i < n && !isSpace(input[i]) && input[i] !== ",") i++;
      value = input.slice(valueStart, i);
    }
    params[name.toLowerCase()] = value;
  }
  return params;
}

/**
 * Parse an MPP `Payment` challenge for the Lightning charge intent.
 * Returns null when the header is not one.
 */
export function parseMppLightningChallenge(header: string | null | undefined): MppChallenge | null {
  if (!header) return null;
  const trimmed = header.trimStart();
  const scheme = "payment";
  if (trimmed.slice(0, scheme.length).toLowerCase() !== scheme) return null;
  const rest = trimmed.slice(scheme.length);
  if (rest.length === 0 || (rest[0] !== " " && rest[0] !== "\t")) return null;
  const params = parseAuthParams(rest);
  if (params.method !== "lightning" || params.intent !== "charge" || !params.id || !params.request) {
    return null;
  }
  let request: { methodDetails?: { invoice?: unknown } };
  try {
    request = JSON.parse(Buffer.from(params.request, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const invoice = request.methodDetails?.invoice;
  if (typeof invoice !== "string" || !invoice) return null;
  return { params, invoice };
}

/**
 * How the echoed `opaque` param is written in the credential.
 * - "object": base64url-decoded to its JSON object. Xverse's server accepts
 *   only this form today (checked live 2026-12-08: the raw string gets
 *   "Malformed Credential: Invalid base64url or JSON"); mppx calls it the
 *   legacy shape older mppx versions emitted.
 * - "string": the raw base64url string, as the spec and current mppx send it.
 */
export type OpaqueForm = "object" | "string";

/** `opaque` as its JSON object, or null when it is not base64url JSON (then it is echoed as is). */
function decodeOpaque(opaque: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(opaque, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Build the `Authorization: Payment` credential: every challenge param echoed
 * (the server binds the challenge id to them), plus the preimage.
 */
export function buildMppCredential(
  challenge: MppChallenge,
  preimage: string,
  opaqueForm: OpaqueForm = "object"
): string {
  const echoed: Record<string, unknown> = { ...challenge.params };
  if (opaqueForm === "object" && challenge.params.opaque !== undefined) {
    const decoded = decodeOpaque(challenge.params.opaque);
    if (decoded) echoed.opaque = decoded;
  }
  const credential = { challenge: echoed, payload: { preimage } };
  return `Payment ${Buffer.from(JSON.stringify(credential), "utf8").toString("base64url")}`;
}

/** True for the RFC 9457 problem the server returns when it cannot parse a credential. */
async function isMalformedCredential(response: Response): Promise<boolean> {
  if (response.status !== 402) return false;
  try {
    const body = (await response.clone().json()) as { type?: unknown };
    return typeof body.type === "string" && body.type.endsWith("/malformed-credential");
  } catch {
    return false;
  }
}

/** What a paid call cost, reported to the caller. */
export interface XversePayment {
  amountSats: number;
  feesPaidSats: number;
}

export interface XverseResult<T> {
  data: T;
  /** Set when the call was paid over Lightning (no API key). */
  payment?: XversePayment;
}

function apiKey(): string | undefined {
  const key = process.env.XVERSE_API_KEY?.trim();
  return key ? key : undefined;
}

async function readError(response: Response): Promise<string> {
  const text = await response.text();
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/**
 * GET an Xverse API path. Mainnet only: Xverse serves mainnet and signet,
 * not the testnet this server's `NETWORK=testnet` means.
 */
export async function xverseGet<T>(path: string, network: Network): Promise<XverseResult<T>> {
  if (network !== "mainnet") {
    throw new Error(
      "The Xverse Runes API used by the runes_* read tools serves Bitcoin mainnet only (NETWORK=mainnet)."
    );
  }
  const url = `${XVERSE_API_URL}${path}`;
  const key = apiKey();

  if (key) {
    const response = await timedFetch(url, { headers: { "x-api-key": key } });
    if (response.ok) return { data: (await response.json()) as T };
    const body = await readError(response);
    if (response.status === 401 || response.status === 403 || response.status === 402) {
      throw new Error(
        `Xverse API rejected XVERSE_API_KEY (${response.status}): ${body}. ` +
          "Check the key at https://api-dashboard.xverse.app, or unset it to pay 1 sat per call over Lightning."
      );
    }
    throw new Error(`Xverse API error (${response.status}): ${body}`);
  }

  const first = await timedFetch(url);
  if (first.ok) return { data: (await first.json()) as T };
  if (first.status !== 402) {
    throw new Error(`Xverse API error (${first.status}): ${await readError(first)}`);
  }

  const challenge = parseMppLightningChallenge(first.headers.get("www-authenticate"));
  if (!challenge) {
    throw new Error(
      `Xverse API returned 402 without a Lightning payment challenge: ${await readError(first)}`
    );
  }

  const provider = getLightningManager().getProvider();
  if (!provider) {
    throw new Error(
      "Xverse API needs an API key or a 1-sat Lightning payment per call. " +
        "Set XVERSE_API_KEY (https://api-dashboard.xverse.app), or unlock the Lightning wallet " +
        (getWalletManager().isUnlocked()
          ? "with lightning_unlock (lightning_status shows why it is locked)."
          : "with wallet_unlock (it unlocks a Lightning wallet derived from it) or lightning_unlock.")
    );
  }

  const { amountSats } = decodeL402Invoice(challenge.invoice);
  if (amountSats === 0) {
    throw new Error("Xverse API sent an amountless invoice; refusing to pay it.");
  }
  if (amountSats > XVERSE_MAX_SATS_PER_CALL) {
    throw new Error(
      `Xverse API asked ${amountSats} sats for one call (cap ${XVERSE_MAX_SATS_PER_CALL}); refusing to pay.`
    );
  }

  // Book amount + the fee cap before paying; kept if the payment throws
  // (it may have routed), released only when it provably was not sent.
  const addr = getWalletManager().getActiveAccount()?.address ?? "__lightning__";
  const limiter = getSpendLimiter();
  const reservation = await limiter.reserve(
    [{ unit: "sats", amount: BigInt(amountSats + XVERSE_MAX_FEE_SATS) }],
    addr
  );
  const payProvider = getLightningManager().getProvider();
  if (!payProvider) {
    await limiter.release(reservation);
    throw new Error("The Lightning wallet was locked before the Xverse invoice was paid; nothing was sent.");
  }

  let payment: { preimage: string; feesPaid: number };
  try {
    payment = await payProvider.payInvoice(challenge.invoice, XVERSE_MAX_FEE_SATS);
  } catch (err) {
    if (err instanceof LightningProviderClosedError) await limiter.release(reservation);
    throw new Error(
      `Xverse API Lightning payment failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const paid: XversePayment = { amountSats, feesPaidSats: payment.feesPaid };

  // Send the opaque form Xverse accepts today; if the server says it cannot
  // parse that, resend the spec form. Same preimage, so nothing is paid twice.
  let retry = await timedFetch(url, {
    headers: { Authorization: buildMppCredential(challenge, payment.preimage, "object") },
  });
  if (challenge.params.opaque !== undefined && (await isMalformedCredential(retry))) {
    retry = await timedFetch(url, {
      headers: { Authorization: buildMppCredential(challenge, payment.preimage, "string") },
    });
  }
  if (!retry.ok) {
    throw new Error(
      `Xverse API refused the paid request (${retry.status}) after ${amountSats} sat ` +
        `(+${payment.feesPaid} fee) was paid: ${await readError(retry)}`
    );
  }
  return { data: (await retry.json()) as T, payment: paid };
}
