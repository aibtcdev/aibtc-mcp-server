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

function asObject(data: unknown, what: string): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Tenero API returned an unexpected ${what} payload: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data as Record<string, unknown>;
}

function extractRows(data: unknown, what: string): unknown[] {
  if (Array.isArray(data)) return data;
  const rows = asObject(data, what).rows;
  if (!Array.isArray(rows)) {
    throw new Error(`Tenero API returned ${what} without a rows list: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return rows;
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
  const [token, pools] = await Promise.all([
    fetchTenero(`/v1/${chain}/tokens/${encoded}`),
    fetchTenero(`/v1/${chain}/pools/?token_address=${encoded}&limit=10`),
  ]);
  return { ...asObject(token, "token"), pools: extractRows(pools, "pools") };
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
  const [holders, tokenData] = await Promise.all([
    fetchTenero(`/v1/${chain}/tokens/${encoded}/holders?limit=20`),
    fetchTenero(`/v1/${chain}/tokens/${encoded}`),
  ]);
  const token = asObject(tokenData, "token");
  const holdersObj = asObject(holders, "holders");

  return {
    contractId,
    holder_count: token.holder_count,
    top10_holders_pct: token.top10_holders_pct,
    dev_holdings_pct: token.dev_holdings_pct,
    dev_sell_count: token.dev_sell_count,
    sniper_wallets: token.sniper_wallets,
    sniper_holdings_pct: token.sniper_holdings_pct,
    holder_stats_available: token.holder_stats_available,
    holders: extractRows(holders, "holders"),
    next: holdersObj.next,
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
  const [tokens, pools, wallets] = await Promise.all([
    fetchTenero(`/v1/${chain}/tokens/?search=${encoded}&limit=10`),
    fetchTenero(`/v1/${chain}/pools/?search=${encoded}&limit=10`),
    fetchTenero(`/v1/${chain}/wallets/search?q=${encoded}&limit=10`),
  ]);

  return {
    query,
    chain,
    tokens: extractRows(tokens, "tokens"),
    pools: extractRows(pools, "pools"),
    wallets: extractRows(wallets, "wallets"),
  };
}
