/**
 * Styx API access that reports the API's own answer.
 *
 * The @faktoryfun/styx-sdk request helper throws only `HTTP error! status: N`
 * (the body, e.g. "Deposit not found", is dropped), and its read methods catch
 * failures and return defaults instead: fees 1/2/5 sat/vB, zero pool liquidity
 * stamped with the current time, empty pool and deposit lists, a null price.
 * Tools read through styxRequest, and the SDK's own helper is pointed at it so
 * its write methods (createDeposit, prepareTransaction, updateDepositStatus)
 * surface the API's message too.
 */
import { styxSDK } from "@faktoryfun/styx-sdk";
import type { Deposit, FeeEstimates, PoolConfig } from "@faktoryfun/styx-sdk";

interface SdkApi {
  baseUrl: string;
  headers: Record<string, string>;
  fetch: (endpoint: string, options?: RequestInit) => Promise<unknown>;
}

const api = (styxSDK as unknown as { api: SdkApi }).api;

export async function styxRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${api.baseUrl}${endpoint}`, {
    ...options,
    headers: { ...api.headers, ...(options.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  const path = endpoint.split("?")[0];
  if (!res.ok) {
    const message =
      parsed && typeof parsed === "object" && typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : text.slice(0, 500) || res.statusText;
    throw new Error(`Styx ${path} failed (HTTP ${res.status}): ${message}`);
  }
  if (parsed === undefined) {
    throw new Error(`Styx ${path} returned a non-JSON body (HTTP ${res.status}): ${text.slice(0, 500)}`);
  }
  return parsed as T;
}

api.fetch = (endpoint, options) => styxRequest(endpoint, options);

/** Pool liquidity as the API reports it, in sats (the pool contract's sBTC balance agrees). */
export interface StyxPoolStatus {
  id?: string;
  realAvailable: number;
  estimatedAvailable: number;
  lastUpdated: number;
}

export function getPoolStatus(poolId: string): Promise<StyxPoolStatus> {
  return styxRequest<StyxPoolStatus>(`/pool-status?poolId=${encodeURIComponent(poolId)}`);
}

export function getFeeEstimates(): Promise<FeeEstimates> {
  return styxRequest<FeeEstimates>("/deposits/sdk/bitcoin-fees");
}

export async function getBtcPriceUsd(): Promise<number> {
  const data = await styxRequest<{ price?: unknown }>("/fetchBtcPrice");
  if (typeof data.price !== "number") {
    throw new Error(`Styx /fetchBtcPrice returned no price: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data.price;
}

export async function getAvailablePools(): Promise<PoolConfig[]> {
  const pools = await styxRequest<unknown>("/pools/available");
  if (!Array.isArray(pools)) {
    throw new Error(`Styx /pools/available returned no list: ${JSON.stringify(pools).slice(0, 300)}`);
  }
  return pools as PoolConfig[];
}

export async function getDepositHistory(address: string): Promise<Deposit[]> {
  const deposits = await styxRequest<unknown>(`/deposits/sdk/user/${encodeURIComponent(address)}`);
  if (!Array.isArray(deposits)) {
    throw new Error(`Styx deposit history returned no list: ${JSON.stringify(deposits).slice(0, 300)}`);
  }
  return deposits as Deposit[];
}

export function getDepositStatus(id: string): Promise<Deposit> {
  return styxRequest<Deposit>(`/deposits/sdk/${encodeURIComponent(id)}`);
}

export function getDepositStatusByTxId(txid: string): Promise<Deposit> {
  return styxRequest<Deposit>(`/deposits/sdk/tx/${encodeURIComponent(txid)}`);
}
