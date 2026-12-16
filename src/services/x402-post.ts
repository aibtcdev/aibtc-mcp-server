import { type AxiosResponse } from "axios";
import {
  decodePaymentResponse,
  X402_HEADERS,
  type PaymentRequirementsV2,
} from "../utils/x402-protocol.js";
import { createApiClient } from "./x402.service.js";

/** One `accepts` entry of an x402 v2 `payment-required` header. */
export type X402Accept = PaymentRequirementsV2;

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
 * True when a failed x402 request had already carried the signed payment:
 * the retried request's config holds the payment-signature header, either on
 * the error itself (the retry failed outright) or on its `cause` (the
 * interceptor's "402 after payment was sent").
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
 * POST a JSON body to an x402 endpoint, paying the 402 it answers with via
 * `createApiClient`.
 *
 * The endpoint decides who pays gas (`extra.feePayer` / `extra.sponsored`):
 * when sponsored, `createApiClient` signs with `fee: 0, sponsored: true`;
 * otherwise it signs a standard transfer at the `sbtc_transfer` fee clamp
 * (max 0.003 STX) with an exact-amount post-condition and meters both amount
 * and fee on the spend limiter.
 *
 * `beforePay` runs inside `onBeforePayment` on the 402 response before any
 * transaction is signed (throw from it to abort, e.g. a balance pre-flight).
 * A 2xx response means the endpoint asked for no payment and is returned as-is.
 */
export async function postWithX402Payment(options: {
  /** Base URL handed to `createApiClient`. */
  baseUrl: string;
  url: string;
  body: unknown;
  toolName: string;
  beforePay?: (accept: X402Accept, sponsored: boolean) => Promise<void>;
  timeoutMs?: number;
}): Promise<X402PostResult> {
  const { baseUrl, url, body, toolName, beforePay } = options;
  const timeoutMs = options.timeoutMs ?? 120_000;

  let paidAccept: X402Accept | undefined;
  let paidSponsored = false;

  const api = await createApiClient(baseUrl, {
    toolName,
    onBeforePayment: async (requirements) => {
      const accept: X402Accept = requirements.accepted ?? {
        scheme: "exact",
        network: requirements.network as X402Accept["network"],
        amount: requirements.amount,
        asset: requirements.asset,
        payTo: requirements.recipient,
        maxTimeoutSeconds: 300,
      };
      paidAccept = accept;
      paidSponsored = requirements.sponsored;
      if (beforePay) await beforePay(accept, requirements.sponsored);
    },
  });

  const response = await api.post(url, body, {
    headers: { "Content-Type": "application/json" },
    timeout: timeoutMs,
  });

  if (!paidAccept) {
    const text =
      typeof response.data === "string" ? response.data : JSON.stringify(response.data);
    return { paid: false, status: response.status, text };
  }

  const settlement = decodePaymentResponse(
    response.headers?.[X402_HEADERS.PAYMENT_RESPONSE]
  );
  return {
    paid: true,
    response,
    accept: paidAccept,
    sponsored: paidSponsored,
    ...(settlement?.transaction && { txid: settlement.transaction }),
    ...(settlement?.payer && { payer: settlement.payer }),
  };
}
