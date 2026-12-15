import axios, { type AxiosResponse } from "axios";
import {
  wrapAxiosWithPayment,
  decodePaymentRequired,
  decodePaymentResponse,
  networkFromCAIP2,
  X402_HEADERS,
  type StacksAccount,
} from "x402-stacks";
import {
  createApiClient,
  detectTokenType,
  getAccount,
  isSponsoredRequirement,
  NETWORK,
} from "./x402.service.js";
import { getSpendLimiter } from "./spend-limiter.js";
import { X402_SENSITIVE_HEADERS } from "../utils/x402-protocol.js";

/** One `accepts` entry of an x402 v2 `payment-required` header. */
export type X402Accept = NonNullable<ReturnType<typeof decodePaymentRequired>>["accepts"][number];

export type X402PostResult =
  | { paid: false; status: number; text: string }
  | {
      paid: true;
      response: AxiosResponse;
      accept: X402Accept;
      sponsored: boolean;
      txid?: string;
      payer?: string;
    };

/**
 * True when a failed x402-stacks request had already carried the signed
 * payment: the retried request's config holds the payment-signature header,
 * either on the error itself (the retry failed outright) or on its `cause`
 * (the interceptor's "402 after payment was sent").
 */
export function paymentWasSent(error: unknown): boolean {
  return carriedPayment(error) || carriedPayment((error as { cause?: unknown } | undefined)?.cause);
}

/** True when the request behind this error held the payment-signature header. */
function carriedPayment(error: unknown): boolean {
  const headers = (error as { config?: { headers?: unknown } } | undefined)?.config?.headers;
  if (!headers || typeof headers !== "object") return false;
  const wanted = X402_HEADERS.PAYMENT_SIGNATURE.toLowerCase();
  return Object.entries(headers).some(
    ([name, value]) => name.toLowerCase() === wanted && value != null
  );
}

/**
 * The option the x402-stacks interceptor signs: the first one on this Stacks
 * network (its `selectPaymentOption`). The probe must pick by the same rule,
 * or the amount checked and booked is not the amount signed.
 */
function sdkPaymentOption(accepts: X402Accept[]): X402Accept | undefined {
  return accepts.find((option) => {
    if (typeof option?.network !== "string" || !option.network.startsWith("stacks:")) return false;
    try {
      return networkFromCAIP2(option.network) === NETWORK;
    } catch {
      return false;
    }
  });
}

/**
 * Throws unless a 402 the interceptor is about to sign asks for exactly what
 * the probe quoted. The interceptor reads its own, second 402 and signs that
 * one, so without this an endpoint could quote 1 sat to the probe and any
 * amount, asset or recipient to the paying request.
 */
export function assertSameRequirement(probed: X402Accept, offered: X402Accept | undefined): void {
  if (!offered) {
    throw new Error("x402 payment refused: the payment request no longer offers this network.");
  }
  const changed: string[] = (["amount", "asset", "payTo", "network"] as const).filter(
    (field) => String(offered[field]) !== String(probed[field])
  );
  if (offered.extra?.feePayer !== probed.extra?.feePayer) changed.push("extra.feePayer");
  if (changed.length > 0) {
    throw new Error(
      `x402 payment refused: the endpoint changed its payment request between the quote and the payment ` +
        `(${changed.join(", ")}). Nothing was signed.`
    );
  }
}

/**
 * POST a JSON body to an x402 endpoint, paying the 402 it answers with.
 *
 * The endpoint decides who pays gas. When its 402 advertises `extra.feePayer`,
 * the `x402-stacks` interceptor (`wrapAxiosWithPayment`, >=2.1.0) signs a
 * sponsored sBTC transfer with fee 0 and the facilitator co-signs and pays the
 * STX gas; the amount is booked on the spend limiter here, before signing.
 * Without it, the payment goes through `createApiClient`, which signs a
 * standard transfer at the `sbtc_transfer` fee clamp (max 0.003 STX) with an
 * exact-amount post-condition and meters it itself. The SDK's standard path
 * leaves the fee to stacks.js auto-estimation, which has no ceiling (#700).
 *
 * A bare POST never charges, so the first request is a plain-fetch probe that
 * reads the payment requirements; `beforePay` runs between the probe and the
 * signature (throw from it to abort, e.g. a balance pre-flight). A 2xx probe
 * means the endpoint asked for no payment and is returned as-is.
 */
export async function postWithX402Payment(options: {
  /** Base URL handed to `createApiClient` on the self-paid path. */
  baseUrl: string;
  url: string;
  body: unknown;
  toolName: string;
  beforePay?: (accept: X402Accept, sponsored: boolean) => Promise<void>;
  timeoutMs?: number;
}): Promise<X402PostResult> {
  const { baseUrl, url, body, toolName, beforePay } = options;
  const timeoutMs = options.timeoutMs ?? 120_000;

  const probe = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });

  if (probe.status !== 402) {
    const text = await probe.text();
    if (probe.ok) return { paid: false, status: probe.status, text };
    throw new Error(`Expected 402 payment challenge, got ${probe.status}: ${text}`);
  }

  const paymentRequired = decodePaymentRequired(
    probe.headers.get(X402_HEADERS.PAYMENT_REQUIRED)
  );
  if (!paymentRequired?.accepts?.length) {
    throw new Error("402 response missing or empty payment-required header");
  }
  const accept = sdkPaymentOption(paymentRequired.accepts) ?? paymentRequired.accepts[0];

  const sponsored = isSponsoredRequirement(accept.extra);

  if (beforePay) await beforePay(accept, sponsored);

  let response: AxiosResponse;
  // The SDK signs a sponsored (fee 0) transfer only when the requirement names
  // a fee payer; `sponsored: true` without one is signed by createApiClient.
  if (sponsored && typeof accept.extra?.feePayer === "string") {
    // This path books the amount in the sats ledger, so it must be sBTC.
    if (detectTokenType(accept.asset) !== "sBTC") {
      throw new Error(`Sponsored x402 payment refused: asset ${accept.asset} is not sBTC.`);
    }
    const account = await getAccount();
    // The amount is a signed sBTC spend: book it before signing.
    const spendLimiter = getSpendLimiter();
    const reservation = await spendLimiter.reserve(
      [{ unit: "sats", amount: BigInt(accept.amount) }],
      account.address
    );

    const stacksAccount: StacksAccount = {
      address: account.address,
      privateKey: account.privateKey,
      network: NETWORK,
    };
    // x402-stacks is CJS, so its AxiosInstance comes from axios' .d.cts
    // types; ours comes from .d.ts. Same runtime object, different type.
    const instance = axios.create({ timeout: timeoutMs, sensitiveHeaders: X402_SENSITIVE_HEADERS });
    // Registered before the SDK's interceptor, so it sees each 402 first and
    // the SDK only ever signs a requirement equal to the one checked and booked.
    instance.interceptors.response.use(undefined, (error: unknown) => {
      const response = (error as { response?: AxiosResponse }).response;
      // A 402 to the request that already carried the payment is the SDK's to
      // report ("payment failed"); nothing more gets signed after it.
      if (response?.status === 402 && !carriedPayment(error)) {
        const header = response.headers[X402_HEADERS.PAYMENT_REQUIRED];
        const offered =
          decodePaymentRequired(typeof header === "string" ? header : null) ??
          (response.data as { accepts?: X402Accept[] } | undefined);
        assertSameRequirement(accept, sdkPaymentOption(offered?.accepts ?? []));
      }
      return Promise.reject(error);
    });
    const api = wrapAxiosWithPayment(
      instance as unknown as Parameters<typeof wrapAxiosWithPayment>[0],
      stacksAccount
    );
    try {
      response = await api.post(url, body, {
        headers: { "Content-Type": "application/json" },
      });
    } catch (error) {
      // Once the signed payment rode the retried request, the endpoint may
      // have settled it, so the booking stands.
      if (!paymentWasSent(error)) await spendLimiter.release(reservation);
      throw error;
    }
  } else {
    // createApiClient signs (self-paid with a clamped fee, or sponsored on
    // `sponsored: true`) and meters the spend.
    const api = await createApiClient(baseUrl, { toolName, asset: accept.asset });
    response = await api.post(url, body, {
      headers: { "Content-Type": "application/json" },
    });
  }

  const settlement = decodePaymentResponse(response.headers[X402_HEADERS.PAYMENT_RESPONSE]);
  return {
    paid: true,
    response,
    accept,
    sponsored,
    ...(settlement?.transaction && { txid: settlement.transaction }),
    ...(settlement?.payer && { payer: settlement.payer }),
  };
}
