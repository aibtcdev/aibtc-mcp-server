/**
 * Tenero API client for Stacks ecosystem market analytics
 *
 * API at https://beta-api.tenero.io (override with TENERO_API_HOST).
 * Formerly known as STXTools. Covers Stacks, Spark, and SportsFun chains.
 * Supports optional TENERO_API_KEY env var via `x-api-key` header.
 *
 * OpenAPI spec: https://docs.tenero.io/openapi.json
 * Endpoint pattern: /v1/{chain}/{resource}
 * Default chain: stacks
 */

const TENERO_DEFAULT_BASE = "https://beta-api.tenero.io";
const TENERO_DEFAULT_TIMEOUT_MS = 15_000;

function getTeneroBase(): string {
  return (process.env.TENERO_API_HOST?.trim() || TENERO_DEFAULT_BASE).replace(/\/$/, "");
}

function getTeneroApiKey(): string | undefined {
  const key = process.env.TENERO_API_KEY?.trim();
  return key || undefined;
}

export interface TeneroFetchOptions {
  /**
   * Abort signal for caller-controlled cancellation/timeouts. Defaults to a
   * 15-second timeout when omitted so callers do not hang indefinitely when
   * the Tenero API stalls or is unreachable.
   */
  signal?: AbortSignal;
}

async function fetchTenero(
  path: string,
  options?: TeneroFetchOptions
): Promise<unknown> {
  const base = getTeneroBase();
  const apiKey = getTeneroApiKey();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(apiKey ? { "x-api-key": apiKey } : {}),
  };

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      headers,
      signal: options?.signal ?? AbortSignal.timeout(TENERO_DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");
    if (isTimeout) {
      throw new Error(
        `Tenero API request timed out (${base}${path}). Tenero may be temporarily unreachable or overloaded.`
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Tenero API unreachable (${base}${path}): ${detail}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "Unknown error");
    const keyHint =
      (response.status === 401 || response.status === 403 || response.status === 429) &&
      !apiKey
        ? " Set TENERO_API_KEY in your .env file for authenticated access and higher rate limits (see https://docs.tenero.io)."
        : "";
    throw new Error(`Tenero API error ${response.status}: ${text}${keyHint}`);
  }
  const json = (await response.json()) as {
    statusCode: number;
    message: string;
    data: unknown;
  };
  return json.data;
}

/**
 * Get token details including metadata, price, and volume.
 * @param contractId - Token contract address (e.g. SP102V8P0F7JX67ARQ77WEA3D3CFB5XW39REDT0AM.token-alex)
 * @param chain - Chain to query (default: stacks)
 * @param options - Optional fetch controls (e.g. `signal` for timeouts).
 */
export async function getTokenInfo(
  contractId: string,
  chain = "stacks",
  options?: TeneroFetchOptions
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/tokens/${encodeURIComponent(contractId)}`, options);
}

/**
 * Get token market summary including price history, volume, and pool liquidity.
 * Combines `/v1/{chain}/tokens/{token_address}` (full price, metrics, liquidity,
 * marketcap) with `/v1/{chain}/pools/?token_address=...` per the Tenero OpenAPI spec.
 * @param contractId - Token contract address
 * @param chain - Chain to query (default: stacks)
 */
export async function getMarketSummary(
  contractId: string,
  chain = "stacks"
): Promise<unknown> {
  const encoded = encodeURIComponent(contractId);
  const [tokenRes, poolsRes] = await Promise.allSettled([
    fetchTenero(`/v1/${chain}/tokens/${encoded}`),
    fetchTenero(`/v1/${chain}/pools/?token_address=${encoded}&limit=10`),
  ]);

  if (tokenRes.status === "rejected" && poolsRes.status === "rejected") {
    throw tokenRes.reason;
  }

  const tokenData =
    tokenRes.status === "fulfilled" &&
    tokenRes.value &&
    typeof tokenRes.value === "object"
      ? (tokenRes.value as Record<string, unknown>)
      : {};
  const poolsPayload =
    poolsRes.status === "fulfilled" &&
    poolsRes.value &&
    typeof poolsRes.value === "object" &&
    "rows" in (poolsRes.value as Record<string, unknown>)
      ? (poolsRes.value as { rows: unknown[] }).rows
      : poolsRes.status === "fulfilled" && Array.isArray(poolsRes.value)
        ? poolsRes.value
        : undefined;

  return {
    ...tokenData,
    ...(poolsPayload !== undefined ? { pools: poolsPayload } : {}),
  };
}

/**
 * Get overall market statistics: volume, active traders, netflow.
 * @param chain - Chain to query (default: stacks)
 */
export async function getMarketStats(chain = "stacks"): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/market/stats`);
}

/**
 * Get top gaining tokens by price change percentage.
 * @param limit - Maximum number of results (default: 10)
 * @param chain - Chain to query (default: stacks)
 */
export async function getTopGainers(
  limit = 10,
  chain = "stacks"
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/market/top_gainers?limit=${limit}`);
}

/**
 * Get top losing tokens by price change percentage.
 * @param limit - Maximum number of results (default: 10)
 * @param chain - Chain to query (default: stacks)
 */
export async function getTopLosers(
  limit = 10,
  chain = "stacks"
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/market/top_losers?limit=${limit}`);
}

/**
 * Get trending DEX pools by volume within the last hour.
 * @param limit - Maximum number of results (default: 10)
 * @param chain - Chain to query (default: stacks)
 */
export async function getTrendingPools(
  limit = 10,
  chain = "stacks"
): Promise<unknown> {
  const data = await fetchTenero(`/v1/${chain}/pools/trending/1h`);
  if (Array.isArray(data) && limit > 0) {
    return data.slice(0, limit);
  }
  return data;
}

/**
 * Get wallet trade history.
 * @param address - Stacks address to query
 * @param limit - Maximum number of results (default: 20)
 * @param chain - Chain to query (default: stacks)
 */
export async function getWalletTrades(
  address: string,
  limit = 20,
  chain = "stacks"
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/wallets/${encodeURIComponent(address)}/trades?limit=${limit}`);
}

/**
 * Get wallet token holdings with current value.
 * @param address - Stacks address to query
 * @param chain - Chain to query (default: stacks)
 */
export async function getWalletHoldings(
  address: string,
  chain = "stacks"
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/wallets/${encodeURIComponent(address)}/holdings_value`);
}

/**
 * Get recent large/whale trades above threshold value.
 * @param limit - Maximum number of results (default: 10)
 * @param chain - Chain to query (default: stacks)
 */
export async function getWhaleTrades(
  limit = 10,
  chain = "stacks"
): Promise<unknown> {
  return fetchTenero(`/v1/${chain}/market/whale_trades?limit=${limit}`);
}

/**
 * Get token holder distribution and statistics.
 * Combines `/v1/{chain}/tokens/{token_address}/holders` with holder concentration
 * fields from `/v1/{chain}/tokens/{token_address}` per the Tenero OpenAPI spec.
 * @param contractId - Token contract address
 * @param chain - Chain to query (default: stacks)
 */
export async function getHolderStats(
  contractId: string,
  chain = "stacks"
): Promise<unknown> {
  const encoded = encodeURIComponent(contractId);
  const [holdersRes, tokenRes] = await Promise.allSettled([
    fetchTenero(`/v1/${chain}/tokens/${encoded}/holders?limit=20`),
    fetchTenero(`/v1/${chain}/tokens/${encoded}`),
  ]);

  if (holdersRes.status === "rejected" && tokenRes.status === "rejected") {
    throw holdersRes.reason;
  }

  const token =
    tokenRes.status === "fulfilled" &&
    tokenRes.value &&
    typeof tokenRes.value === "object"
      ? (tokenRes.value as Record<string, unknown>)
      : {};
  const holdersObj =
    holdersRes.status === "fulfilled" &&
    holdersRes.value &&
    typeof holdersRes.value === "object"
      ? (holdersRes.value as { rows?: unknown[]; next?: unknown })
      : {};

  return {
    contractId,
    holder_count: token.holder_count ?? null,
    top10_holders_pct: token.top10_holders_pct ?? null,
    dev_holdings_pct: token.dev_holdings_pct ?? null,
    dev_sell_count: token.dev_sell_count ?? null,
    sniper_wallets: token.sniper_wallets ?? null,
    sniper_holdings_pct: token.sniper_holdings_pct ?? null,
    holder_stats_available: token.holder_stats_available ?? null,
    holders: holdersObj.rows ?? [],
    next: holdersObj.next ?? null,
  };
}

/**
 * Search tokens, pools, and wallets by name, symbol, or address.
 * Queries `/v1/{chain}/tokens/?search=`, `/v1/{chain}/pools/?search=`, and
 * `/v1/{chain}/wallets/search?q=` per the Tenero OpenAPI spec.
 * @param query - Search query string
 * @param chain - Chain to query (default: stacks)
 */
export async function searchTokens(
  query: string,
  chain = "stacks"
): Promise<unknown> {
  const encoded = encodeURIComponent(query);
  const [tokensRes, poolsRes, walletsRes] = await Promise.allSettled([
    fetchTenero(`/v1/${chain}/tokens/?search=${encoded}&limit=10`),
    fetchTenero(`/v1/${chain}/pools/?search=${encoded}&limit=10`),
    fetchTenero(`/v1/${chain}/wallets/search?q=${encoded}&limit=10`),
  ]);

  if (
    tokensRes.status === "rejected" &&
    poolsRes.status === "rejected" &&
    walletsRes.status === "rejected"
  ) {
    throw tokensRes.reason;
  }

  const extractRows = (res: PromiseSettledResult<unknown>): unknown[] => {
    if (res.status !== "fulfilled" || !res.value) return [];
    if (Array.isArray(res.value)) return res.value;
    if (typeof res.value === "object" && "rows" in (res.value as Record<string, unknown>)) {
      const rows = (res.value as { rows?: unknown }).rows;
      return Array.isArray(rows) ? rows : [];
    }
    return [];
  };

  return {
    query,
    chain,
    tokens: extractRows(tokensRes),
    pools: extractRows(poolsRes),
    wallets: extractRows(walletsRes),
  };
}
