/**
 * ALEX DEX: pools, quotes and swaps through alex-sdk (mainnet only).
 */
import {
  uintCV,
  contractPrincipalCV,
  cvToJSON,
  hexToCV,
  PostConditionMode,
} from "@stacks/transactions";
import { AlexSDK, Currency, type TokenInfo } from "alex-sdk";
import { HiroApiService, getHiroApi, isNotFoundError } from "./hiro-api.js";
import {
  getAlexContracts,
  type Network,
  parseContractIdTuple,
} from "../config/index.js";
import { callContract, type Account, type TransferResult, type ContractCallOptions } from "../transactions/builder.js";

export interface SwapQuote {
  tokenIn: string;
  tokenOut: string;
  amountIn: string;
  amountOut: string;
  priceImpact?: string;
  route: string[];
}

export interface PoolInfo {
  poolId: string;
  tokenX: string;
  tokenY: string;
  reserveX: string;
  reserveY: string;
  totalShares?: string;
}

export interface PoolListing {
  id: number;
  tokenX: string;
  tokenY: string;
  tokenXSymbol: string;
  tokenYSymbol: string;
  factor: string;
}

/** ALEX amm-pool-v2-01 ERR-INVALID-POOL: no pool for the pair/factor or id. */
const ALEX_ERR_INVALID_POOL = 2001;

export class AlexDexService {
  private sdk: AlexSDK;
  private hiro: HiroApiService;
  private contracts: ReturnType<typeof getAlexContracts>;
  private tokenInfoCache: TokenInfo[] | null = null;

  constructor(private network: Network) {
    this.sdk = new AlexSDK();
    this.hiro = getHiroApi(network);
    this.contracts = getAlexContracts(network);
  }

  private ensureMainnet(): void {
    if (this.network !== "mainnet") {
      throw new Error("ALEX DEX is only available on mainnet");
    }
  }

  /**
   * Get all swappable token info from SDK (cached)
   */
  private async getTokenInfos(): Promise<TokenInfo[]> {
    if (!this.tokenInfoCache) {
      this.tokenInfoCache = await this.sdk.fetchSwappableCurrency();
    }
    return this.tokenInfoCache;
  }

  /**
   * Convert a token identifier (contract ID or symbol) to an ALEX SDK Currency
   */
  private async resolveCurrency(tokenId: string): Promise<Currency> {
    // Handle common aliases
    const normalizedId = tokenId.toUpperCase();
    if (normalizedId === "STX" || normalizedId === "WSTX") {
      return Currency.STX;
    }
    if (normalizedId === "ALEX") {
      return Currency.ALEX;
    }

    // Fetch available tokens from SDK
    const tokens = await this.getTokenInfos();

    for (const token of tokens) {
      // Match by contract ID (strip the ::asset suffix for comparison)
      const wrapContract = token.wrapToken.split("::")[0];
      const underlyingContract = token.underlyingToken.split("::")[0];

      if (wrapContract === tokenId || underlyingContract === tokenId) {
        return token.id;
      }

      // Match by symbol (case-insensitive)
      if (token.name.toLowerCase() === tokenId.toLowerCase()) {
        return token.id;
      }
    }

    throw new Error(`Unknown token: ${tokenId}. Use alex_list_pools to see available tokens.`);
  }

  /**
   * The token's own decimals. The ALEX SDK takes and returns every amount in
   * 8-decimal fixed point, whatever the token, so amounts in the token's smallest
   * units (micro-STX for STX) are converted at the SDK boundary.
   */
  private async underlyingDecimals(currency: Currency): Promise<number> {
    const info = (await this.getTokenInfos()).find((t) => t.id === currency);
    if (!info) throw new Error(`ALEX has no token info for ${currency}`);
    return info.underlyingTokenDecimals;
  }

  private async toAlexUnits(amount: bigint, currency: Currency): Promise<bigint> {
    const decimals = await this.underlyingDecimals(currency);
    if (decimals <= 8) return amount * 10n ** BigInt(8 - decimals);
    const scale = 10n ** BigInt(decimals - 8);
    if (amount % scale !== 0n) {
      throw new Error(
        `${currency} has ${decimals} decimals but ALEX uses 8: ${amount} is not a whole multiple of ${scale}.`
      );
    }
    return amount / scale;
  }

  private async fromAlexUnits(amount: bigint, currency: Currency): Promise<bigint> {
    const decimals = await this.underlyingDecimals(currency);
    return decimals <= 8 ? amount / 10n ** BigInt(8 - decimals) : amount * 10n ** BigInt(decimals - 8);
  }

  /**
   * Get a swap quote for token X to token Y using ALEX SDK. Amounts are in each
   * token's smallest units.
   */
  async getSwapQuote(
    tokenX: string,
    tokenY: string,
    amountIn: bigint,
    _senderAddress: string
  ): Promise<SwapQuote> {
    this.ensureMainnet();

    const currencyX = await this.resolveCurrency(tokenX);
    const currencyY = await this.resolveCurrency(tokenY);

    const amountOut = await this.fromAlexUnits(
      await this.sdk.getAmountTo(currencyX, await this.toAlexUnits(amountIn, currencyX), currencyY),
      currencyY
    );

    // Get route info
    const routeCurrencies = await this.sdk.getRouter(currencyX, currencyY);

    return {
      tokenIn: tokenX,
      tokenOut: tokenY,
      amountIn: amountIn.toString(),
      amountOut: amountOut.toString(),
      route: routeCurrencies.map(c => c.toString()),
    };
  }

  /**
   * Execute a swap using ALEX SDK
   * The SDK handles STX wrapping internally
   */
  async swap(
    account: Account,
    tokenX: string,
    tokenY: string,
    amountIn: bigint,
    minAmountOut: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const currencyX = await this.resolveCurrency(tokenX);
    const currencyY = await this.resolveCurrency(tokenY);

    // Use SDK to build the swap transaction parameters
    const txParams = await this.sdk.runSwap(
      account.address,
      currencyX,
      currencyY,
      await this.toAlexUnits(amountIn, currencyX),
      await this.toAlexUnits(minAmountOut, currencyY)
    );

    // Use callContract from builder so nonce tracking and fee clamping apply automatically.
    const callOptions: ContractCallOptions = {
      contractAddress: txParams.contractAddress,
      contractName: txParams.contractName,
      functionName: txParams.functionName,
      functionArgs: txParams.functionArgs,
      postConditions: txParams.postConditions,
      postConditionMode: PostConditionMode.Deny,
    };

    return callContract(account, callOptions);
  }

  /**
   * Get pool information
   */
  async getPoolInfo(tokenX: string, tokenY: string): Promise<PoolInfo | null> {
    this.ensureMainnet();

    if (!this.contracts) return null;

    try {
      const result = await this.hiro.callReadOnlyFunction(
        this.contracts.ammPool,
        "get-pool-details",
        [
          contractPrincipalCV(...parseContractIdTuple(tokenX)),
          contractPrincipalCV(...parseContractIdTuple(tokenY)),
          uintCV(100000000n), // factor
        ],
        this.contracts.ammPool.split(".")[0]
      );

      if (!result.okay || !result.result) {
        throw new Error(`${this.contracts.ammPool}.get-pool-details failed: ${result.cause ?? "no result"}`);
      }

      const decoded = cvToJSON(hexToCV(result.result));
      if (!decoded.success) {
        // err u2001 (ERR-INVALID-POOL): no pool for this pair in this order and factor.
        if (decoded.value?.value === String(ALEX_ERR_INVALID_POOL)) return null;
        throw new Error(`${this.contracts.ammPool}.get-pool-details returned (err u${decoded.value?.value})`);
      }
      const pool = decoded.value.value;
      return {
        poolId: `${tokenX}-${tokenY}`,
        tokenX,
        tokenY,
        reserveX: pool["balance-x"].value,
        reserveY: pool["balance-y"].value,
        totalShares: pool["total-supply"].value,
      };
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  /**
   * List all available pools on ALEX DEX
   * Uses SDK to fetch swappable currencies
   */
  async listPools(limit: number = 50): Promise<PoolListing[]> {
    this.ensureMainnet();

    if (!this.contracts) return [];

    const pools: PoolListing[] = [];

    for (let i = 1; i <= limit; i++) {
      const result = await this.hiro.callReadOnlyFunction(
        this.contracts.ammPool,
        "get-pool-details-by-id",
        [uintCV(BigInt(i))],
        this.contracts.ammPool.split(".")[0]
      );

      if (!result.okay || !result.result) {
        throw new Error(`${this.contracts.ammPool}.get-pool-details-by-id failed: ${result.cause ?? "no result"}`);
      }

      const decoded = cvToJSON(hexToCV(result.result));
      if (!decoded.success) {
        // err u2001: no pool with this id, so the ids before it are all of them.
        if (decoded.value?.value === String(ALEX_ERR_INVALID_POOL)) break;
        throw new Error(`${this.contracts.ammPool}.get-pool-details-by-id(${i}) returned (err u${decoded.value?.value})`);
      }

      const pool = decoded.value.value;
      const tokenX = pool["token-x"]?.value || "";
      const tokenY = pool["token-y"]?.value || "";
      const factor = pool["factor"]?.value || "0";

      // Extract symbol from contract name
      const tokenXSymbol = tokenX.split(".")[1]?.replace("token-", "") || tokenX;
      const tokenYSymbol = tokenY.split(".")[1]?.replace("token-", "") || tokenY;

      pools.push({
        id: i,
        tokenX,
        tokenY,
        tokenXSymbol,
        tokenYSymbol,
        factor,
      });
    }

    return pools;
  }

  /**
   * Get all swappable currencies from ALEX SDK
   */
  async getSwappableCurrencies(): Promise<TokenInfo[]> {
    this.ensureMainnet();
    return await this.getTokenInfos();
  }

  /**
   * Get latest prices from ALEX SDK
   */
  async getLatestPrices(): Promise<Record<string, number>> {
    this.ensureMainnet();
    const prices = await this.sdk.getLatestPrices();
    // Convert to regular object with string keys
    const result: Record<string, number> = {};
    for (const [key, value] of Object.entries(prices)) {
      if (value !== undefined) {
        result[key] = value;
      }
    }
    return result;
  }
}

let _alexServiceInstance: AlexDexService | null = null;

export function getAlexDexService(network: Network): AlexDexService {
  if (!_alexServiceInstance || _alexServiceInstance["network"] !== network) {
    _alexServiceInstance = new AlexDexService(network);
  }
  return _alexServiceInstance;
}
