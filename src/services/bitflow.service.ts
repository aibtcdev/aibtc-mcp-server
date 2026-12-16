import axios from "axios";
import {
  BitflowSDK,
  type Token,
  type QuoteResult,
  type SwapExecutionData,
  type SelectedSwapRoute,
  KeeperType,
} from "@bitflowlabs/core-sdk";
import {
  PostConditionMode,
  hexToCV,
  cvToJSON,
  privateKeyToPublic,
  signMessageHashRsv,
} from "@stacks/transactions";
import { hashMessage } from "@stacks/encryption";
import { bytesToHex } from "@stacks/common";
import {
  getBitflowConfig,
  BITFLOW_PUBLIC_API,
  type Network,
} from "../config/index.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";
import type { FeeSetting } from "../utils/fee.js";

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

export interface PriceImpactHop {
  pool: string;
  tokenIn: string;
  tokenOut: string;
  reserveIn: string;
  reserveOut: string;
  feeBps: number;
  impact: number; // 0-1 decimal (fee-excluded)
}

export type ImpactSeverity = "low" | "medium" | "high" | "severe";

export interface PriceImpactResult {
  /** Combined pure price impact across all hops (0-1 decimal, fee-excluded) */
  combinedImpact: number;
  /** Human-readable percentage string e.g. "2.34%" */
  combinedImpactPct: string;
  /** Severity tier */
  severity: ImpactSeverity;
  /** Per-hop breakdown */
  hops: PriceImpactHop[];
  /** Total fee across all hops in basis points (approximate) */
  totalFeeBps: number;
}

export interface BitflowSwapQuote {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  expectedAmountOut: string;
  route: string[];
  priceImpact?: PriceImpactResult;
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
      });
    } catch (error) {
      console.error("Failed to initialize Bitflow SDK:", error);
      this.sdk = null;
    }
  }

  private static readonly DEFAULT_TOKEN_DECIMALS = 6;

  private static toBaseUnits(humanAmount: number, decimals: number): number {
    return Math.round(humanAmount * 10 ** decimals);
  }

  private ensureMainnet(): void {
    if (this.network !== "mainnet") {
      throw new Error("Bitflow is only available on mainnet");
    }
  }

  private ensureSdk(): BitflowSDK {
    if (!this.sdk) {
      throw new Error(
        "Bitflow SDK failed to initialize. See server logs."
      );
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
  // SDK Functions (API key optional, public rate limits apply without key)
  // ==========================================================================

  async getAvailableTokens(): Promise<BitflowToken[]> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    if (!this.tokenCache) {
      this.tokenCache = await sdk.getAvailableTokens();
    }
    return this.tokenCache.map((t: Token) => ({
      id: t.tokenId,
      name: t.name,
      symbol: t.symbol,
      contractId: t.tokenId,
      decimals: t.tokenDecimals,
    }));
  }

  async getPossibleSwapTargets(tokenXId: string): Promise<string[]> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    const targets = await sdk.getAllPossibleTokenY(tokenXId);
    return targets;
  }

  async getAllRoutes(tokenXId: string, tokenYId: string): Promise<SelectedSwapRoute[]> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    const routes = await sdk.getAllPossibleTokenYRoutes(tokenXId, tokenYId);
    return routes;
  }

  /**
   * Get swap quote with price impact calculation.
   */
  async getSwapQuote(
    tokenXId: string,
    tokenYId: string,
    amount: number
  ): Promise<BitflowSwapQuote> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();
    await this.getAvailableTokens();
    const quoteResult: QuoteResult = await sdk.getQuoteForRoute(tokenXId, tokenYId, amount);
    if (!quoteResult.bestRoute) {
      throw new Error(`No route found for ${tokenXId} -> ${tokenYId}`);
    }
    const priceImpact = await this.calculatePriceImpact(quoteResult, amount);
    return {
      tokenIn: tokenXId,
      tokenOut: tokenYId,
      amountIn: amount.toString(),
      expectedAmountOut: quoteResult.bestRoute.quote?.toString() || "0",
      route: quoteResult.bestRoute.tokenPath,
      priceImpact: priceImpact ?? undefined,
    };
  }

  // ==========================================================================
  // Price Impact Calculation
  // ==========================================================================

  private classifyImpact(impact: number): ImpactSeverity {
    if (impact < 0.01) return "low";
    if (impact < 0.03) return "medium";
    if (impact < 0.10) return "high";
    return "severe";
  }

  /**
   * Call a read-only contract function on the Stacks node used by Bitflow.
   * Includes a 5-second timeout to avoid blocking indefinitely.
   */
  private async callReadOnly(
    contractAddress: string,
    contractName: string,
    functionName: string,
    args: string[] = []
  ): Promise<any> {
    const { readOnlyCallApiHost } = getBitflowConfig();
    const url = `${readOnlyCallApiHost}/v2/contracts/call-read/${contractAddress}/${contractName}/${functionName}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sender: "SP000000000000000000002Q6VF78",
          arguments: args,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `Read-only call to ${contractAddress}.${contractName}::${functionName} failed: HTTP ${res.status} ${res.statusText}${text ? " - " + text : ""}`
        );
      }

      const json = await res.json();
      if (!json.okay) {
        throw new Error(`Contract call failed: ${JSON.stringify(json)}`);
      }
      return cvToJSON(hexToCV(json.result));
    } finally {
      clearTimeout(timeout);
    }
  }

  private getStringFromPool(pool: any, key: string): string | null {
    const val = pool?.value?.value?.[key]?.value;
    return typeof val === "string" ? val : null;
  }

  private getUintFromPool(pool: any, key: string): bigint | null {
    const val = pool?.value?.value?.[key]?.value;
    return val !== undefined ? BigInt(val) : null;
  }

  /**
   * Calculate price impact for a swap route.
   *
   * Uses the XYK constant-product formula: impact = dx / (x + dx)
   * For multi-hop: combined = 1 - (1-i1) * (1-i2) * ...
   *
   * For each hop, reads pool token-x-name/token-y-name to determine
   * swap direction and select the correct reserves and fee fields.
   *
   * @param quoteResult The SDK quote result containing route and swap data
   * @param amountIn The input amount in human units (e.g. 100 = 100 tokens)
   * @returns PriceImpactResult or null if route has no XYK pools
   */
  async calculatePriceImpact(
    quoteResult: QuoteResult,
    amountIn: number
  ): Promise<PriceImpactResult | null> {
    const bestRoute = quoteResult.bestRoute;
    if (!bestRoute) return null;

    const swapData = bestRoute.swapData;
    if (!swapData?.parameters) return null;

    const xykPools: Record<string, string> | undefined = swapData.parameters["xyk-pools"];
    if (!xykPools) return null;

    const poolKeys = Object.keys(xykPools).sort();
    if (poolKeys.length === 0) return null;

    const tokenPath: string[] = bestRoute.tokenPath || [];
    const tokenXDecimals = bestRoute.tokenXDecimals ?? BitflowService.DEFAULT_TOKEN_DECIMALS;
    const hops: PriceImpactHop[] = [];
    let currentAmountRaw: bigint | null = null;

    const poolFetches = poolKeys.map(async (key) => {
      const poolContractId = xykPools[key];
      const dotIdx = poolContractId.indexOf(".");
      if (dotIdx === -1) return null;
      const poolAddr = poolContractId.substring(0, dotIdx);
      const poolName = poolContractId.substring(dotIdx + 1);
      try {
        const pool = await this.callReadOnly(poolAddr, poolName, "get-pool");
        return { key, poolContractId, pool };
      } catch {
        return null;
      }
    });

    const poolResults = await Promise.all(poolFetches);

    // If any hop in a multi-hop route failed, abort to avoid incomplete data
    const hasFailedHop = poolResults.some((r) => r === null);
    if (hasFailedHop && poolResults.length > 1) {
      return null;
    }

    for (let i = 0; i < poolResults.length; i++) {
      const result = poolResults[i];
      if (!result) continue;

      const { poolContractId, pool } = result;

      const xBalance = this.getUintFromPool(pool, "x-balance");
      const yBalance = this.getUintFromPool(pool, "y-balance");
      if (!xBalance || !yBalance) continue;

      // Determine swap direction from pool token identifiers
      const tokenYName = this.getStringFromPool(pool, "token-y-name");
      const hopTokenIn = tokenPath[i];
      const isYtoX = tokenYName !== null && hopTokenIn === tokenYName;

      const reserveIn = isYtoX ? yBalance : xBalance;
      const reserveOut = isYtoX ? xBalance : yBalance;

      // Read fee fields for the correct input direction
      const protocolFeeKey = isYtoX ? "y-protocol-fee" : "x-protocol-fee";
      const providerFeeKey = isYtoX ? "y-provider-fee" : "x-provider-fee";
      const protocolFee = this.getUintFromPool(pool, protocolFeeKey) || 0n;
      const providerFee = this.getUintFromPool(pool, providerFeeKey) || 0n;
      const feeBps = Number(protocolFee + providerFee);

      let dxRaw: bigint;
      if (i === 0) {
        dxRaw = BigInt(BitflowService.toBaseUnits(amountIn, tokenXDecimals));
      } else if (currentAmountRaw !== null) {
        dxRaw = currentAmountRaw;
      } else {
        continue;
      }

      // Bigint-safe impact: dx / (x + dx)
      const IMPACT_SCALE = 1_000_000n;
      const impactScaled = (dxRaw * IMPACT_SCALE) / (reserveIn + dxRaw);
      const impact = Number(impactScaled) / Number(IMPACT_SCALE);

      // Calculate output with fee for the next hop
      const feeNumer = 10000n - BigInt(feeBps);
      const dxWithFee = dxRaw * feeNumer;
      const numerator = dxWithFee * reserveOut;
      const denominator = reserveIn * 10000n + dxWithFee;
      currentAmountRaw = numerator / denominator;

      hops.push({
        pool: poolContractId,
        tokenIn: tokenPath[i] || `hop${i}-in`,
        tokenOut: tokenPath[i + 1] || `hop${i}-out`,
        reserveIn: reserveIn.toString(),
        reserveOut: reserveOut.toString(),
        feeBps,
        impact,
      });
    }

    if (hops.length === 0) return null;

    const combinedImpact = 1 - hops.reduce((acc, h) => acc * (1 - h.impact), 1);
    const combinedImpactPct = (combinedImpact * 100).toFixed(2) + "%";
    const totalFeeBps = hops.reduce((sum, h) => sum + h.feeBps, 0);

    return {
      combinedImpact,
      combinedImpactPct,
      severity: this.classifyImpact(combinedImpact),
      hops,
      totalFeeBps,
    };
  }

  /**
   * Execute a swap
   * @param fee Optional fee in micro-STX. If omitted, fee is auto-estimated.
   */
  async swap(
    account: Account,
    tokenXId: string,
    tokenYId: string,
    amountIn: number,
    slippageTolerance: number = 0.01,
    fee?: FeeSetting
  ): Promise<TransferResult> {
    this.ensureMainnet();
    const sdk = this.ensureSdk();

    await this.getAvailableTokens();
    const quoteResult = await sdk.getQuoteForRoute(tokenXId, tokenYId, amountIn);
    if (!quoteResult.bestRoute) {
      throw new Error(`No route found for ${tokenXId} -> ${tokenYId}`);
    }

    const swapExecutionData: SwapExecutionData = {
      route: quoteResult.bestRoute.route,
      amount: BitflowService.toBaseUnits(amountIn, quoteResult.bestRoute.tokenXDecimals ?? BitflowService.DEFAULT_TOKEN_DECIMALS),
      tokenXDecimals: quoteResult.bestRoute.tokenXDecimals,
      tokenYDecimals: quoteResult.bestRoute.tokenYDecimals,
    };

    const swapParams = await sdk.getSwapParams(
      swapExecutionData,
      account.address,
      slippageTolerance
    );

    // Through the shared builder so the swap's post conditions are metered by
    // the spending limit like every other contract call.
    return callContract(account, {
      contractAddress: swapParams.contractAddress,
      contractName: swapParams.contractName,
      functionName: swapParams.functionName,
      functionArgs: swapParams.functionArgs,
      postConditions: swapParams.postConditions,
      postConditionMode: PostConditionMode.Deny,
      ...(fee !== undefined && { fee }),
    });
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
    const url = `${config.keeperApiHost.replace(/\/$/, "")}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(config.keeperApiKey ? { "x-api-key": config.keeperApiKey } : {}),
    };
    const response = await fetch(url, {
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
    minReceived?: { amount: string; autoAdjust: boolean };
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
        minReceived: params.minReceived || { amount: "", autoAdjust: false },
        feeRecipient: "",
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
      actionType: result.order.actionType,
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
    const contracts = Object.values(result.user.keeperContracts).map((c) => ({
      identifier: c.contractIdentifier,
      status: c.contractStatus,
    }));
    const orders = Object.values(result.user.keeperOrders).map((o) => ({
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
