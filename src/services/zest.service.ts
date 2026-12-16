/**
 * Zest Protocol v2 lending: positions, supply, withdraw, borrow, repay
 * (mainnet only).
 */
import {
  ClarityValue,
  uintCV,
  contractPrincipalCV,
  cvToJSON,
  hexToCV,
  PostConditionMode,
  Pc,
  principalCV,
  noneCV,
  someCV,
  listCV,
  bufferCV,
} from "@stacks/transactions";
import { HiroApiService, getHiroApi, isNotFoundError } from "./hiro-api.js";
import {
  getZestContracts,
  parseContractId,
  type Network,
  ZEST_ASSETS,
  ZEST_V2_MARKET,
  ZEST_V2_MARKET_VAULT,
  type ZestAssetConfig,
  parseContractIdTuple,
} from "../config/index.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";

export interface ZestMarketInfo {
  asset: string;
  totalSupply: string;
  totalBorrow: string;
  supplyRate: string;
  borrowRate: string;
  utilizationRate: string;
}

export interface ZestUserPosition {
  asset: string;
  suppliedShares: string;
  borrowed: string;
  healthFactor?: string;
}

export interface ZestAsset {
  contractId: string;
  symbol: string;
  name: string;
  decimals?: number;
}

// Feed IDs registered on-chain at SP1A27KFY4XERQCCRCARCYD1CC5N7M6688BSYADJ7.v0-assets
// (confirmed 2026-05-08 via v0-assets.status-multi reads — reconfirm if new assets are added)
const ZEST_PYTH_FEED_IDS = [
  "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", // BTC/USD
  "ec7a775f46379b5e943c3526b1c8d54cd49749176b0b98e02dde68d1bd335c17", // STX/USD
  "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a", // USDC/USD
] as const;

// Zest v0.4 oracle-timestamp-fresh check allows 120s staleness; 10s broadcast margin
const VAA_CACHE_TTL_MS = 110_000;

/**
 * Thrown when Pyth Hermes does not return a price update. Carries Hermes' own
 * HTTP status and response body.
 */
export class ZestPythUnavailableError extends Error {
  readonly feedId: string;
  readonly status?: number;
  constructor(feedId: string, status?: number, body?: string) {
    super(
      status
        ? `Pyth Hermes price update for feed ${feedId} failed (HTTP ${status}): ${body ?? ""}`.trim()
        : `Pyth Hermes returned no price update data for feed ${feedId}: ${body ?? ""}`.trim()
    );
    this.name = "ZestPythUnavailableError";
    this.feedId = feedId;
    this.status = status;
  }
}

export class ZestProtocolService {
  private hiro: HiroApiService;
  private contracts: ReturnType<typeof getZestContracts>;
  private vaaCache: { value: ClarityValue; fetchedAt: number } | null = null;
  private vaaInFlight: Promise<ClarityValue> | null = null;

  constructor(private network: Network) {
    this.hiro = getHiroApi(network);
    this.contracts = getZestContracts(network);
  }

  /**
   * Fetch fresh signed Pyth VAAs for all 3 Zest-registered feeds (BTC/USD, STX/USD, USDC/USD).
   *
   * The contract expects (optional (list 3 (buff 8192))) where each element is a separate VAA.
   * Hermes batches multiple feed IDs into one aggregate VAA by default, so we fetch each
   * feed individually via Promise.all to get 3 discrete buffers.
   *
   * Caches for 110s (Zest max-staleness = 120s, 10s broadcast margin).
   */
  private async fetchZestPriceFeeds(): Promise<ClarityValue> {
    const now = Date.now();
    if (this.vaaCache && now - this.vaaCache.fetchedAt < VAA_CACHE_TTL_MS) {
      return this.vaaCache.value;
    }

    // Coalesce concurrent callers: if a fetch is already in-flight, await it rather
    // than firing duplicate Hermes requests.
    if (this.vaaInFlight) {
      return this.vaaInFlight;
    }

    const pythApiKey = process.env.PYTH_API_KEY?.trim();

    this.vaaInFlight = (async () => {
      try {
        const vaas = await Promise.all(
          ZEST_PYTH_FEED_IDS.map(async (id) => {
            const url = `https://hermes.pyth.network/v2/updates/price/latest?ids[]=${id}&encoding=hex`;
            const res = pythApiKey
              ? await fetch(url, { headers: { Authorization: `Bearer ${pythApiKey}` } })
              : await fetch(url);
            if (!res.ok) throw new ZestPythUnavailableError(id, res.status, await res.text());
            const data = (await res.json()) as { binary?: { data?: string[] } };
            const hex = data?.binary?.data?.[0];
            if (!hex) throw new ZestPythUnavailableError(id, undefined, JSON.stringify(data).slice(0, 500));
            return bufferCV(Buffer.from(hex, "hex"));
          })
        );

        const value = someCV(listCV(vaas));
        this.vaaCache = { value, fetchedAt: Date.now() };
        return value;
      } finally {
        this.vaaInFlight = null;
      }
    })();

    return this.vaaInFlight;
  }

  private ensureMainnet(): void {
    if (!this.contracts) {
      throw new Error("Zest Protocol is only available on mainnet");
    }
  }

  /**
   * Get asset configuration from ZEST_ASSETS by symbol or contract ID
   */
  private getAssetConfig(assetOrSymbol: string): ZestAssetConfig {
    // Check by symbol first (case-insensitive)
    const bySymbol = Object.values(ZEST_ASSETS).find(
      (a) => a.symbol.toLowerCase() === assetOrSymbol.toLowerCase()
    );
    if (bySymbol) return bySymbol;

    // Check by token contract ID
    const byContract = Object.values(ZEST_ASSETS).find(
      (a) => a.token === assetOrSymbol
    );
    if (byContract) return byContract;

    throw new Error(
      `Unknown Zest asset: ${assetOrSymbol}. Use zest_list_assets to see available assets.`
    );
  }

  /**
   * Get all supported assets from Zest Protocol (v0-8-market)
   */
  async getAssets(): Promise<ZestAsset[]> {
    this.ensureMainnet();

    return Object.values(ZEST_ASSETS).map((asset) => ({
      contractId: asset.token,
      symbol: asset.symbol,
      name: asset.name,
      decimals: asset.decimals,
    }));
  }

  /**
   * Resolve an asset symbol or contract ID to a full contract ID
   */
  async resolveAsset(assetOrSymbol: string): Promise<string> {
    if (assetOrSymbol.includes(".")) {
      return assetOrSymbol;
    }
    const config = this.getAssetConfig(assetOrSymbol);
    return config.token;
  }

  /**
   * Get user's full position on Zest via v0-5-data.get-user-position(account, price-feeds).
   * Returns collateral, debt, health factor, and LTV data in a single call.
   */
  async getUserPosition(
    asset: string,
    userAddress: string
  ): Promise<ZestUserPosition | null> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);

    const result = await this.hiro.callReadOnlyFunction(
      this.contracts!.data,
      "get-user-position",
      [principalCV(userAddress), noneCV()],
      userAddress
    );

    if (!result.okay || !result.result) {
      throw new Error(
        `Failed to read Zest position for ${userAddress}: ${result.cause || "read-only call failed"}`
      );
    }

    const decoded = cvToJSON(hexToCV(result.result));
    if (decoded.success === false) {
      throw new Error(
        `Zest get-user-position returned (err u${decoded.value?.value}) for ${userAddress}`
      );
    }

    // Unwrap (ok ...) → tuple with nested .value from cvToJSON
    const position = decoded.value?.value;
    if (!position || !Array.isArray(position["collateral"]?.value) || !Array.isArray(position["debt"]?.value)) {
      throw new Error(`Unexpected Zest get-user-position response: ${JSON.stringify(decoded).slice(0, 500)}`);
    }

    // collateral: list of { aid: uint, amount: uint }
    // Collateral uses zToken IDs (assetId + 1): zSTX=1, zsBTC=3, zstSTX=5, etc.
    const zTokenId = assetConfig.assetId + 1;
    const collateralEntry = position["collateral"].value.find(
      (c: any) => String(c.value?.aid?.value) === String(zTokenId)
    );
    const suppliedShares = collateralEntry?.value?.amount?.value ?? "0";

    // debt: list of { actual-debt, asset-id, scaled-debt, ... }
    const debtEntry = position["debt"].value.find(
      (d: any) => String(d.value?.["asset-id"]?.value) === String(assetConfig.assetId)
    );
    const borrowed = debtEntry?.value?.["actual-debt"]?.value ?? "0";

    return {
      asset,
      suppliedShares,
      borrowed,
      healthFactor: position["health-factor"]?.value,
    };
  }

  /**
   * Check whether an account currently has any open debt positions in v0-market-vault.
   * Used by withdraw() because v0-8-market.collateral-remove only loads Pyth price feeds
   * when (len (get debt position)) > 0.
   */
  private async hasOpenDebt(userAddress: string): Promise<boolean> {
    const vaultResult = await this.hiro.callReadOnlyFunction(
      this.contracts!.marketVault,
      "get-position",
      [principalCV(userAddress), uintCV(0xffffffffn)],
      userAddress
    );
    if (!vaultResult.okay || !vaultResult.result) {
      throw new Error(
        `Failed to read Zest vault position for ${userAddress}: ${vaultResult.cause || "read-only call failed"}`
      );
    }
    const decoded = cvToJSON(hexToCV(vaultResult.result));
    if (decoded.success === false) {
      throw new Error(
        `Zest v0-market-vault get-position returned (err u${decoded.value?.value}) for ${userAddress}`
      );
    }
    const debtList = decoded.value?.value?.["debt"]?.value;
    if (!Array.isArray(debtList)) {
      throw new Error(`Unexpected Zest get-position response: ${JSON.stringify(decoded).slice(0, 500)}`);
    }
    return debtList.length > 0;
  }

  /**
   * Get detailed per-asset supply balances via the data helper.
   * Returns vault share balances, underlying equivalents, and market collateral.
   */
  async getUserSupplies(userAddress: string): Promise<Record<string, unknown> | null> {
    this.ensureMainnet();

    try {
      const result = await this.hiro.callReadOnlyFunction(
        this.contracts!.data,
        "get-supplies-user",
        [principalCV(userAddress)],
        userAddress
      );

      if (!result.okay || !result.result) {
        return null;
      }

      return cvToJSON(hexToCV(result.result));
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  /**
   * Build post-conditions for a principal sending tokens.
   * Handles wSTX (native STX transfers) vs FT transfers.
   */
  private buildSendPC(
    principal: string,
    amount: bigint,
    assetConfig: ZestAssetConfig,
    mode: "eq" | "lte"
  ) {
    if (assetConfig.isNativeStx) {
      return mode === "eq"
        ? Pc.principal(principal).willSendEq(amount).ustx()
        : Pc.principal(principal).willSendLte(amount).ustx();
    }
    const builder = mode === "eq"
      ? Pc.principal(principal).willSendEq(amount)
      : Pc.principal(principal).willSendLte(amount);
    return builder.ft(
      assetConfig.token as `${string}.${string}`,
      assetConfig.tokenAssetName!
    );
  }

  /**
   * Query the vault's convert-to-assets to predict underlying amount for a given share amount.
   * Used to set accurate post-conditions for withdraw operations (shares appreciate over time).
   */
  private async getExpectedUnderlying(
    assetConfig: ZestAssetConfig,
    shares: bigint,
    senderAddress: string
  ): Promise<bigint> {
    try {
      const result = await this.hiro.callReadOnlyFunction(
        assetConfig.vault,
        "convert-to-assets",
        [uintCV(shares)],
        senderAddress
      );
      if (result.okay && result.result) {
        const decoded = cvToJSON(hexToCV(result.result));
        const value = decoded?.value?.value ?? decoded?.value;
        if (value !== undefined) {
          return BigInt(value);
        }
      }
    } catch (error) {
      // Only fall back to the shares lower-bound estimate when the vault
      // function is missing — network/server failures must surface, or the
      // post-conditions built from this value would be silently wrong.
      if (!isNotFoundError(error)) throw error;
    }
    return shares;
  }

  /**
   * Query the vault's convert-to-shares to predict zToken amount for a given underlying amount.
   * Used to set accurate post-conditions for supply operations.
   */
  private async getExpectedShares(
    assetConfig: ZestAssetConfig,
    amount: bigint,
    senderAddress: string
  ): Promise<bigint> {
    try {
      const result = await this.hiro.callReadOnlyFunction(
        assetConfig.vault,
        "convert-to-shares",
        [uintCV(amount)],
        senderAddress
      );
      if (result.okay && result.result) {
        const decoded = cvToJSON(hexToCV(result.result));
        const value = decoded?.value?.value ?? decoded?.value;
        if (value !== undefined) {
          return BigInt(value);
        }
      }
    } catch (error) {
      // Same rationale as getUnderlyingFromShares: estimate only on 404.
      if (!isNotFoundError(error)) throw error;
    }
    return amount;
  }

  /**
   * Supply assets to Zest Protocol via market's supply-collateral-add.
   * Atomically deposits into vault and adds zTokens as collateral.
   * This earns yield AND provides borrowing power.
   *
   * Token flow (3 ft-transfers):
   * 1. user → market (underlying)
   * 2. market → vault (underlying)
   * 3. user → market-vault (zTokens, minted to user then transferred)
   *
   * Contract: v0-8-market.supply-collateral-add(ft, amount, min-shares, price-feeds)
   */
  async supply(
    account: Account,
    asset: string,
    amount: bigint,
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(this.contracts!.market);
    const [assetAddr, assetName] = parseContractIdTuple(assetConfig.token);

    // Pre-query expected zToken shares for accurate post-conditions
    const expectedShares = await this.getExpectedShares(assetConfig, amount, account.address);

    const functionArgs: ClarityValue[] = [
      contractPrincipalCV(assetAddr, assetName),  // ft (underlying token)
      uintCV(amount),                              // amount
      uintCV(expectedShares > 0n ? (expectedShares * 95n) / 100n : 0n),  // min-shares (5% slippage tolerance)
      noneCV(),                                    // price-feeds (use cached)
    ];

    // Post-conditions for all 3 ft-transfers:
    // 1. User sends underlying → market
    // 2. Market forwards underlying → vault
    // 3. User sends minted zTokens → market-vault (as collateral)
    const postConditions = [
      this.buildSendPC(account.address, amount, assetConfig, "eq"),
      this.buildSendPC(ZEST_V2_MARKET, amount, assetConfig, "lte"),
      Pc.principal(account.address)
        .willSendLte(expectedShares)
        .ft(assetConfig.vault as `${string}.${string}`, "zft"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "supply-collateral-add",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Add existing zTokens as collateral on Zest Protocol.
   * Use this when you deposited directly to a vault (via depositToVault)
   * and need to register those zTokens as collateral for borrowing.
   *
   * Note: supply() already calls supply-collateral-add which handles this
   * atomically. This method is only needed for the deposit → collateral flow.
   *
   * Token flow (1 ft-transfer):
   * 1. user → market-vault (zTokens registered as collateral)
   *
   * Contract: v0-8-market.collateral-add(ft, amount, price-feeds)
   */
  async enableCollateral(
    account: Account,
    asset: string,
    amount: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(this.contracts!.market);
    const [vaultAddr, vaultName] = parseContractIdTuple(assetConfig.vault);

    // collateral-add only reads price feeds when the account already has debt.
    const hasDebt = await this.hasOpenDebt(account.address);
    const functionArgs: ClarityValue[] = [
      contractPrincipalCV(vaultAddr, vaultName),    // ft (zToken vault contract)
      uintCV(amount),                                // amount of zTokens
      hasDebt ? await this.fetchZestPriceFeeds() : noneCV(), // price-feeds
    ];

    // Post-condition: user sends zTokens to market-vault
    const postConditions = [
      Pc.principal(account.address)
        .willSendLte(amount)
        .ft(assetConfig.vault as `${string}.${string}`, "zft"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "collateral-add",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Withdraw assets from Zest Protocol via market's collateral-remove-redeem.
   * Atomically removes zToken collateral and redeems for underlying.
   *
   * Token flow (3 ft-transfers):
   * 1. market-vault → market (zTokens released from collateral)
   * 2. market → vault (zTokens for redemption/burn)
   * 3. vault → user (underlying redeemed)
   *
   * Contract: v0-8-market.collateral-remove-redeem(ft, amount, min-underlying, receiver, price-feeds)
   *
   * @param amount - Amount in zToken shares to withdraw
   */
  async withdraw(
    account: Account,
    asset: string,
    amount: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(this.contracts!.market);
    const [vaultAddr, vaultName] = parseContractIdTuple(assetConfig.vault);

    // Pre-query: how much underlying will we get for these shares?
    // Shares appreciate over time, so underlying > shares amount.
    const expectedUnderlying = await this.getExpectedUnderlying(assetConfig, amount, account.address);

    // v0-8-market.collateral-remove only loads Pyth price feeds when the user has open debt.
    const hasDebt = await this.hasOpenDebt(account.address);
    const priceFeeds = hasDebt ? await this.fetchZestPriceFeeds() : noneCV();

    const functionArgs: ClarityValue[] = [
      contractPrincipalCV(vaultAddr, vaultName),    // ft (zToken / vault contract, NOT underlying)
      uintCV(amount),                                // amount (zToken shares)
      uintCV(expectedUnderlying > 0n ? (expectedUnderlying * 95n) / 100n : 0n),  // min-underlying (5% slippage tolerance)
      noneCV(),                                      // receiver (none = tx-sender)
      priceFeeds,                                    // price-feeds: fresh Pyth VAAs when indebted, none when debt=0
    ];

    // Post-conditions (Deny mode requires ALL ft-transfers to be covered):
    // 1. market-vault transfers zTokens (collateral release)
    // 2. market transfers zTokens (internal accounting)
    // 3. vault sends underlying → user (redemption, amount = convert-to-assets result)
    const postConditions = [
      Pc.principal(ZEST_V2_MARKET_VAULT as `${string}.${string}`)
        .willSendLte(amount)
        .ft(assetConfig.vault as `${string}.${string}`, "zft"),
      Pc.principal(ZEST_V2_MARKET as `${string}.${string}`)
        .willSendLte(amount)
        .ft(assetConfig.vault as `${string}.${string}`, "zft"),
      this.buildSendPC(assetConfig.vault, expectedUnderlying, assetConfig, "lte"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "collateral-remove-redeem",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Borrow assets from Zest v2 via market's borrow function.
   * Requires sufficient collateral to maintain healthy LTV.
   *
   * Token flow (1 ft-transfer):
   * 1. vault → user (borrowed underlying)
   *
   * Contract: v0-8-market.borrow(ft, amount, receiver, price-feeds)
   */
  async borrow(
    account: Account,
    asset: string,
    amount: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(this.contracts!.market);
    const [assetAddr, assetName] = parseContractIdTuple(assetConfig.token);

    const functionArgs: ClarityValue[] = [
      contractPrincipalCV(assetAddr, assetName),    // ft (token to borrow)
      uintCV(amount),                                // amount
      noneCV(),                                      // receiver (none = tx-sender)
      await this.fetchZestPriceFeeds(),              // price-feeds: fresh Pyth VAAs required for LTV check
    ];

    // Post-condition: vault sends borrowed underlying to user
    const postConditions = [
      this.buildSendPC(assetConfig.vault, amount, assetConfig, "lte"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "borrow",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Repay borrowed assets on Zest v2.
   *
   * Token flow (1 ft-transfer):
   * 1. user → vault (repayment, amount may be capped to actual debt on-chain)
   *
   * Contract: v0-8-market.repay(ft, amount, on-behalf-of)
   */
  async repay(
    account: Account,
    asset: string,
    amount: bigint,
    onBehalfOf?: string
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(this.contracts!.market);
    const [assetAddr, assetName] = parseContractIdTuple(assetConfig.token);

    // v0-8-market.repay unwraps the borrower's debt entry for this asset; with no debt the
    // call aborts (err none) and the fee is lost. Read the debt first.
    const borrower = onBehalfOf ?? account.address;
    const position = await this.getUserPosition(asset, borrower);
    if (!position || BigInt(position.borrowed) === 0n) {
      throw new Error(
        `Zest reports no ${assetConfig.symbol} debt for ${borrower} (get-user-position actual-debt = 0); nothing to repay.`
      );
    }

    const functionArgs: ClarityValue[] = [
      contractPrincipalCV(assetAddr, assetName),                               // ft
      uintCV(amount),                                                           // amount
      onBehalfOf ? someCV(principalCV(onBehalfOf)) : noneCV(),                 // on-behalf-of
    ];

    // Post-condition: user sends repayment (use lte since contract may cap to actual debt)
    const postConditions = [
      this.buildSendPC(account.address, amount, assetConfig, "lte"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "repay",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Deposit directly into a Zest v2 vault for yield without collateral.
   * Mints zTokens that earn supply yield. Simpler than supply-collateral-add
   * but the zTokens won't be usable as collateral for borrowing.
   *
   * Token flow (1 ft-transfer):
   * 1. user → vault (underlying)
   * Note: zTokens minted to recipient (ft-mint, no PC needed)
   *
   * Contract: vault.deposit(amount, min-out, recipient)
   */
  async depositToVault(
    account: Account,
    asset: string,
    amount: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(assetConfig.vault);

    const functionArgs: ClarityValue[] = [
      uintCV(amount),                     // amount
      uintCV(0n),                          // min-out (0 = no slippage protection)
      principalCV(account.address),        // recipient
    ];

    // Post-condition: user sends underlying token to vault
    const postConditions = [
      this.buildSendPC(account.address, amount, assetConfig, "eq"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "deposit",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }

  /**
   * Redeem zTokens from a Zest v2 vault for underlying assets.
   *
   * Token flow:
   * 1. user sends zTokens → vault (ft-burn, but transfer happens first)
   * 2. vault sends underlying → recipient
   *
   * Contract: vault.redeem(amount, min-out, recipient)
   *
   * @param amount - Amount of zTokens to redeem
   */
  async redeemFromVault(
    account: Account,
    asset: string,
    amount: bigint
  ): Promise<TransferResult> {
    this.ensureMainnet();

    const assetConfig = this.getAssetConfig(asset);
    const { address, name } = parseContractId(assetConfig.vault);

    // Pre-query: shares → underlying (shares appreciate, so underlying > shares)
    const expectedUnderlying = await this.getExpectedUnderlying(assetConfig, amount, account.address);

    const functionArgs: ClarityValue[] = [
      uintCV(amount),                     // amount (zToken shares)
      uintCV(0n),                          // min-out (0 = no slippage protection)
      principalCV(account.address),        // recipient
    ];

    // Post-conditions:
    // 1. Vault sends underlying to user (amount from convert-to-assets)
    const postConditions = [
      this.buildSendPC(assetConfig.vault, expectedUnderlying, assetConfig, "lte"),
    ];

    return callContract(account, {
      contractAddress: address,
      contractName: name,
      functionName: "redeem",
      functionArgs,
      postConditionMode: PostConditionMode.Deny,
      postConditions,
    });
  }
}

let _zestServiceInstance: ZestProtocolService | null = null;

export function getZestProtocolService(network: Network): ZestProtocolService {
  if (!_zestServiceInstance || _zestServiceInstance["network"] !== network) {
    _zestServiceInstance = new ZestProtocolService(network);
  }
  return _zestServiceInstance;
}
