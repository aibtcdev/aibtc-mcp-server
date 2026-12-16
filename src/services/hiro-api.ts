import { ClarityValue, serializeCV, principalCV, hexToCV, cvToJSON, cvToString } from "@stacks/transactions";
import { getApiBaseUrl, type Network } from "../config/networks.js";
import { parseContractId } from "../config/contracts.js";
import { getHiroApiKey, getStacksApiUrl } from "../utils/storage.js";
import { timedFetch } from "../utils/http.js";

// ============================================================================
// Types
// ============================================================================

/**
 * Custom error for Hiro API rate limit responses (429)
 */
export class HiroApiRateLimitError extends Error {
  constructor(
    message: string,
    /** Hiro's Retry-After, or null when the response had none. */
    public readonly retryAfterSeconds: number | null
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

/**
 * Resolve the Hiro API key (stored key first, then HIRO_API_KEY) and the header
 * to send it in. Hiro reads the key from `x-api-key`
 * (https://docs.hiro.so/en/resources/guides/api-keys). The key is attached only
 * when the request goes to a hiro.so host, so a custom Stacks API URL
 * (set_stacks_api_url) never receives it.
 */
async function hiroKeyHeaders(
  url: string
): Promise<{ headers: Record<string, string>; keySource: "stored" | "env" | null }> {
  const host = new URL(url).hostname;
  if (host !== "hiro.so" && !host.endsWith(".hiro.so")) {
    return { headers: {}, keySource: null };
  }
  const stored = await getHiroApiKey();
  const apiKey = stored || process.env.HIRO_API_KEY || "";
  if (!apiKey) return { headers: {}, keySource: null };
  return { headers: { "x-api-key": apiKey }, keySource: stored ? "stored" : "env" };
}

/**
 * Message for a 401/403 on a request that carried a Hiro key: Hiro refuses an
 * invalid or revoked key outright, so the key is the likely cause.
 */
function hiroKeyRejectedMessage(
  status: number,
  body: string,
  keySource: "stored" | "env"
): string {
  const where =
    keySource === "stored"
      ? "the key saved in ~/.aibtc/config.json (replace it with set_hiro_api_key or remove it with delete_hiro_api_key)"
      : "the HIRO_API_KEY environment variable (fix or unset it in the MCP client config)";
  return `Hiro API error (${status}): ${body}. Hiro rejected the API key: check ${where}. Requests without a key work at the public rate limit.`;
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

export interface StxBalance {
  balance: string;
  /** Not reported by the v3 principals API; always "0". */
  total_sent: string;
  /** Not reported by the v3 principals API; always "0". */
  total_received: string;
  locked: string;
  lock_height: number;
  lock_tx_id: string;
  burnchain_lock_height: number;
  burnchain_unlock_height: number;
}

export interface TokenBalance {
  balance: string;
  /** Not reported by the v3 principals API; always "0". */
  total_sent: string;
  /** Not reported by the v3 principals API; always "0". */
  total_received: string;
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

export interface AccountBalances {
  stx: StxBalance;
  fungible_tokens: Record<string, TokenBalance>;
  non_fungible_tokens: Record<string, { count: number; total_sent: number; total_received: number }>;
}

export interface Transaction {
  tx_id: string;
  nonce: number;
  fee_rate: string;
  sender_address: string;
  sponsored: boolean;
  post_condition_mode: string;
  post_conditions: unknown[];
  anchor_mode: string;
  tx_status: string;
  receipt_time: number;
  receipt_time_iso: string;
  tx_type: string;
  block_hash?: string;
  block_height?: number;
  burn_block_time?: number;
  canonical?: boolean;
  tx_result?: {
    hex: string;
    repr: string;
  };
  contract_call?: { contract_id: string; function_name: string };
  token_transfer?: { recipient: string; amount: string; memo?: { hex: string; repr: string } };
  /** The node's reason for an aborted transaction (v3 `vm_error`). */
  vm_error?: string | null;
}

// ============================================================================
// v3 principals API response shapes (only the fields we read)
// https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration
// ============================================================================

export interface V3Cursor {
  next: string | null;
  previous: string | null;
  current: string | null;
}

export interface V3Page<T> {
  limit: number;
  total: number;
  cursor: V3Cursor;
  results: T[];
}

export interface V3StxBalance {
  balance: string;
  available?: string;
  locked: {
    amount: string;
    lock_tx_id: string;
    stacks_lock_height: number;
    burn_lock_height: number;
    burn_unlock_height: number;
  } | null;
  mempool: {
    estimated_balance: string;
    inbound: string;
    outbound: string;
  } | null;
}

export interface V3Nonces {
  next_nonce: number;
  last_confirmed_nonce: number | null;
  mempool: {
    last_nonce: number | null;
    pending_nonces: number[];
    missing_nonces: number[];
  } | null;
}

export interface V3PrincipalTransaction {
  transaction: {
    tx_id: string;
    sender: { address: string; nonce: number };
    sponsor: { address: string; nonce: number } | null;
    fee_rate: string;
    block?: { height: number; hash: string; time: number; time_iso: string } | null;
    bitcoin_block?: { height: number; time: number; time_iso: string } | null;
    status: string;
    type: string;
  };
}

/** One row of `get_account_transactions`, mapped from the v3 principal transaction list. */
export interface AccountTransaction {
  tx_id: string;
  nonce: number;
  fee_rate: string;
  sender_address: string;
  sponsored: boolean;
  tx_status: string;
  tx_type: string;
  block_hash?: string;
  block_height?: number;
  burn_block_time?: number;
}

/** v3 caps: list routes (balances, holders, NFT history) take limit <= 200, /transactions takes limit <= 50. */
const V3_FT_PAGE_LIMIT = 200;
const V3_TX_PAGE_LIMIT = 50;

/** Page bound for the cursor walk in getMempoolTransactions (50 rows/page). */
const MEMPOOL_SCAN_PAGES = 20;

export function mapV3StxBalance(v3: V3StxBalance): StxBalance {
  return {
    balance: v3.balance,
    total_sent: "0",
    total_received: "0",
    locked: v3.locked?.amount ?? "0",
    lock_height: v3.locked?.stacks_lock_height ?? 0,
    lock_tx_id: v3.locked?.lock_tx_id ?? "",
    burnchain_lock_height: v3.locked?.burn_lock_height ?? 0,
    burnchain_unlock_height: v3.locked?.burn_unlock_height ?? 0,
  };
}

export function mapV3Nonces(v3: V3Nonces): NonceInfo {
  return {
    last_mempool_tx_nonce: v3.mempool?.last_nonce ?? null,
    last_executed_tx_nonce: v3.last_confirmed_nonce ?? -1,
    possible_next_nonce: v3.next_nonce,
    detected_missing_nonces: v3.mempool?.missing_nonces ?? [],
    detected_mempool_nonces: v3.mempool?.pending_nonces ?? [],
  };
}

export function mapV3PrincipalTransaction(row: V3PrincipalTransaction): AccountTransaction {
  const tx = row.transaction;
  return {
    tx_id: tx.tx_id,
    nonce: tx.sender.nonce,
    fee_rate: tx.fee_rate,
    sender_address: tx.sender.address,
    sponsored: tx.sponsor !== null && tx.sponsor !== undefined,
    tx_status: tx.status,
    tx_type: tx.type,
    block_hash: tx.block?.hash,
    block_height: tx.block?.height,
    burn_block_time: tx.bitcoin_block?.time,
  };
}

/** One row of v3 `/extended/v3/mempool/transactions` (and the per-principal variant). */
export interface V3MempoolTransaction {
  tx_id: string;
  sender: { address: string; nonce: number };
  sponsor: { address: string; nonce: number } | null;
  fee_rate: string;
  receipt_time: number;
  receipt_time_iso: string;
  status: string;
  type: string;
  token_transfer?: { recipient: string; amount: string; memo?: { hex: string; repr: string } };
  contract_call?: { contract_id: string; function_name: string };
}

/** v3 `/extended/v3/transactions/{tx_id}` detail (with result/post_conditions included). */
export interface V3TransactionDetail extends V3MempoolTransaction {
  block?: { height: number; hash: string; time: number; time_iso: string } | null;
  bitcoin_block?: { height: number; time: number; time_iso: string } | null;
  post_condition_mode?: string;
  post_conditions?: unknown[];
  result?: { hex: string; repr: string };
  vm_error?: string | null;
}

export function mapV3MempoolTransaction(v3: V3MempoolTransaction): MempoolTransaction {
  return {
    tx_id: v3.tx_id,
    tx_status: v3.status,
    tx_type: v3.type,
    receipt_time: v3.receipt_time,
    receipt_time_iso: v3.receipt_time_iso,
    fee_rate: v3.fee_rate,
    sender_address: v3.sender.address,
    nonce: v3.sender.nonce,
    sponsored: v3.sponsor !== null && v3.sponsor !== undefined,
    sponsor_address: v3.sponsor?.address,
    sponsor_nonce: v3.sponsor?.nonce,
  };
}

export function mapV3TransactionDetail(v3: V3TransactionDetail): Transaction {
  return {
    tx_id: v3.tx_id,
    nonce: v3.sender.nonce,
    fee_rate: v3.fee_rate,
    sender_address: v3.sender.address,
    sponsored: v3.sponsor !== null && v3.sponsor !== undefined,
    // Reported by v3 when post_conditions are included, which getTransaction always requests.
    post_condition_mode: v3.post_condition_mode ?? "deny",
    post_conditions: v3.post_conditions ?? [],
    // Not reported by v3: microblock anchoring was retired with Nakamoto, so
    // every transaction anchors in a tenure.
    anchor_mode: "any",
    tx_status: v3.status,
    // Pending transactions carry receipt_time; confirmed ones only carry block time.
    receipt_time: v3.receipt_time ?? v3.block?.time ?? 0,
    receipt_time_iso: v3.receipt_time_iso ?? v3.block?.time_iso ?? "",
    tx_type: v3.type,
    block_hash: v3.block?.hash,
    block_height: v3.block?.height,
    burn_block_time: v3.bitcoin_block?.time,
    // v3 only serves the canonical chain.
    canonical: v3.block ? true : undefined,
    tx_result: v3.result,
    contract_call: v3.contract_call,
    token_transfer: v3.token_transfer,
    vm_error: v3.vm_error,
  };
}

export interface ContractInfo {
  tx_id: string;
  contract_id: string;
  block_height: number;
}

/** v3 `/extended/v3/smart-contracts/{contract_id}`. */
export interface V3SmartContract {
  contract_id: string;
  clarity_version: number;
  tx_id: string;
  block: { height: number; hash: string; time: number; time_iso: string };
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
  burn_block_hash?: string;
  burn_block_height: number;
  /** Absent on v3 list rows, which carry no bitcoin_block time. */
  burn_block_time?: number;
  /** Absent on v3 list rows. */
  parent_block_hash?: string;
  tx_count: number;
  /** execution_cost_* are absent on v3 list rows. */
  execution_cost_read_count?: number;
  execution_cost_read_length?: number;
  execution_cost_runtime?: number;
  execution_cost_write_count?: number;
  execution_cost_write_length?: number;
}

/** One row of v3 `/extended/v3/blocks` (list rows omit parent_block and execution_cost). */
export interface V3Block {
  height: number;
  hash: string;
  index_hash: string;
  time: number;
  time_iso: string;
  tx_count: number;
  bitcoin_block: { height: number; hash?: string; time?: number; time_iso?: string };
  parent_block?: { hash: string; index_hash: string };
  execution_cost?: {
    read_count: number;
    read_length: number;
    runtime: number;
    write_count: number;
    write_length: number;
  };
}

export function mapV3Block(v3: V3Block): BlockInfo {
  return {
    hash: v3.hash,
    height: v3.height,
    // v3 only serves the canonical chain.
    canonical: true,
    burn_block_hash: v3.bitcoin_block.hash,
    burn_block_height: v3.bitcoin_block.height,
    burn_block_time: v3.bitcoin_block.time,
    parent_block_hash: v3.parent_block?.hash,
    tx_count: v3.tx_count,
    execution_cost_read_count: v3.execution_cost?.read_count,
    execution_cost_read_length: v3.execution_cost?.read_length,
    execution_cost_runtime: v3.execution_cost?.runtime,
    execution_cost_write_count: v3.execution_cost?.write_count,
    execution_cost_write_length: v3.execution_cost?.write_length,
  };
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
}

/** One row of v3 `/extended/v3/tokens/nft/{asset_identifier}/{value}/history`. */
export interface NftHistoryEvent {
  /** null on a mint. */
  sender: string | null;
  /** null on a burn. */
  recipient: string | null;
  transaction: { tx_id: string; event_index: number };
  block: { height: number; hash: string; time: number; time_iso: string };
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

/** The longest Retry-After (seconds) worth sleeping through before retrying. */
const HIRO_MAX_RETRY_WAIT_S = 10;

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
    const baseUrl = (await getStacksApiUrl()) || this.defaultBaseUrl;
    const url = `${baseUrl}${path}`;
    const key = await hiroKeyHeaders(url);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...key.headers,
      ...(options?.headers as Record<string, string>),
    };
    const response = await timedFetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      if (response.status === 429) {
        const parsed = parseInt(response.headers.get("Retry-After") ?? "", 10);
        const retryAfterSeconds = isNaN(parsed) ? null : parsed;
        const keyHint = key.keySource
          ? ""
          : ". Call set_hiro_api_key (or set HIRO_API_KEY in the MCP client's env) for higher rate limits.";
        throw new HiroApiRateLimitError(
          `Hiro API rate limit exceeded${retryAfterSeconds === null ? "" : `. Retry after ${retryAfterSeconds}s`}${keyHint}`,
          retryAfterSeconds
        );
      }

      const errorText = await response.text();
      throw new HiroApiError(
        key.keySource && (response.status === 401 || response.status === 403)
          ? hiroKeyRejectedMessage(response.status, errorText, key.keySource)
          : `Hiro API error (${response.status}): ${errorText}`,
        response.status
      );
    }

    return response.json();
  }

  /**
   * Fetch data from the Hiro API with automatic retry on rate limits.
   * Retries up to 3 times with backoff (1s, 2s, 4s) when Hiro asks for a
   * short wait (Retry-After up to HIRO_MAX_RETRY_WAIT_S). A longer wait is
   * returned at once as Hiro's rate-limit error: sleeping through it would
   * outlast the MCP client's wait for the tool.
   */
  private async fetch<T>(path: string, options?: RequestInit): Promise<T> {
    const backoffDelays = [1000, 2000, 4000];
    const maxAttempts = backoffDelays.length + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        return await this.attemptFetch<T>(path, options);
      } catch (error) {
        if (
          !(error instanceof HiroApiRateLimitError) ||
          attempt === maxAttempts - 1 ||
          (error.retryAfterSeconds ?? 0) > HIRO_MAX_RETRY_WAIT_S
        ) {
          throw error;
        }

        // No Retry-After: the backoff alone sets the wait.
        const retryAfterMs = (error.retryAfterSeconds ?? 0) * 1000;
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

  async getStxBalance(address: string): Promise<StxBalance> {
    const v3 = await this.fetch<V3StxBalance>(
      `/extended/v3/principals/${address}/balances/stx`
    );
    return mapV3StxBalance(v3);
  }

  /**
   * Every fungible token balance for a principal. The v3 list is cursor
   * paginated, so this follows `cursor.next` until it runs out.
   */
  async getFungibleTokenBalances(address: string): Promise<FungibleTokenHolding[]> {
    const holdings: FungibleTokenHolding[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: V3_FT_PAGE_LIMIT.toString() });
      if (cursor) params.set("cursor", cursor);
      const page: V3Page<FungibleTokenHolding> = await this.fetch<V3Page<FungibleTokenHolding>>(
        `/extended/v3/principals/${address}/balances/ft?${params.toString()}`
      );
      for (const { asset_identifier, balance } of page.results) {
        holdings.push({ asset_identifier, balance });
      }
      const next: string | null = page.cursor?.next ?? null;
      // Stop if the API hands back the cursor we just used, so a bad page can't loop forever.
      cursor = next && next !== cursor ? next : null;
    } while (cursor);
    return holdings;
  }

  /**
   * STX and fungible token balances in the v1 `/balances` shape, built from the
   * v3 `/balances/stx` and `/balances/ft` endpoints. NFT counts are not
   * included (v3 lists NFT instances separately); use getNftHoldings for those.
   */
  async getAccountBalances(address: string): Promise<AccountBalances> {
    const [stx, fts] = await Promise.all([
      this.getStxBalance(address),
      this.getFungibleTokenBalances(address),
    ]);
    const fungible_tokens: Record<string, TokenBalance> = {};
    for (const { asset_identifier, balance } of fts) {
      fungible_tokens[asset_identifier] = { balance, total_sent: "0", total_received: "0" };
    }
    return { stx, fungible_tokens, non_fungible_tokens: {} };
  }

  /**
   * Transactions that involve a principal, newest first.
   *
   * v3 pages by cursor and has no offset, so an offset is applied by walking
   * pages and skipping rows. v3 has no type filter on this route either, so
   * `type` is applied to the rows that come back.
   */
  async getAccountTransactions(
    address: string,
    options?: { limit?: number; offset?: number; type?: string[] }
  ): Promise<{ limit: number; offset: number; total: number; results: AccountTransaction[] }> {
    const limit = options?.limit ?? 20;
    const offset = options?.offset ?? 0;
    const types = options?.type?.length ? new Set(options.type) : null;

    const results: AccountTransaction[] = [];
    let skipped = 0;
    let total = 0;
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: V3_TX_PAGE_LIMIT.toString() });
      if (cursor) params.set("cursor", cursor);
      const page: V3Page<V3PrincipalTransaction> = await this.fetch<V3Page<V3PrincipalTransaction>>(
        `/extended/v3/principals/${address}/transactions?${params.toString()}`
      );
      total = page.total;
      for (const row of page.results) {
        const tx = mapV3PrincipalTransaction(row);
        if (types && !types.has(tx.tx_type)) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        results.push(tx);
        if (results.length >= limit) break;
      }
      const next: string | null = page.cursor?.next ?? null;
      cursor = results.length < limit && next && next !== cursor ? next : null;
    } while (cursor);

    return { limit, offset, total, results };
  }

  async getAccountNonce(address: string): Promise<number> {
    const info = await this.getAccountInfo(address);
    return info.nonce;
  }

  async getNonceInfo(address: string): Promise<NonceInfo> {
    const v3 = await this.fetch<V3Nonces>(`/extended/v3/principals/${address}/nonces`);
    return mapV3Nonces(v3);
  }

  // ==========================================================================
  // Token Operations
  // ==========================================================================

  /**
   * Balance of one fungible token. A full `contract::asset` id, or a contract
   * that defines one token (or one named after the contract), is read from
   * the address's holdings by exact match. A contract that defines several
   * (sbtc-token: sbtc-token + sbtc-token-locked; token-alex: alex +
   * alex-locked) is asked through its SIP-010 get-balance, since which one is
   * "the" balance is the contract's to say; a prefix match took whichever
   * Hiro listed first.
   */
  async getTokenBalance(address: string, contractId: string): Promise<string> {
    let assetId = contractId;
    if (!contractId.includes("::")) {
      const { name: contractName } = parseContractId(contractId);
      const iface = await this.getContractInterface(contractId);
      const names = iface.fungible_tokens.map((t) => t.name);
      if (names.length === 0) throw new Error(`${contractId} defines no fungible token.`);
      if (names.length === 1) assetId = `${contractId}::${names[0]}`;
      else if (names.includes(contractName)) assetId = `${contractId}::${contractName}`;
      else return this.sip010Balance(contractId, address);
    }
    const holdings = await this.getFungibleTokenBalances(address);
    const holding = holdings.find((h) => h.asset_identifier === assetId);
    return holding ? holding.balance : "0";
  }

  /** SIP-010 get-balance, read from the contract: `(ok uint)`. */
  private async sip010Balance(contractId: string, address: string): Promise<string> {
    const read = await this.callReadOnlyFunction(contractId, "get-balance", [principalCV(address)], address);
    if (!read.okay || !read.result) {
      throw new Error(`${contractId} get-balance failed: ${read.cause ?? "no result"}`);
    }
    const value = cvToJSON(hexToCV(read.result));
    if (!value.success || value.value?.type !== "uint") {
      throw new Error(`${contractId} get-balance returned ${cvToString(hexToCV(read.result))}, not (ok uint).`);
    }
    return String(value.value.value);
  }

  async getTokenMetadata(contractId: string): Promise<TokenMetadata | null> {
    try {
      return await this.fetch<TokenMetadata>(`/metadata/v1/ft/${contractId}`);
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  /**
   * Holders of a fungible token, largest balance first (v3
   * `/extended/v3/tokens/ft/{asset_identifier}/holders`). Takes a contract id
   * or a full `contract::asset` identifier. Zero balances are not listed.
   */
  async getTokenHolders(
    contractOrAssetId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: Array<{ address: string; balance: string }> }> {
    const assetId = await this.resolveAssetIdentifier(contractOrAssetId, "ft");
    const page = await this.fetchV3Window<{ principal: string; balance: string }>(
      `/extended/v3/tokens/ft/${assetId}/holders`,
      options
    );
    return {
      ...page,
      results: page.results.map(({ principal, balance }) => ({ address: principal, balance })),
    };
  }

  async getUserTokens(address: string): Promise<FungibleTokenHolding[]> {
    return this.getFungibleTokenBalances(address);
  }

  // ==========================================================================
  // NFT Operations
  // ==========================================================================

  /**
   * NFTs held by a principal, one entry per token (v3
   * `/extended/v3/principals/{principal}/balances/nft`). `collection` filters
   * to one collection: a contract id or a full `contract::asset` identifier.
   */
  async getNftHoldings(
    address: string,
    options?: { limit?: number; offset?: number; collection?: string }
  ): Promise<{ limit: number; offset: number; total: number; results: NftHolding[] }> {
    const query: Record<string, string> = {};
    if (options?.collection) {
      query.asset_identifier = await this.resolveAssetIdentifier(options.collection, "nft");
    }
    const page = await this.fetchV3Window<NftHolding>(
      `/extended/v3/principals/${address}/balances/nft`,
      options,
      query
    );
    return {
      ...page,
      results: page.results.map(({ asset_identifier, value }) => ({ asset_identifier, value })),
    };
  }

  /**
   * Ownership history of one NFT, newest first (v3
   * `/extended/v3/tokens/nft/{asset_identifier}/{value}/history`). `tokenId` is
   * the SIP-009 uint id.
   */
  async getNftHistory(
    contractOrAssetId: string,
    tokenId: number,
    options?: { limit?: number; offset?: number }
  ): Promise<{ assetIdentifier: string; limit: number; offset: number; total: number; results: NftHistoryEvent[] }> {
    const assetIdentifier = await this.resolveAssetIdentifier(contractOrAssetId, "nft");
    const page = await this.fetchV3Window<NftHistoryEvent>(
      `/extended/v3/tokens/nft/${assetIdentifier}/${tokenId}/history`,
      options
    );
    return { assetIdentifier, ...page };
  }

  /**
   * Full `contract::asset` identifier for a token. A contract id is resolved
   * from the contract interface: its only token of the kind, or, when it
   * defines several, the one named like the contract (sBTC defines
   * `sbtc-token` and `sbtc-token-locked`; the token is `sbtc-token::sbtc-token`).
   * Otherwise the caller has to name the asset.
   */
  async resolveAssetIdentifier(contractOrAssetId: string, kind: "ft" | "nft"): Promise<string> {
    if (contractOrAssetId.includes("::")) return contractOrAssetId;
    const { name: contractName } = parseContractId(contractOrAssetId);
    const iface = await this.getContractInterface(contractOrAssetId);
    const names = (kind === "ft" ? iface.fungible_tokens : iface.non_fungible_tokens).map((t) => t.name);
    const label = kind === "ft" ? "fungible" : "non-fungible";
    if (names.length === 1) return `${contractOrAssetId}::${names[0]}`;
    if (names.includes(contractName)) return `${contractOrAssetId}::${contractName}`;
    if (names.length === 0) {
      throw new Error(`${contractOrAssetId} defines no ${label} token.`);
    }
    throw new Error(
      `${contractOrAssetId} defines ${names.length} ${label} tokens (${names.join(", ")}); ` +
        `pass one as ${contractOrAssetId}::<name>.`
    );
  }

  /**
   * One limit/offset window of a cursor-paged v3 list. v3 has no offset, so
   * this walks pages of up to 200 rows, skips `offset` rows and keeps `limit`.
   */
  private async fetchV3Window<T>(
    path: string,
    options?: { limit?: number; offset?: number },
    query: Record<string, string> = {}
  ): Promise<{ limit: number; offset: number; total: number; results: T[] }> {
    const limit = options?.limit ?? 20;
    const offset = options?.offset ?? 0;
    const results: T[] = [];
    let skip = offset;
    let total = 0;
    let cursor: string | null = null;
    do {
      const pageSize = Math.min(V3_FT_PAGE_LIMIT, skip + limit - results.length);
      const params = new URLSearchParams({ ...query, limit: pageSize.toString() });
      if (cursor) params.set("cursor", cursor);
      const page: V3Page<T> = await this.fetch<V3Page<T>>(`${path}?${params.toString()}`);
      total = page.total;
      for (const row of page.results) {
        if (skip > 0) {
          skip--;
          continue;
        }
        results.push(row);
        if (results.length >= limit) break;
      }
      const next: string | null = page.cursor?.next ?? null;
      cursor = results.length < limit && next && next !== cursor ? next : null;
    } while (cursor);
    return { limit, offset, total, results };
  }

  async getNftMetadata(contractId: string, tokenId: number): Promise<unknown> {
    return this.fetch(`/metadata/v1/nft/${contractId}/${tokenId}`);
  }

  // ==========================================================================
  // Contract Operations
  // ==========================================================================

  /**
   * Contract deployment record from v3 `/extended/v3/smart-contracts/{id}`.
   * v3 carries no ABI; read it with getContractInterface. A contract with
   * no successful deploy has no v3 record and 404s, as it did on v1.
   */
  async getContractInfo(contractId: string): Promise<ContractInfo> {
    const v3 = await this.fetch<V3SmartContract>(`/extended/v3/smart-contracts/${contractId}`);
    return {
      tx_id: v3.tx_id,
      contract_id: v3.contract_id,
      block_height: v3.block.height,
    };
  }

  async getContractInterface(contractId: string): Promise<ContractInterface> {
    const { address, name } = parseContractId(contractId);
    return this.fetch<ContractInterface>(`/v2/contracts/interface/${address}/${name}`);
  }

  async getContractSource(contractId: string): Promise<{ source: string; publish_height: number }> {
    const { address, name } = parseContractId(contractId);
    return this.fetch(`/v2/contracts/source/${address}/${name}`);
  }

  /** A contract data variable, as the hex-serialized Clarity value. */
  async getDataVar(contractId: string, varName: string): Promise<{ data: string }> {
    const { address, name } = parseContractId(contractId);
    return this.fetch(`/v2/data_var/${address}/${name}/${varName}?proof=0`);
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

  /**
   * Smart-contract log (print) events for a contract, newest first, from
   * `/extended/v2/smart-contracts/{id}/logs`. The rows keep the v1 events
   * shape (event_index, event_type, tx_id, contract_log); the v2 response
   * also reports the full `total`.
   */
  async getContractEvents(
    contractId: string,
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: unknown[] }> {
    const params = new URLSearchParams();
    if (options?.limit) params.set("limit", options.limit.toString());
    if (options?.offset) params.set("offset", options.offset.toString());

    const query = params.toString() ? `?${params.toString()}` : "";
    return this.fetch(`/extended/v2/smart-contracts/${contractId}/logs${query}`);
  }

  // ==========================================================================
  // Transaction Operations
  // ==========================================================================

  /** A transaction's serialized bytes as hex (no 0x), as the node received them. */
  async getRawTransaction(txid: string): Promise<string> {
    const id = txid.startsWith("0x") ? txid : `0x${txid}`;
    const res = await this.fetch<{ raw_tx?: unknown }>(`/extended/v1/tx/${id}/raw`);
    if (typeof res.raw_tx !== "string") {
      throw new Error(`Hiro returned no raw_tx for ${id}`);
    }
    return res.raw_tx.startsWith("0x") ? res.raw_tx.slice(2) : res.raw_tx;
  }

  async getTransaction(txid: string): Promise<Transaction> {
    const id = txid.startsWith("0x") ? txid : `0x${txid}`;
    const v3 = await this.fetch<V3TransactionDetail>(
      `/extended/v3/transactions/${id}?include=result,post_conditions`
    );
    return mapV3TransactionDetail(v3);
  }

  async getTransactionStatus(txid: string): Promise<{
    status: string;
    block_height?: number;
    tx_result?: unknown;
    vm_error?: string | null;
  }> {
    try {
      const tx = await this.getTransaction(txid);
      return {
        status: tx.tx_status,
        block_height: tx.block_height,
        tx_result: tx.tx_result,
        vm_error: tx.vm_error,
      };
    } catch (error) {
      if (isNotFoundError(error)) {
        // Neither mined nor in the mempool the API indexes. A just-broadcast
        // transaction can briefly look like this; an invalid txid always does.
        return { status: "not_found" };
      }
      throw error;
    }
  }

  /**
   * Pending mempool transactions, newest first.
   *
   * v3 pages by cursor and has no offset, so an offset is applied by walking
   * pages and skipping rows. A sender filter uses the per-principal mempool
   * route, which also lists transactions the address only receives; those
   * rows are dropped so the result matches v1's `sender_address`, and the
   * walk runs to the last page so `total` counts only the sender's rows.
   * The walk is bounded to MEMPOOL_SCAN_PAGES pages; a request that needs
   * more throws rather than return a short page or a wrong total.
   */
  async getMempoolTransactions(
    options?: { sender_address?: string; sponsor_address?: string; limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: MempoolTransaction[] }> {
    const limit = options?.limit ?? 20;
    const offset = options?.offset ?? 0;
    if (options?.sender_address && options?.sponsor_address) {
      throw new Error("getMempoolTransactions: pass sender_address or sponsor_address, not both");
    }
    // The per-principal route lists every transaction that involves the
    // address; keep the rows where it is the sender, or where it sponsors
    // (a relay pays for transactions other wallets send).
    const sender = options?.sender_address ?? options?.sponsor_address;
    const keep = (row: V3MempoolTransaction): boolean =>
      options?.sponsor_address
        ? row.sponsor?.address === options.sponsor_address
        : row.sender.address === sender;
    const path = sender
      ? `/extended/v3/principals/${sender}/mempool/transactions`
      : "/extended/v3/mempool/transactions";

    const results: MempoolTransaction[] = [];
    let skipped = 0;
    let matched = 0;
    let total = 0;
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const params = new URLSearchParams({ limit: V3_TX_PAGE_LIMIT.toString() });
      if (cursor) params.set("cursor", cursor);
      const page: V3Page<V3MempoolTransaction> = await this.fetch<V3Page<V3MempoolTransaction>>(
        `${path}?${params.toString()}`
      );
      pages++;
      total = page.total;
      for (const row of page.results) {
        if (sender && !keep(row)) continue;
        matched++;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        if (results.length < limit) results.push(mapV3MempoolTransaction(row));
      }
      const next: string | null = page.cursor?.next ?? null;
      const wantMore = sender ? true : results.length < limit && offset < total;
      if (!wantMore || !next || next === cursor) break;
      if (pages >= MEMPOOL_SCAN_PAGES) {
        throw new Error(
          `Mempool read needs more than ${MEMPOOL_SCAN_PAGES} pages of ${V3_TX_PAGE_LIMIT} ` +
            `(offset ${offset}, limit ${limit}${sender ? `, sender ${sender}` : ""}); narrow the request`
        );
      }
      cursor = next;
    }

    return { limit, offset, total: sender ? matched : total, results };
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
    return mapV3Block(await this.fetch<V3Block>(`/extended/v3/blocks/${height}`));
  }

  async getBlockByHash(hash: string): Promise<BlockInfo> {
    return mapV3Block(await this.fetch<V3Block>(`/extended/v3/blocks/${hash}`));
  }

  async getLatestBlock(): Promise<BlockInfo> {
    const page = await this.fetch<V3Page<V3Block>>("/extended/v3/blocks?limit=1");
    if (!page.results.length) {
      throw new Error("No blocks found");
    }
    // List rows omit parent_block and execution_cost; read the full block.
    return this.getBlockByHeight(page.results[0].height);
  }

  /**
   * Blocks, newest first. v3 pages by cursor and has no offset, so an
   * offset is applied by walking pages. List rows omit burn_block_time,
   * parent_block_hash and execution cost; getBlockByHeight returns them.
   */
  async getBlocks(
    options?: { limit?: number; offset?: number }
  ): Promise<{ limit: number; offset: number; total: number; results: BlockInfo[] }> {
    const page = await this.fetchV3Window<V3Block>("/extended/v3/blocks", options);
    return { ...page, results: page.results.map(mapV3Block) };
  }

  // ==========================================================================
  // Stacking / PoX Operations
  // ==========================================================================

  async getPoxInfo(): Promise<PoxInfo> {
    return this.fetch<PoxInfo>("/v2/pox");
  }

  /** Inbound STX transfers for a principal (v3 `/transfers/stx/inbound`, first page). */
  async getStackerInfo(address: string): Promise<unknown> {
    return this.fetch(`/extended/v3/principals/${address}/transfers/stx/inbound`);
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
      burn_block_height: number;
    };
  }> {
    // /extended serves the same status document; its chain_tip drops the
    // retired microblock fields and adds burn_block_height.
    return this.fetch("/extended");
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
