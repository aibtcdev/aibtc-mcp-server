import { ClarityValue, serializeCV } from "@stacks/transactions";
import { getApiBaseUrl, type Network } from "../config/networks.js";
import { parseContractId } from "../config/contracts.js";
import { getHiroApiKey, getStacksApiUrl } from "../utils/storage.js";

// ============================================================================
// Types
// ============================================================================

/**
 * Custom error for Hiro API rate limit responses (429)
 */
export class HiroApiRateLimitError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSeconds: number
  ) {
    super(message);
    this.name = "HiroApiRateLimitError";
  }
}

/**
 * HTTP error from the Hiro / BNS V2 APIs, carrying the status code so
 * callers can treat 404 as "not found" without swallowing other failures.
 */
export class HiroApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "HiroApiError";
  }
}

/** True when the error is an expected "resource does not exist" response. */
export function isNotFoundError(error: unknown): boolean {
  return error instanceof HiroApiError && error.status === 404;
}

export interface AccountInfo {
  balance: string;
  locked: string;
  nonce: number;
  balanceProof: string;
  nonceProof: string;
}

/**
 * STX balance for a principal.
 *
 * Shape preserved from the v1 address STX endpoint response
 * so existing callers keep working. Mapped from the v3
 * `/extended/v3/principals/{principal}/balances/stx` response (see
 * https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration):
 * `locked` is the v3 `locked.amount` (null when nothing is locked),
 * `lock_height` is `locked.stacks_lock_height`, and the v1 `total_sent` /
 * `total_received` counters have no v3 equivalent, so they are gone rather
 * than reported as zero.
 */
export interface StxBalance {
  balance: string;
  locked: string;
  lock_height: number;
  lock_tx_id: string;
  burnchain_lock_height: number;
  burnchain_unlock_height: number;
}

/**
 * Fungible-token balance entry.
 * The v1 `total_sent` / `total_received` counters have no v3 equivalent
 * (`GET /extended/v3/principals/{principal}/balances/ft` returns only
 * `asset_identifier` + `balance`), so they are gone rather than faked.
 */
export interface TokenBalance {
  balance: string;
}

export interface FungibleTokenHolding {
  asset_identifier: string;
  balance: string;
}

export interface NonFungibleTokenHolding {
  asset_identifier: string;
  value: {
    hex: string;
    repr: string;
  };
}

/**
 * Combined balances for a principal, in the v1 address balances shape so
 * existing callers keep working. Built from the v3 split endpoints
 * (`/balances/stx`, `/balances/ft`, `/balances/nft`). The v3 NFT endpoint
 * returns one entry per owned instance, so `non_fungible_tokens` counts
 * instances per asset identifier; the v1 per-token `total_sent` /
 * `total_received` counters have no v3 equivalent and are gone.
 */
export interface AccountBalances {
  stx: StxBalance;
  fungible_tokens: Record<string, TokenBalance>;
  non_fungible_tokens: Record<string, { count: number }>;
}

/**
 * A Stacks transaction in the shape the v1 endpoints returned.
 *
 * `receipt_time`, `receipt_time_iso`, `post_condition_mode`,
 * `post_conditions` and `anchor_mode` are optional: the v3 principal
 * transaction summaries (`GET /extended/v3/principals/{principal}/transactions`)
 * do not carry them (v3 dropped `post_condition_mode` / `anchor_mode` /
 * `canonical`, and mempool receipt times only exist on mempool transactions),
 * while the still-v1 `GET /extended/v1/tx/{tx_id}` endpoint returns them.
 */
export interface Transaction {
  tx_id: string;
  nonce: number;
  fee_rate: string;
  sender_address: string;
  sponsored: boolean;
  post_condition_mode?: string;
  post_conditions?: unknown[];
  anchor_mode?: string;
  tx_status: string;
  receipt_time?: number;
  receipt_time_iso?: string;
  tx_type: string;
  block_hash?: string;
  block_height?: number;
  burn_block_time?: number;
  canonical?: boolean;
  tx_result?: {
    hex: string;
    repr: string;
  };
}

export interface ContractInfo {
  tx_id: string;
  contract_id: string;
  block_height: number;
  source_code: string;
  abi: string;
}

export interface ContractInterface {
  functions: Array<{
    name: string;
    access: string;
    args: Array<{ name: string; type: string }>;
    outputs: { type: string };
  }>;
  variables: Array<{
    name: string;
    access: string;
    type: string;
  }>;
  maps: Array<{
    name: string;
    key: string;
    value: string;
  }>;
  fungible_tokens: Array<{ name: string }>;
  non_fungible_tokens: Array<{ name: string; type: string }>;
}

export interface BlockInfo {
  hash: string;
  height: number;
  canonical: boolean;
  burn_block_hash: string;
  burn_block_height: number;
  burn_block_time: number;
  parent_block_hash: string;
  parent_microblock_hash: string;
  parent_microblock_sequence: number;
  txs: string[];
  microblocks_accepted: string[];
  microblocks_streamed: string[];
  execution_cost_read_count: number;
  execution_cost_read_length: number;
  execution_cost_runtime: number;
  execution_cost_write_count: number;
  execution_cost_write_length: number;
}

export interface MempoolTransaction {
  tx_id: string;
  tx_status: string;
  tx_type: string;
  receipt_time: number;
  receipt_time_iso: string;
  fee_rate: string;
  sender_address: string;
  nonce: number;
  sponsored?: boolean;
  sponsor_address?: string;
  sponsor_nonce?: number;
}

export interface PoxInfo {
  contract_id: string;
  pox_activation_threshold_ustx: number;
  first_burnchain_block_height: number;
  current_burnchain_block_height: number;
  prepare_phase_block_length: number;
  reward_phase_block_length: number;
  reward_slots: number;
  rejection_fraction: number;
  total_liquid_supply_ustx: number;
  current_cycle: {
    id: number;
    min_threshold_ustx: number;
    stacked_ustx: number;
    is_pox_active: boolean;
  };
  next_cycle: {
    id: number;
    min_threshold_ustx: number;
    min_increment_ustx: number;
    stacked_ustx: number;
    prepare_phase_start_block_height: number;
    blocks_until_prepare_phase: number;
    reward_phase_start_block_height: number;
    blocks_until_reward_phase: number;
    ustx_until_pox_rejection: number;
  };
  min_amount_ustx: number;
  prepare_cycle_length: number;
  reward_cycle_id: number;
  reward_cycle_length: number;
  rejection_votes_left_required: number;
  next_reward_cycle_in: number;
}

export interface NftHolding {
  asset_identifier: string;
  value: {
    hex: string;
    repr: string;
  };
  block_height: number;
  tx_id: string;
}

export interface NftEvent {
  sender: string;
  recipient: string;
  asset_identifier: string;
  value: {
    hex: string;
    repr: string;
  };
  tx_id: string;
  block_height: number;
}

export interface BnsName {
  name: string;
  address: string;
  blockchain: string;
  expire_block: number;
  grace_period: number;
  last_txid: string;
  resolver: string;
  status: string;
  zonefile: string;
  zonefile_hash: string;
}

// BNS V2 API Types
export interface BnsV2NameData {
  name_string: string;
  namespace_string: string;
  full_name: string;
  owner: string;
  registered_at: string;
  renewal_height: string;
  stx_burn: string;
  revoked: boolean;
  imported_at: string;
  preordered_by: string;
  is_valid: boolean;
}

export interface BnsV2NameResponse {
  current_burn_block: number;
  status: string;
  is_managed: boolean;
  data: BnsV2NameData;
}

export interface BnsV2NamesOwnedResponse {
  total: number;
  current_burn_block: number;
  names: Array<{
    full_name: string;
    name_string: string;
    namespace_string: string;
    owner: string;
    registered_at: number;
    renewal_height: number;
    stx_burn: string;
  }>;
}

export interface FeeEstimation {
  estimated_cost: {
    read_count: number;
    read_length: number;
    runtime: number;
    write_count: number;
    write_length: number;
  };
  estimated_cost_scalar: number;
  estimations: Array<{
    fee: number;
    fee_rate: number;
  }>;
  cost_scalar_change_by_byte: number;
}

/**
 * Nonce information for a Stacks address.
 * Used to detect nonce gaps in the sponsor relay.
 */
export interface NonceInfo {
  last_mempool_tx_nonce: number | null;
  last_executed_tx_nonce: number;
  possible_next_nonce: number;
  detected_missing_nonces: number[];
  detected_mempool_nonces: number[];
}

// ============================================================================
// Hiro API v3 response shapes (https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration)
// ============================================================================

/** `GET /extended/v3/principals/{principal}/balances/stx` */
export interface V3StxBalance {
  balance: string;
  available: string;
  locked: {
    amount: string;
    lock_tx_id: string;
    stacks_lock_height: number;
    burn_lock_height: number;
    burn_unlock_height: number;
    pox_version: number;
  } | null;
  mempool: {
    estimated_balance: string;
    inbound: string;
    outbound: string;
  } | null;
}

/** Cursor envelope shared by the v3 list endpoints. */
export interface V3CursorPage<T> {
  total: number;
  limit: number;
  cursor: {
    next: string | null;
    previous: string | null;
    current: string | null;
  };
  results: T[];
}

/** One row of `GET /extended/v3/principals/{principal}/balances/ft`. */
export interface V3FtBalance {
  asset_identifier: string;
  balance: string;
}

/** One row of `GET /extended/v3/principals/{principal}/balances/nft`. */
export interface V3NftBalance {
  asset_identifier: string;
  value: {
    hex: string;
    repr: string;
  };
}

/** `GET /extended/v3/principals/{principal}/nonces` */
export interface V3Nonces {
  next_nonce: number;
  last_confirmed_nonce: number | null;
  mempool: {
    last_nonce: number | null;
    pending_nonces: number[];
    missing_nonces: number[];
  } | null;
}

/** Transaction summary inside `GET /extended/v3/transactions` and the
 *  principal transactions endpoint. Field mapping vs v1 (see migration guide):
 *  `sender_address` -> `sender.address`, `nonce` -> `sender.nonce`,
 *  `tx_type` -> `type`, `tx_status` -> `status`, `block_height` ->
 *  `block.height`, `burn_block_time` -> `bitcoin_block.time`. There is no
 *  `receipt_time` on mined summaries and no `tx_result` without
 *  `?include=result`; `post_condition_mode`, `anchor_mode`, `sponsored` and
 *  `canonical` are gone (`sponsored` <=> `sponsor !== null`). */
export interface V3TransactionSummary {
  tx_id: string;
  sender: { address: string; nonce: number };
  sponsor: { address: string; nonce: number } | null;
  fee_rate: string;
  block: {
    height: number;
    hash: string;
    index_hash: string;
    time: number;
    time_iso: string;
    tx_index: number;
  } | null;
  bitcoin_block: { height: number; time: number; time_iso: string } | null;
  status: string;
  type: string;
}

/** One row of `GET /extended/v3/principals/{principal}/transactions`. */
export interface V3PrincipalTransaction {
  transaction: V3TransactionSummary;
  involvement: "sender" | "sponsor" | "affected";
  balance_changes: { stx: { sent: string; received: string; net: string } };
  affected_balances: { stx: boolean; ft: boolean; nft: boolean };
}

/** One row of `GET /extended/v3/principals/{principal}/transfers/stx/inbound`. */
export interface V3StxTransfer {
  sender: string | null;
  recipient: string | null;
  amount: string;
  memo: { hex: string; repr: string };
  transaction: { tx_id: string; event_index: number };
  block: {
    height: number;
    hash: string;
    index_hash: string;
    time: number;
    time_iso: string;
    tx_index: number;
  };
}

/**
 * Fee priorities from the mempool.
 * Values are in micro-STX.
 */
export interface MempoolFeePriorities {
  no_priority: number;
  low_priority: number;
  medium_priority: number;
  high_priority: number;
}

/**
 * Response from /extended/v2/mempool/fees endpoint.
 * Contains fee priorities for different transaction types.
 */
export interface MempoolFeeResponse {
  all: MempoolFeePriorities;
  token_transfer: MempoolFeePriorities;
  contract_call: MempoolFeePriorities;
  smart_contract: MempoolFeePriorities;
}

export interface TokenMetadata {
  name: string;
  symbol: string;
  decimals: number;
  total_supply: string;
  token_uri?: string;
  description?: string;
  image_uri?: string;
  image_thumbnail_uri?: string;
  image_canonical_uri?: string;
  tx_id: string;
  sender_address: string;
  contract_principal: string;
}

// ============================================================================
// Hiro API Service
// ============================================================================

export class HiroApiService {
  private defaultBaseUrl: string;
  private mempoolFeesCache: { data: MempoolFeeResponse; expires: number } | null = null;

  constructor(private network: Network) {
    this.defaultBaseUrl = getApiBaseUrl(network);
  }

  /**
   * Helper function to attempt a single fetch request.
   * Extracted to enable retry logic in the main fetch() method.
   */
  private async attemptFetch<T>(path: string, options?: RequestInit): Promise<T> {
    const apiKey = (await getHiroApiKey()) || process.env.HIRO_API_KEY || "";
    const baseUrl = (await getStacksApiUrl()) || this.defaultBaseUrl;
    const url = `${baseUrl}${path}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(apiKey ? { "x-hiro-api-key": apiKey } : {}),
      ...(options?.headers as Record<string, string>),
    };
    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      if (response.status === 429) {
        const parsed = parseInt(response.headers.get("Retry-After") ?? "", 10);
        const retryAfterSeconds = isNaN(parsed) ? 60 : parsed;
        throw new HiroApiRateLimitError(
          `Hiro API rate limit exceeded. Retry after ${retryAfterSeconds}s`,
          retryAfterSeconds
        );
      }

      const errorText = await response.text();
      throw new HiroApiError(
        `Hiro API error (${response.status}): ${errorText}`,
        response.status
      );
    }

    return response.json();
  }

  /**
   * Fetch data from the Hiro API with automatic retry on rate limits.
   * Retries up to 3 times with exponential backoff (1s, 2s, 4s).
   * Respects Retry-After header if present.
   */
  private async fetch<T>(path: string, options?: RequestInit): Promise<T> {
    const backoffDelays = [1000, 2000, 4000];
    const maxAttempts = backoffDelays.length + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await this.attemptFetch<T>(path, options);
      } catch (error) {
        if (!(error instanceof HiroApiRateLimitError) || attempt === maxAttempts - 1) {
          throw error;
        }

        const retryAfterMs = error.retryAfterSeconds * 1000;
        const delay = Math.max(retryAfterMs, backoffDelays[attempt]);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }

    throw new Error("Unreachable: loop always returns or throws");
  }

  // ==========================================================================
  // Account Operations
  // ==========================================================================

  async getAccountInfo(address: string): Promise<AccountInfo> {
    return this.fetch<AccountInfo>(`/v2/accounts/${address}`);
  }

  /**
   * Map a v3 STX balance response onto the v1-shaped `StxBalance` callers
   * expect. `locked` is null when nothing is locked; the v3 `available`
   * field is balance-minus-locked, so callers that used to subtract `locked`
   * themselves keep getting the same `balance` / `locked` values.
   */
  private mapV3StxBalance(v3: V3StxBalance): StxBalance {
    return {
      balance: v3.balance,
      locked: v3.locked?.amount ?? "0",
      lock_height: v3.locked?.stacks_lock_height ?? 0,
      lock_tx_id: v3.locked?.lock_tx_id ?? "",
      burnchain_lock_height: v3.locked?.burn_lock_height ?? 0,
      burnchain_unlock_height: v3.locked?.burn_unlock_height ?? 0,
    };
  }

  /**
   * Walk a cursor-paginated v3 list endpoint until `cursor.next` is null.
   * `path` is the first page (with `limit` already set). Caps at 100 pages
   * as a safety net.
   */
  private async fetchAllV3Pages<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let nextPath: string | null = path;
    for (let page = 0; page < 100 && nextPath; page++) {
      const data = await this.fetch<V3CursorPage<T>>(nextPath);
      items.push(...data.results);
      const cursor = data.cursor?.next;
      if (!cursor) break;
      // Follow the cursor on the same endpoint, preserving the limit.
      const url: URL = new URL(nextPath, "http://localhost");
      url.searchParams.set("cursor", cursor);
      nextPath = `${url.pathname}?${url.searchParams.toString()}`;
    }
    return items;
  }

  async getStxBalance(address: string): Promise<StxBalance> {
    const v3 = await this.fetch<V3StxBalance>(
      `/extended/v3/principals/${address}/balances/stx`
    );
    return this.mapV3StxBalance(v3);
  }

  async getAccountBalances(address: string): Promise<AccountBalances> {
    const [stx, ft, nft] = await Promise.all([
      this.fetch<V3StxBalance>(`/extended/v3/principals/${address}/balances/stx`),
      this.fetchAllV3Pages<V3FtBalance>(
        `/extended/v3/principals/${address}/balances/ft?limit=50`
      ),
      this.fetchAllV3Pages<V3NftBalance>(
        `/extended/v3/principals/${address}/balances/nft?limit=50`
      ),
    ]);

    const fungible_tokens: Record<string, TokenBalance> = {};
    for (const row of ft) {
      fungible_tokens[row.asset_identifier] = { balance: row.balance };
    }

    // v3 returns one row per owned NFT instance; aggregate into the
    // per-asset count callers used to get from v1.
    const non_fungible_tokens: Record<string, { count: number }> = {};
    for (const row of nft) {
      const entry = non_fungible_tokens[row.asset_identifier] ?? { count: 0 };
      entry.count += 1;
      non_fungible_tokens[row.asset_identifier] = entry;
    }

    return {
      stx: this.mapV3StxBalance(stx),
      fungible_tokens,
      non_fungible_tokens,
    };
  }

  /**
   * Map one v3 principal-transaction row onto the v1-shaped `Transaction`
   * callers expect. Fields v3 summaries do not carry (`receipt_time`,
   * `post_condition_mode`, `anchor_mode`, `tx_result`) stay unset — see the
   * `Transaction` docs.
   */
  private mapV3PrincipalTransaction(item: V3PrincipalTransaction): Transaction {
    const t = item.transaction;
    return {
      tx_id: t.tx_id,
      nonce: t.sender.nonce,
      fee_rate: t.fee_rate,
      sender_address: t.sender.address,
      sponsored: t.sponsor !== null,
      tx_status: t.status,
      tx_type: t.type,
      block_hash: t.block?.hash,
      block_height: t.block?.height,
      burn_block_time: t.bitcoin_block?.time,
    };
  }

  async getAccountTransactions(
    address: string,
    options?: { limit?: number; offset?: number; type?: string[] }
  ): Promise<{ limit: number; offset: number; total: number; results: Transaction[] }> {
    const limit = options?.limit ?? 20;
    const offset = options?.offset ?? 0;
    const types = options?.type;

    // v3 has no `offset`: walk the cursor, skipping `offset` rows.
    // v3 also ignores the `type` filter on this endpoint (verified live
    // 2026-12-04: `?type=smart_contract` returned unfiltered totals), so
    // `type` is applied client-side; `total` is the unfiltered count.
    const pageSize = Math.min(Math.max(limit, 1), 50);
    const results: Transaction[] = [];
    let total = 0;
    let cursor: string | null = null;
    let skipped = 0;
    for (let page = 0; page < 100; page++) {
      const params = new URLSearchParams();
      params.set("limit", String(pageSize));
      if (cursor) params.set("cursor", cursor);
      const data = await this.fetch<V3CursorPage<V3PrincipalTransaction>>(
        `/extended/v3/principals/${address}/transactions?${params.toString()}`
      );
      total = data.total;
      for (const item of data.results) {
        const tx = this.mapV3PrincipalTransaction(item);
        if (types && types.length > 0 && !types.includes(tx.tx_type)) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        results.push(tx);
        if (results.length >= limit) break;
      }
      if (results.length >= limit) break;
      cursor = data.cursor?.next ?? null;
      if (!cursor) break;
    }
    return { limit, offset, total, results };
  }

  async getAccountNonce(address: string): Promise<number> {
    const info = await this.getAccountInfo(address);
    return info.nonce;
  }

  async getNonceInfo(address: string): Promise<NonceInfo> {
    const v3 = await this.fetch<V3Nonces>(
      `/extended/v3/principals/${address}/nonces`
    );
    return {
      // v3 reports `null` when the principal never transacted; v1 used -1
      // as the "no executed tx yet" sentinel for last_executed_tx_nonce.
      last_mempool_tx_nonce: v3.mempool?.last_nonce ?? null,
      last_executed_tx_nonce: v3.last_confirmed_nonce ?? -1,
      possible_next_nonce: v3.next_nonce,
      detected_missing_nonces: v3.mempool?.missing_nonces ?? [],
      detected_mempool_nonces: v3.mempool?.pending_nonces ?? [],
    };
  }

  // ==========================================================================
  // Token Operations
  // ==========================================================================

  async getTokenBalance(address: string, contractId: string): Promise<string> {
    const balances = await this.getAccountBalances(address);
    const tokenKey = Object.keys(balances.fungible_tokens).find(
      (key) => key.startsWith(contractId + "::") || key === contractId
    );
    if (!tokenKey) {
      return "0";
    }
    return balances.fungible_tokens[tokenKey].balance;
  }

  async getTokenMetadata(contractId: string): Promise<TokenMetadata | null> {
    try {
      return await this.fetch<TokenMetadata>(`/metadata/v1/ft/${contractId}`);
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  async getTokenHolders(
    contractId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: Array<{ address: string; balance: string }> }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/tokens/ft/${contractId}/holders${query}`);
  }

  async getUserTokens(address: string): Promise<FungibleTokenHolding[]> {
    const balances = await this.getAccountBalances(address);
    return Object.entries(balances.fungible_tokens).map(([asset_identifier, data]) => ({
      asset_identifier,
      balance: data.balance,
    }));
  }

  // ==========================================================================
  // NFT Operations
  // ==========================================================================

  async getNftHoldings(
    address: string,
    options?: { limit?: number; offset?: number; asset_identifiers?: string[] }
  ): Promise<{ limit: number; offset: number; total: number; results: NftHolding[] }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());
    if (options?.asset_identifiers) {
      options.asset_identifiers.forEach((id) => params.append("asset_identifiers", id));
    }

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/tokens/nft/holdings${query}&principal=${address}`);
  }

  async getNftEvents(
    contractId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: NftEvent[] }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/tokens/nft/history${query}&asset_identifier=${contractId}`);
  }

  async getNftMetadata(contractId: string, tokenId: number): Promise<unknown> {
    return this.fetch(`/metadata/v1/nft/${contractId}/${tokenId}`);
  }

  // ==========================================================================
  // Contract Operations
  // ==========================================================================

  async getContractInfo(contractId: string): Promise<ContractInfo> {
    return this.fetch<ContractInfo>(`/extended/v1/contract/${contractId}`);
  }

  async getContractInterface(contractId: string): Promise<ContractInterface> {
    const { address, name } = parseContractId(contractId);
    return this.fetch<ContractInterface>(`/v2/contracts/interface/${address}/${name}`);
  }

  async getContractSource(contractId: string): Promise<{ source: string; publish_height: number }> {
    const { address, name } = parseContractId(contractId);
    return this.fetch(`/v2/contracts/source/${address}/${name}`);
  }

  async callReadOnlyFunction(
    contractId: string,
    functionName: string,
    functionArgs: ClarityValue[],
    senderAddress: string
  ): Promise<{ okay: boolean; result?: string; cause?: string }> {
    const { address, name } = parseContractId(contractId);

    const body = {
      sender: senderAddress,
      arguments: functionArgs.map((arg) => {
        const serialized = serializeCV(arg);
        // serializeCV returns hex string in newer versions, Uint8Array in older
        if (typeof serialized === "string") {
          return serialized;
        }
        return Buffer.from(serialized).toString("hex");
      }),
    };

    return this.fetch(`/v2/contracts/call-read/${address}/${name}/${functionName}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async getContractEvents(
    contractId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; results: unknown[] }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/contract/${contractId}/events${query}`);
  }

  // ==========================================================================
  // Transaction Operations
  // ==========================================================================

  async getTransaction(txid: string): Promise<Transaction> {
    return this.fetch<Transaction>(`/extended/v1/tx/${txid}`);
  }

  async getTransactionStatus(txid: string): Promise<{
    status: string;
    block_height?: number;
    tx_result?: unknown;
  }> {
    try {
      const tx = await this.getTransaction(txid);
      return {
        status: tx.tx_status,
        block_height: tx.block_height,
        tx_result: tx.tx_result,
      };
    } catch (error) {
      if (error instanceof Error && error.message.includes("404")) {
        return { status: "pending" };
      }
      throw error;
    }
  }

  async searchTransactions(
    query: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ results: Transaction[] }> {
    const params = new URLSearchParams();
    params.set("query", query);
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    return this.fetch(`/extended/v1/search?${params.toString()}`);
  }

  async getMempoolTransactions(
    options?: { sender_address?: string; recipient_address?: string; limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: MempoolTransaction[] }> {
    const params = new URLSearchParams();
    if (options?.sender_address) params.set("sender_address", options.sender_address);
    if (options?.recipient_address) params.set("recipient_address", options.recipient_address);
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/tx/mempool${query}`);
  }

  async estimateFee(txPayload: string): Promise<FeeEstimation> {
    return this.fetch("/v2/fees/transaction", {
      method: "POST",
      body: JSON.stringify({ transaction_payload: txPayload }),
    });
  }

  /**
   * Get fee priorities from the mempool.
   * Returns estimated fees (in micro-STX) for different priority levels
   * and transaction types.
   *
   * Cached for 60 seconds to reduce API load.
   */
  async getMempoolFees(): Promise<MempoolFeeResponse> {
    const now = Date.now();
    if (this.mempoolFeesCache && now < this.mempoolFeesCache.expires) {
      return this.mempoolFeesCache.data;
    }

    const data = await this.fetch<MempoolFeeResponse>("/extended/v2/mempool/fees");
    this.mempoolFeesCache = { data, expires: now + 60000 }; // 60s TTL
    return data;
  }

  // ==========================================================================
  // Block Operations
  // ==========================================================================

  async getBlockByHeight(height: number): Promise<BlockInfo> {
    return this.fetch<BlockInfo>(`/extended/v1/block/by_height/${height}`);
  }

  async getBlockByHash(hash: string): Promise<BlockInfo> {
    return this.fetch<BlockInfo>(`/extended/v1/block/${hash}`);
  }

  async getLatestBlock(): Promise<BlockInfo> {
    const response = await this.fetch<{ results: BlockInfo[] }>("/extended/v1/block?limit=1");
    if (!response.results.length) {
      throw new Error("No blocks found");
    }
    return response.results[0];
  }

  async getBlocks(
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: BlockInfo[] }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v1/block${query}`);
  }

  // ==========================================================================
  // Stacking / PoX Operations
  // ==========================================================================

  async getPoxInfo(): Promise<PoxInfo> {
    return this.fetch<PoxInfo>("/v2/pox");
  }

  async getStackerInfo(address: string): Promise<unknown> {
    return this.fetch(
      `/extended/v3/principals/${address}/transfers/stx/inbound`
    );
  }

  // ==========================================================================
  // BNS Operations
  // ==========================================================================

  async getBnsNameInfo(name: string): Promise<BnsName> {
    return this.fetch<BnsName>(`/v1/names/${name}`);
  }

  async getBnsNamesOwnedByAddress(
    address: string
  ): Promise<{ names: string[] }> {
    return this.fetch(`/v1/addresses/stacks/${address}`);
  }

  async getBnsNamePrice(name: string): Promise<{ units: string; amount: string }> {
    const [namespace] = name.split(".").reverse();
    return this.fetch(`/v2/prices/names/${namespace}/${name}`);
  }

  async resolveBnsName(name: string): Promise<string | null> {
    try {
      const info = await this.getBnsNameInfo(name);
      return info.address;
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  // ==========================================================================
  // Network Status
  // ==========================================================================

  async getNetworkStatus(): Promise<{
    server_version: string;
    status: string;
    chain_tip: {
      block_height: number;
      block_hash: string;
      index_block_hash: string;
      microblock_hash: string;
      microblock_sequence: number;
    };
  }> {
    return this.fetch("/extended/v1/status");
  }

  async getCoreApiInfo(): Promise<{
    peer_version: number;
    pox_consensus: string;
    burn_block_height: number;
    stable_pox_consensus: string;
    stable_burn_block_height: number;
    server_version: string;
    network_id: number;
    parent_network_id: number;
    stacks_tip_height: number;
    stacks_tip: string;
    stacks_tip_consensus_hash: string;
    genesis_chainstate_hash: string;
  }> {
    return this.fetch("/v2/info");
  }
}

// ============================================================================
// Helper Functions
// ============================================================================

let _hiroApiInstance: HiroApiService | null = null;

export function getHiroApi(network: Network): HiroApiService {
  if (!_hiroApiInstance || _hiroApiInstance["network"] !== network) {
    _hiroApiInstance = new HiroApiService(network);
  }
  return _hiroApiInstance;
}

export async function getStxBalance(
  address: string,
  network: Network
): Promise<{ stx: string; stxLocked: string }> {
  const api = getHiroApi(network);
  const balance = await api.getStxBalance(address);
  return {
    stx: balance.balance,
    stxLocked: balance.locked,
  };
}

export async function getTransactionStatus(
  txid: string,
  network: Network
): Promise<{ status: string; block_height?: number; tx_result?: unknown }> {
  const api = getHiroApi(network);
  return api.getTransactionStatus(txid);
}

// ============================================================================
// BNS V2 API Service (for .btc names)
// ============================================================================

const BNSV2_API_URL = "https://api.bnsv2.com";

export class BnsV2ApiService {
  private baseUrl: string;

  constructor() {
    this.baseUrl = BNSV2_API_URL;
  }

  private async fetch<T>(path: string, options?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options?.headers,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new HiroApiError(
        `BNS V2 API error (${response.status}): ${errorText}`,
        response.status
      );
    }

    return response.json();
  }

  /**
   * Get BNS V2 name info
   */
  async getNameInfo(name: string): Promise<BnsV2NameResponse> {
    const fullName = name.endsWith(".btc") ? name : `${name}.btc`;
    return this.fetch<BnsV2NameResponse>(`/names/${fullName}`);
  }

  /**
   * Get names owned by an address
   */
  async getNamesOwnedByAddress(address: string): Promise<BnsV2NamesOwnedResponse> {
    return this.fetch<BnsV2NamesOwnedResponse>(`/names/address/${address}/valid`);
  }

  /**
   * Check if a name exists (is registered)
   */
  async nameExists(name: string): Promise<boolean> {
    try {
      const info = await this.getNameInfo(name);
      return info.status === "active" && info.data.is_valid && !info.data.revoked;
    } catch (error) {
      if (error instanceof Error && error.message.includes("404")) {
        return false;
      }
      if (error instanceof Error && error.message.includes("Name not found")) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Resolve a name to an address
   */
  async resolveName(name: string): Promise<string | null> {
    try {
      const info = await this.getNameInfo(name);
      if (info.status === "active" && info.data.is_valid && !info.data.revoked) {
        return info.data.owner;
      }
      return null;
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }
}

// BNS V2 singleton
let _bnsV2ApiInstance: BnsV2ApiService | null = null;

export function getBnsV2Api(): BnsV2ApiService {
  if (!_bnsV2ApiInstance) {
    _bnsV2ApiInstance = new BnsV2ApiService();
  }
  return _bnsV2ApiInstance;
}
