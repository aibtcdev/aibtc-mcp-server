import axios from "axios";
import {
  BitflowSDK,
  type Token,
  KeeperType,
} from "@bitflowlabs/core-sdk";
import {
  PostConditionMode,
  privateKeyToPublic,
  signMessageHashRsv,
} from "@stacks/transactions";
import { hashMessage } from "@stacks/encryption";
import { bytesToHex } from "@stacks/common";
import {
  getBitflowConfig,
  BITFLOW_PUBLIC_API,
  BITFLOW_PROVIDER_ADDRESS,
  type Network,
} from "../config/index.js";
import {
  buildSwapArgs,
  buildSwapPostConditions,
  checkSwapPostConditions,
  getQuote,
  getQuoteRoutes,
  getQuoteTokens,
  getSwapPairs,
  getSwapParams,
  type AbiFunction,
  type BitflowV2MultiQuote,
  type BitflowV2Pair,
  type BitflowV2Quote,
  type BitflowV2Route,
  type BitflowV2SwapParams,
  type BitflowV2Token,
} from "./bitflow-quotes.js";
import { getHiroApi } from "./hiro-api.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";
import type { FeeSetting } from "../utils/fee.js";
import { timedFetch } from "../utils/http.js";

// ============================================================================
// Types
// ============================================================================

export interface BitflowTicker {
  ticker_id: string;
  base_currency: string;
  target_currency: string;
  last_price: string;
  base_volume: string;
  target_volume: string;
  bid: string;
  ask: string;
  high: string;
  low: string;
  liquidity_in_usd: string;
}

export interface BitflowToken {
  id: string;
  name: string;
  symbol: string;
  contractId: string;
  decimals: number;
}

// ============================================================================
// Bitflow Service
// ============================================================================

/**
 * BitflowSDK's constructor fires an unawaited `this.initializeContext()` call
 * that fetches `/getAllTokensAndPools` immediately. If that request fails or
 * returns malformed JSON, Node crashes with an unhandled promise rejection even
 * for tools that never use the SDK (like `bitflow_get_ticker`).
 *
 * Defer `initializeContext()` until after construction so network calls only
 * happen inside awaited SDK methods where errors are caught cleanly.
 */
function createSafeBitflowSdk(
  config: ConstructorParameters<typeof BitflowSDK>[0]
): BitflowSDK {
  const Base = BitflowSDK as unknown as new (
    cfg?: ConstructorParameters<typeof BitflowSDK>[0]
  ) => { initializeContext(): Promise<void> };

  class DeferredInitBitflowSDK extends Base {
    private constructed = false;

    constructor(cfg?: ConstructorParameters<typeof BitflowSDK>[0]) {
      super(cfg);
      this.constructed = true;
    }

    async initializeContext(): Promise<void> {
      if (!this.constructed) {
        return;
      }
      return super.initializeContext();
    }
  }

  return new DeferredInitBitflowSDK(config) as unknown as BitflowSDK;
}

/**
 * Bitflow Service
 *
 * All Bitflow endpoints are public — no API key required.
 * Public rate limit is 500 req/min per IP, which is per-agent (each MCP runs locally).
 */
export class BitflowService {
  private sdk: BitflowSDK | null = null;
  private sdkInitialized = false;
  private tokenCache: Token[] | null = null;

  private sdkInitError: string | null = null;

  constructor(private network: Network) {
    this.initializeSdk();
  }

  private initializeSdk(): void {
    if (this.sdkInitialized) return;
    this.sdkInitialized = true;

    const config = getBitflowConfig();

    try {
      this.sdk = createSafeBitflowSdk({
        BITFLOW_API_HOST: config.apiHost,
        ...(config.apiKey ? { BITFLOW_API_KEY: config.apiKey } : {}),
        READONLY_CALL_API_HOST: config.readOnlyCallApiHost,
        BITFLOW_PROVIDER_ADDRESS: config.providerAddress,
        READONLY_CALL_API_KEY: "",
        KEEPER_API_HOST: config.keeperApiHost,
        ...(config.keeperApiKey ? { KEEPER_API_KEY: config.keeperApiKey } : {}),
      });
    } catch (error) {
      this.sdk = null;
      this.sdkInitError = error instanceof Error ? error.message : String(error);
    }
  }

  private ensureMainnet(): void {
    if (this.network !== "mainnet") {
      throw new Error("Bitflow is only available on mainnet");
    }
  }

  private ensureSdk(): BitflowSDK {
    if (!this.sdk) {
      throw new Error(`Bitflow SDK failed to initialize: ${this.sdkInitError ?? "unknown error"}`);
    }
    return this.sdk;
  }

  // ==========================================================================
  // Public API (No API Key Required)
  // ==========================================================================

  async getTicker(): Promise<BitflowTicker[]> {
    this.ensureMainnet();
    const response = await axios.get<BitflowTicker[]>(`${BITFLOW_PUBLIC_API}/ticker`, {
      timeout: 15_000,
    });
    return response.data;
  }

  async getTickerByPair(baseCurrency: string, targetCurrency: string): Promise<BitflowTicker | null> {
    const tickers = await this.getTicker();
    const tickerId = `${baseCurrency}_${targetCurrency}`;
    return tickers.find((t) => t.ticker_id === tickerId) || null;
  }

  // ==========================================================================
  // Quote engine v2 (tokens, pairs, quotes, swaps) — public, no API key
  // ==========================================================================

  async getAvailableTokens(): Promise<BitflowToken[]> {
    this.ensureMainnet();
    const tokens = await getQuoteTokens();
    return tokens.map((t) => ({
      id: t.contract_address,
      name: t.name,
      symbol: t.symbol,
      contractId: t.contract_address,
      decimals: t.decimals,
    }));
  }

  /** The core SDK's token list, read only to map legacy ids such as `token-stx`. */
  private async getLegacyTokens(): Promise<Token[]> {
    if (!this.tokenCache) {
      this.tokenCache = await this.ensureSdk().getAvailableTokens();
    }
    return this.tokenCache;
  }

  /**
   * Resolve a token argument to a quote-engine token: its contract id, a
   * symbol that names exactly one token, or a legacy SDK id (`token-stx`).
   */
  async resolveToken(input: string): Promise<BitflowV2Token> {
    this.ensureMainnet();
    const id = input.trim();
    const tokens = await getQuoteTokens();
    const byContract = tokens.find((t) => t.contract_address === id);
    if (byContract) return byContract;
    if (id.includes(".")) {
      throw new Error(`${id} is not in Bitflow's token list (GET /quotes/v2/tokens). bitflow_get_tokens lists the tokens.`);
    }
    const bySymbol = tokens.filter((t) => t.symbol === id);
    if (bySymbol.length === 1) return bySymbol[0];
    if (bySymbol.length > 1) {
      throw new Error(
        `Symbol ${id} names ${bySymbol.length} Bitflow tokens (${bySymbol.map((t) => t.contract_address).join(", ")}). Pass the contract id.`
      );
    }
    const legacy = (await this.getLegacyTokens()).find((t) => t.tokenId === id);
    if (!legacy) {
      throw new Error(`'${id}' is not a Bitflow token contract id, symbol or token id. bitflow_get_tokens lists the tokens.`);
    }
    const contract = legacy.tokenContract && legacy.tokenContract !== "null" ? legacy.tokenContract : null;
    const matches = contract
      ? tokens.filter((t) => t.contract_address === contract)
      : tokens.filter((t) => t.symbol === legacy.symbol);
    if (matches.length !== 1) {
      throw new Error(
        `Legacy token id ${id} (${contract ?? legacy.symbol}) matches ${matches.length} tokens in Bitflow's quote engine. Pass the contract id from bitflow_get_tokens.`
      );
    }
    return matches[0];
  }

  async getSwapTargets(token: BitflowV2Token): Promise<BitflowV2Pair[]> {
    this.ensureMainnet();
    return getSwapPairs(token.contract_address);
  }

  async getQuote(
    tokenX: BitflowV2Token,
    tokenY: BitflowV2Token,
    amountInBase: string,
    slippagePct?: number
  ): Promise<BitflowV2Quote> {
    this.ensureMainnet();
    return getQuote({
      inputToken: tokenX.contract_address,
      outputToken: tokenY.contract_address,
      amountInBase,
      slippagePct,
      provider: BITFLOW_PROVIDER_ADDRESS,
    });
  }

  async getRoutes(
    tokenX: BitflowV2Token,
    tokenY: BitflowV2Token,
    amountInBase: string
  ): Promise<BitflowV2MultiQuote> {
    this.ensureMainnet();
    return getQuoteRoutes({
      inputToken: tokenX.contract_address,
      outputToken: tokenY.contract_address,
      amountInBase,
      provider: BITFLOW_PROVIDER_ADDRESS,
    });
  }

  /**
   * Swap along `route` (an executable route from getQuote). Bitflow's /swap
   * returns the router call; its arguments are encoded against the router's
   * on-chain ABI and signed in Deny mode with Bitflow's post conditions,
   * through the shared builder so the spend limit meters it.
   */
  async swap(
    account: Account,
    tokenX: BitflowV2Token,
    tokenY: BitflowV2Token,
    amountInBase: string,
    slippagePct: number,
    route: BitflowV2Route,
    fee?: FeeSetting
  ): Promise<{ result: TransferResult; params: BitflowV2SwapParams }> {
    this.ensureMainnet();
    const params = await getSwapParams(route, {
      inputToken: tokenX.contract_address,
      outputToken: tokenY.contract_address,
      amountInBase,
      slippagePct,
      provider: BITFLOW_PROVIDER_ADDRESS,
    });
    checkSwapPostConditions(params.post_conditions, {
      caller: account.address,
      inputToken: tokenX.contract_address,
      outputToken: tokenY.contract_address,
      amountInBase,
      quotedOutBase: String(route.amount_out),
      slippagePct,
    });
    const iface = await getHiroApi(this.network).getContractInterface(params.swap_contract);
    const fn = iface.functions.find(
      (f) => f.name === params.function_name && f.access === "public"
    );
    if (!fn) {
      throw new Error(`${params.swap_contract} has no public function ${params.function_name}`);
    }
    const functionArgs = buildSwapArgs(params, fn as unknown as AbiFunction);
    const lastHop = route.execution_path[route.execution_path.length - 1];
    if (!lastHop?.pool_id) {
      throw new Error(`Bitflow route has no execution_path pool: ${JSON.stringify(route.execution_path).slice(0, 300)}`);
    }
    const postConditions = buildSwapPostConditions(params.post_conditions, account.address, {
      token: tokenY.contract_address,
      pool: lastHop.pool_id,
    });
    const [contractAddress, contractName] = params.swap_contract.split(".");
    const result = await callContract(account, {
      contractAddress,
      contractName,
      functionName: params.function_name,
      functionArgs,
      postConditions,
      postConditionMode: PostConditionMode.Deny,
      ...(fee !== undefined && { fee }),
    });
    return { result, params };
  }

  // ==========================================================================
  // Keeper Functions (public endpoints + signed mutating requests)
  // ==========================================================================

  private buildKeeperSignedAuth(
    account: Account,
    action: "createKeeperContract" | "createOrder" | "cancelOrder",
    resourceKey: "keeperType" | "contractIdentifier" | "orderId",
    resourceId: string
  ): {
    stacksAddress: string;
    timestamp: number;
    signature: string;
    publicKey: string;
  } {
    const timestamp = Date.now();
    const message = [
      "Bitflow Keeper Authorization",
      `action: ${action}`,
      `stacksAddress: ${account.address}`,
      `${resourceKey}: ${resourceId}`,
      `timestamp: ${timestamp}`,
    ].join("\n");
    const msgHashHex = bytesToHex(hashMessage(message));
    const signature = signMessageHashRsv({
      messageHash: msgHashHex,
      privateKey: account.privateKey,
    });
    const publicKey = String(privateKeyToPublic(account.privateKey));
    return {
      stacksAddress: account.address,
      timestamp,
      signature,
      publicKey,
    };
  }

  private async keeperRequest<T>(
    path: string,
    init: RequestInit = {}
  ): Promise<T> {
    const config = getBitflowConfig();
    const host = config.keeperApiHost.endsWith("/") ? config.keeperApiHost.slice(0, -1) : config.keeperApiHost;
    const url = `${host}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(config.keeperApiKey ? { "x-api-key": config.keeperApiKey } : {}),
    };
    const response = await timedFetch(url, {
      ...init,
      headers: {
        ...headers,
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    let parsed: Record<string, unknown> | undefined;
    let parseError: string | undefined;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch (error) {
        parseError = error instanceof Error ? error.message : String(error);
      }
    }
    if (!response.ok) {
      const errMsg =
        (typeof parsed?.error === "string" && parsed.error) ||
        (typeof parsed?.message === "string" && parsed.message) ||
        text.slice(0, 500) ||
        response.statusText;
      throw new Error(`Bitflow Keeper ${path.split("?")[0]} failed (HTTP ${response.status}): ${errMsg}`);
    }
    if (parsed === undefined) {
      throw new Error(
        `Bitflow Keeper ${path.split("?")[0]} returned ${
          parseError ? `invalid JSON (${parseError})` : "an empty body"
        } with HTTP ${response.status}: ${text.slice(0, 500)}`
      );
    }
    return parsed as T;
  }

  async getOrCreateKeeperContract(
    stacksAddress: string,
    keeperType: KeeperType = KeeperType.MULTI_ACTION_V1,
    account?: Account
  ): Promise<{ contractIdentifier: string; status: string }> {
    this.ensureMainnet();
    const query = new URLSearchParams({ stacksAddress });
    const existing = await this.keeperRequest<{
      keeperContracts?: Array<{
        contractIdentifier: string;
        contractStatus: string;
        keeperType?: string;
      }>;
    }>(`/getKeeperContracts?${query.toString()}`, { method: "GET" });

    if (!Array.isArray(existing.keeperContracts)) {
      throw new Error(
        `Bitflow Keeper /getKeeperContracts returned no keeperContracts list: ${JSON.stringify(existing).slice(0, 500)}`
      );
    }
    const matched = existing.keeperContracts.find((c) => c.keeperType === keeperType);
    if (matched) {
      return {
        contractIdentifier: matched.contractIdentifier,
        status: matched.contractStatus,
      };
    }

    if (!account || account.address !== stacksAddress) {
      throw new Error(
        `No existing Bitflow Keeper contract found for ${stacksAddress}. ` +
          "Creating a new Keeper contract requires an unlocked wallet matching this address to sign the Bitflow Keeper authorization."
      );
    }

    const auth = this.buildKeeperSignedAuth(
      account,
      "createKeeperContract",
      "keeperType",
      keeperType
    );
    const created = await this.keeperRequest<{
      keeperContract?: { contractIdentifier?: string; contractStatus?: string };
    }>("/createKeeperContract", {
      method: "POST",
      body: JSON.stringify({
        stacksAddress,
        keeperType,
        deployContract: "false",
        allActionsApproved: "false",
        timestamp: auth.timestamp,
        signature: auth.signature,
        publicKey: auth.publicKey,
      }),
    });

    const createdContract = created.keeperContract;
    if (!createdContract?.contractIdentifier || !createdContract.contractStatus) {
      throw new Error(
        `Bitflow Keeper /createKeeperContract returned no keeperContract: ${JSON.stringify(created).slice(0, 500)}`
      );
    }
    return {
      contractIdentifier: createdContract.contractIdentifier,
      status: createdContract.contractStatus,
    };
  }

  async createKeeperOrder(params: {
    contractIdentifier: string;
    stacksAddress: string;
    actionType: string;
    fundingTokens: Record<string, string>;
    actionAmount: string;
    minReceived: { amount: string; autoAdjust: boolean };
    account: Account;
  }): Promise<{ orderId: string; status: string }> {
    this.ensureMainnet();
    const auth = this.buildKeeperSignedAuth(
      params.account,
      "createOrder",
      "contractIdentifier",
      params.contractIdentifier
    );
    const result = await this.keeperRequest<{
      keeperOrder?: { orderId?: string; orderStatus?: string };
    }>("/createOrder", {
      method: "POST",
      body: JSON.stringify({
        stacksAddress: auth.stacksAddress,
        contractIdentifier: params.contractIdentifier,
        bitcoinAddress: "",
        actionAmount: params.actionAmount,
        minReceived: params.minReceived,
        tokenOrder: [],
        actionType: params.actionType,
        fundingTokens: params.fundingTokens,
        timestamp: auth.timestamp,
        signature: auth.signature,
        publicKey: auth.publicKey,
      }),
    });
    const order = result.keeperOrder;
    if (!order?.orderId || !order.orderStatus) {
      throw new Error(
        `Bitflow Keeper /createOrder returned no keeperOrder: ${JSON.stringify(result).slice(0, 500)}`
      );
    }
    return {
      orderId: order.orderId,
      status: order.orderStatus,
    };
  }

  async getKeeperOrder(orderId: string): Promise<{
    orderId: string;
    status: string;
    actionType: string;
    actionAmount: string;
  }> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    const result = await sdk.getOrder(orderId);
    return {
      orderId: result.order.orderId,
      status: result.order.orderStatus,
      actionType: result.order.actionType ?? "",
      actionAmount: result.order.actionAmount,
    };
  }

  async cancelKeeperOrder(
    orderId: string,
    account: Account
  ): Promise<{ success: boolean }> {
    this.ensureMainnet();
    const auth = this.buildKeeperSignedAuth(
      account,
      "cancelOrder",
      "orderId",
      orderId
    );
    const result = await this.keeperRequest<{ success?: boolean }>(
      "/cancelOrder",
      {
        method: "POST",
        body: JSON.stringify({
          orderId,
          stacksAddress: auth.stacksAddress,
          timestamp: auth.timestamp,
          signature: auth.signature,
          publicKey: auth.publicKey,
        }),
      }
    );
    if (result.success !== true) {
      throw new Error(
        `Bitflow Keeper /cancelOrder did not confirm the cancellation: ${JSON.stringify(result).slice(0, 500)}`
      );
    }
    return { success: true };
  }

  async getKeeperUser(stacksAddress: string): Promise<{
    stacksAddress: string;
    contracts: Array<{ identifier: string; status: string }>;
    orders: Array<{ orderId: string; status: string }>;
  }> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    const result = await sdk.getUser(stacksAddress);
    const contracts = Object.values(result.user.keeperContracts ?? {}).map((c) => ({
      identifier: c.contractIdentifier,
      status: c.contractStatus,
    }));
    const orders = Object.values(result.user.keeperOrders ?? {}).map((o) => ({
      orderId: o.orderId,
      status: o.orderStatus,
    }));
    return {
      stacksAddress: result.user.stacksAddress,
      contracts,
      orders,
    };
  }
}

// ============================================================================
// Service Singleton
// ============================================================================

let _bitflowServiceInstance: BitflowService | null = null;

export function getBitflowService(network: Network): BitflowService {
  if (!_bitflowServiceInstance || _bitflowServiceInstance["network"] !== network) {
    _bitflowServiceInstance = new BitflowService(network);
  }
  return _bitflowServiceInstance;
}
