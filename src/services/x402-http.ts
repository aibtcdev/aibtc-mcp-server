/**
 * The plain axios client under every x402 request: JSON parsing for success
 * and error bodies, and 429 retry. No payment handling.
 */
import axios, { type AxiosInstance } from "axios";
import { X402_SENSITIVE_HEADERS } from "../utils/x402-protocol.js";

/**
 * Error thrown when an x402 endpoint returns 429 Too Many Requests and all retries are exhausted.
 */
export class X402RateLimitError extends Error {
  constructor(message: string, public readonly retryAfterSeconds: number) {
    super(message);
    this.name = "X402RateLimitError";
  }
}

// Payments attempted per client instance (auto-cleanup via WeakMap). Written by
// the payment interceptor; read here so a 429 after a payment is never retried.
export const paymentAttempts: WeakMap<AxiosInstance, number> = new WeakMap();

// Track 429 retry counts per client instance
const rateLimitRetries: WeakMap<AxiosInstance, number> = new WeakMap();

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
export function createBaseAxiosInstance(baseURL?: string): AxiosInstance {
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
 * Create a plain axios client without payment interceptor.
 * Used for known-free endpoints where 402 responses should fail, not auto-pay.
 */
export function createPlainClient(baseUrl?: string): AxiosInstance {
  return createBaseAxiosInstance(baseUrl);
}
