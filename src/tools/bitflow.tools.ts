import { confirmedTxResponse } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAccount, getWalletAddress, NETWORK } from "../services/x402.service.js";
import { getBitflowService, type BitflowService } from "../services/bitflow.service.js";
import {
  fromBaseUnits,
  toBaseUnits,
  isDigits,
  type BitflowV2Route,
  type BitflowV2Token,
} from "../services/bitflow-quotes.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { getHiroApi } from "../services/hiro-api.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse, resolveFeeSetting } from "../utils/index.js";
import { stacksAddressSchema } from "../utils/stacks-address.js";

/** Price impact (absolute, basis points) above which a swap needs confirmHighImpact. */
const HIGH_IMPACT_BPS = 500;

/** Bitflow's STX token: a SIP-010 wrapper over native STX (balance is the account's STX). */
const BITFLOW_STX_TOKEN = "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.token-stx-v-1-2";

async function resolveSwapInputs(
  bitflowService: BitflowService,
  tokenX: string,
  tokenY: string,
  amountIn: string,
  amountUnit: "human" | "base"
): Promise<{ x: BitflowV2Token; y: BitflowV2Token; amountInBase: string }> {
  const [x, y] = await Promise.all([
    bitflowService.resolveToken(tokenX),
    bitflowService.resolveToken(tokenY),
  ]);
  let amountInBase: string;
  if (amountUnit === "base") {
    const trimmed = amountIn.trim();
    if (!isDigits(trimmed) || BigInt(trimmed) === 0n) {
      throw new Error("amountIn must be a positive integer when amountUnit='base'");
    }
    amountInBase = BigInt(trimmed).toString();
  } else {
    amountInBase = toBaseUnits(amountIn, x.decimals, x.symbol);
  }
  return { x, y, amountInBase };
}

function tokenSummary(t: BitflowV2Token) {
  return { contractId: t.contract_address, symbol: t.symbol, decimals: t.decimals };
}

function routeSummary(r: BitflowV2Route) {
  return {
    amountOut: fromBaseUnits(r.amount_out, r.output_token_decimals),
    amountOutBase: r.amount_out,
    minAmountOut: fromBaseUnits(r.min_amount_out, r.output_token_decimals),
    minAmountOutBase: r.min_amount_out,
    slippageTolerancePct: r.slippage_tolerance,
    priceImpactBps: r.price_impact_bps,
    feeBase: r.fee,
    tokenPath: r.route_path,
    hops: r.execution_path.map((h) => ({ pool: h.pool_id, ammType: h.amm_type, feeBps: h.fee_bps })),
    executable: r.executable,
    ...(r.reject_reason ? { rejectReason: r.reject_reason } : {}),
  };
}

export function registerBitflowTools(server: McpServer): void {
  // ==========================================================================
  // Public API Tools (No API Key Required)
  // ==========================================================================

  // Get ticker data
  server.registerTool(
    "bitflow_get_ticker",
    {
      description: `Get market ticker data from Bitflow DEX.

Returns price, volume, and liquidity data for all trading pairs.
This endpoint does NOT require an API key.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        baseCurrency: z
          .string()
          .optional()
          .describe("Optional: filter by base currency contract ID"),
        targetCurrency: z
          .string()
          .optional()
          .describe("Optional: filter by target currency contract ID"),
      }),
    },
    async ({ baseCurrency, targetCurrency }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        if (baseCurrency && targetCurrency) {
          const ticker = await bitflowService.getTickerByPair(baseCurrency, targetCurrency);
          if (!ticker) {
            return createJsonErrorResponse({
              error: "Trading pair not found",
              baseCurrency,
              targetCurrency,
            });
          }
          return createJsonResponse({
            network: NETWORK,
            ticker,
          });
        }

        // One filter alone narrows by that side of the pair.
        const tickers = (await bitflowService.getTicker()).filter(
          (t) =>
            (!baseCurrency || t.base_currency === baseCurrency) &&
            (!targetCurrency || t.target_currency === targetCurrency)
        );

        return createJsonResponse({
          network: NETWORK,
          pairCount: tickers.length,
          tickers: tickers.slice(0, 50), // Limit to 50 for readability
          note: tickers.length > 50 ? `Showing 50 of ${tickers.length} pairs` : undefined,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // Quote engine v2 tools (No API Key Required)
  // ==========================================================================

  const tokenArg = (role: string) =>
    z
      .string()
      .describe(
        `${role} token: contract id (e.g. 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token'), a symbol that names one Bitflow token (e.g. 'STX', 'sBTC'), or a legacy id (e.g. 'token-stx')`
      );
  const amountInArg = z
    .string()
    .describe("Amount of the input token, in the unit given by amountUnit");
  const amountUnitArg = z
    .enum(["human", "base"])
    .describe("'human' (decimal, e.g. '2' for 2 STX) or 'base' (smallest integer units, e.g. '2000000' for 2 STX)");

  server.registerTool(
    "bitflow_get_tokens",
    {
      description: `List the tokens Bitflow's quote engine can swap (contract id, symbol, decimals).

Symbols are not unique (e.g. two aeUSDC contracts); pass contract ids to the other bitflow tools when a symbol is ambiguous.
No API key required. Mainnet only.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({ error: "Bitflow is only available on mainnet", network: NETWORK });
        }
        const tokens = await getBitflowService(NETWORK).getAvailableTokens();
        return createJsonResponse({ network: NETWORK, tokenCount: tokens.length, tokens });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "bitflow_get_swap_targets",
    {
      description: `List the tokens a given token can be swapped into on Bitflow (quote engine /pairs).

No API key required. Mainnet only.`,
      inputSchema: z.object({
        tokenId: tokenArg("Input"),
      }),
    },
    async ({ tokenId }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({ error: "Bitflow is only available on mainnet", network: NETWORK });
        }
        const bitflowService = getBitflowService(NETWORK);
        const token = await bitflowService.resolveToken(tokenId);
        const pairs = await bitflowService.getSwapTargets(token);
        return createJsonResponse({
          network: NETWORK,
          inputToken: tokenSummary(token),
          targetCount: pairs.length,
          targets: pairs.map((p) => ({
            contractId: p.output_token,
            symbol: p.output_token_symbol,
            decimals: p.output_token_decimals,
            directPools: p.pools_id,
          })),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "bitflow_get_quote",
    {
      description: `Get a swap quote from Bitflow's quote engine: expected output, minimum output after slippage, price impact, route, and the best route this server can execute.

No API key required. Mainnet only.`,
      inputSchema: z.object({
        tokenX: tokenArg("Input"),
        tokenY: tokenArg("Output"),
        amountIn: amountInArg,
        amountUnit: amountUnitArg,
        slippageTolerance: z
          .number()
          .gt(0)
          .max(0.5)
          .optional()
          .describe("Slippage tolerance as a decimal (0.01 = 1%). Default: Bitflow's (3%)."),
      }),
    },
    async ({ tokenX, tokenY, amountIn, amountUnit, slippageTolerance }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({ error: "Bitflow is only available on mainnet", network: NETWORK });
        }
        const bitflowService = getBitflowService(NETWORK);
        const { x, y, amountInBase } = await resolveSwapInputs(bitflowService, tokenX, tokenY, amountIn, amountUnit);
        const quote = await bitflowService.getQuote(
          x,
          y,
          amountInBase,
          slippageTolerance !== undefined ? slippageTolerance * 100 : undefined
        );
        const executable = quote.best_executable ?? (quote.executable ? quote : null);
        return createJsonResponse({
          network: NETWORK,
          tokenIn: tokenSummary(x),
          tokenOut: tokenSummary(y),
          amountIn: fromBaseUnits(amountInBase, x.decimals),
          amountInBase,
          bestRoute: routeSummary(quote),
          bestExecutableRoute: executable ? routeSummary(executable) : null,
          ...(executable && Math.abs(executable.price_impact_bps) > HIGH_IMPACT_BPS
            ? { highImpactWarning: `Price impact is ${executable.price_impact_bps} bps; bitflow_swap needs confirmHighImpact=true above ${HIGH_IMPACT_BPS} bps.` }
            : {}),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "bitflow_get_routes",
    {
      description: `List every route Bitflow's quote engine finds for a swap amount, best first, with output, price impact and whether this server can execute it.

No API key required. Mainnet only.`,
      inputSchema: z.object({
        tokenX: tokenArg("Input"),
        tokenY: tokenArg("Output"),
        amountIn: amountInArg,
        amountUnit: amountUnitArg,
      }),
    },
    async ({ tokenX, tokenY, amountIn, amountUnit }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({ error: "Bitflow is only available on mainnet", network: NETWORK });
        }
        const bitflowService = getBitflowService(NETWORK);
        const { x, y, amountInBase } = await resolveSwapInputs(bitflowService, tokenX, tokenY, amountIn, amountUnit);
        const multi = await bitflowService.getRoutes(x, y, amountInBase);
        return createJsonResponse({
          network: NETWORK,
          tokenIn: tokenSummary(x),
          tokenOut: tokenSummary(y),
          amountInBase,
          bestRouteIndex: multi.best_route_index,
          routeCount: multi.routes.length,
          routes: multi.routes.map(routeSummary),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "bitflow_swap",
    {
      description: `Swap tokens on Bitflow along the best executable route from its quote engine.

The router call and post conditions come from Bitflow's /quotes/v2/swap; the transaction is signed in Deny mode and the result is read from the chain.
No API key required. Requires an unlocked wallet holding the input amount. Mainnet only.`,
      inputSchema: z.object({
        tokenX: tokenArg("Input"),
        tokenY: tokenArg("Output"),
        amountIn: amountInArg,
        amountUnit: amountUnitArg,
        slippageTolerance: z
          .number()
          .gt(0)
          .max(0.5)
          .optional()
          .default(0.01)
          .describe("Slippage tolerance as a decimal (default 0.01 = 1%)"),
        fee: z
          .string()
          .optional()
          .describe("Optional fee: 'low' | 'medium' | 'high' preset or micro-STX amount. If omitted, auto-estimated."),
        confirmHighImpact: z
          .boolean()
          .optional()
          .default(false)
          .describe(`Set true to swap when price impact is above ${HIGH_IMPACT_BPS} bps`),
      }),
    },
    async ({ tokenX, tokenY, amountIn, amountUnit, slippageTolerance, fee, confirmHighImpact }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({ error: "Bitflow is only available on mainnet", network: NETWORK });
        }
        const bitflowService = getBitflowService(NETWORK);
        const { x, y, amountInBase } = await resolveSwapInputs(bitflowService, tokenX, tokenY, amountIn, amountUnit);
        const slippagePct = slippageTolerance * 100;
        const quote = await bitflowService.getQuote(x, y, amountInBase, slippagePct);
        const route = quote.best_executable ?? (quote.executable ? quote : null);
        if (!route) {
          throw new Error(
            `Bitflow has no executable route from ${x.symbol} to ${y.symbol}: ${quote.reject_reason ?? "best_executable is null"}`
          );
        }
        if (Math.abs(route.price_impact_bps) > HIGH_IMPACT_BPS && !confirmHighImpact) {
          return createJsonErrorResponse({
            error: "High price impact swap requires explicit confirmation",
            message: `This swap's price impact is ${route.price_impact_bps} bps (threshold ${HIGH_IMPACT_BPS}). Set confirmHighImpact=true to proceed.`,
            route: routeSummary(route),
            requiredParam: "confirmHighImpact",
          });
        }

        const account = await getAccount();
        const hiroApi = getHiroApi(NETWORK);
        let balanceBase: bigint;
        if (x.contract_address === BITFLOW_STX_TOKEN) {
          const stx = await hiroApi.getStxBalance(account.address);
          balanceBase = BigInt(stx.balance) - BigInt(stx.locked);
        } else {
          balanceBase = BigInt(await hiroApi.getTokenBalance(account.address, x.contract_address));
        }
        if (balanceBase < BigInt(amountInBase)) {
          throw new Error(
            `Insufficient ${x.symbol}: ${account.address} holds ${fromBaseUnits(balanceBase.toString(), x.decimals)} ${x.symbol} (unlocked), the swap needs ${fromBaseUnits(amountInBase, x.decimals)}.`
          );
        }

        const resolvedFee = await resolveFeeSetting(fee, NETWORK, "contract_call");
        const { result, params } = await bitflowService.swap(
          account,
          x,
          y,
          amountInBase,
          slippagePct,
          route,
          resolvedFee
        );

        return await confirmedTxResponse(result.txid, {
          swap: {
            tokenIn: tokenSummary(x),
            tokenOut: tokenSummary(y),
            amountIn: fromBaseUnits(amountInBase, x.decimals),
            amountInBase,
            router: `${params.swap_contract}::${params.function_name}`,
            quote: routeSummary(route),
          },
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // Keeper Tools
  // ==========================================================================

  // Get or create keeper contract
  server.registerTool(
    "bitflow_get_keeper_contract",
    {
      description: `Get or create a Bitflow Keeper contract for automated swaps.

Keeper contracts enable scheduled/automated token swaps.
Returns an existing Keeper contract if present; creating a new contract requires an unlocked wallet (Bitflow Keeper requires signed requests).
No API key required (public rate limits); BITFLOW_KEEPER_API_KEY raises them.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        stacksAddress: stacksAddressSchema
          .optional()
          .describe("Stacks address (uses wallet if not specified)"),
      }),
    },
    async ({ stacksAddress }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        // A wallet is optional here (reading an existing Keeper contract needs none),
        // so only load one when it is configured; errors loading it still surface.
        const walletConfigured =
          getWalletManager().isUnlocked() || Boolean(process.env.CLIENT_MNEMONIC);
        const account = walletConfigured ? await getAccount() : undefined;
        const address = stacksAddress || account?.address || (await getWalletAddress());
        const result = await bitflowService.getOrCreateKeeperContract(
          address,
          undefined,
          account
        );

        return createJsonResponse({
          network: NETWORK,
          address,
          contractIdentifier: result.contractIdentifier,
          status: result.status,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Create keeper order
  server.registerTool(
    "bitflow_create_order",
    {
      description: `Create an automated swap order via Bitflow Keeper.

Creates a pending order that will be executed by the Keeper service.
Requires an unlocked wallet (Bitflow Keeper requires signed requests).
No API key required (public rate limits); BITFLOW_KEEPER_API_KEY raises them.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        contractIdentifier: z.string().describe("Keeper contract identifier"),
        actionType: z.string().describe("Action type (e.g., 'SWAP_XYK_SWAP_HELPER')"),
        fundingTokens: z
          .record(z.string(), z.string())
          .describe("Map of token IDs to amounts for funding"),
        actionAmount: z.string().describe("Amount for the action"),
        minReceivedAmount: z
          .string()
          .refine((v) => isDigits(v) && BigInt(v) > 0n, "minReceivedAmount must be a positive whole number of base units")
          .describe("Minimum amount to receive, in the output token's base units (slippage protection; the Keeper requires it)"),
        autoAdjust: z
          .boolean()
          .optional()
          .default(true)
          .describe("Auto-adjust minimum received based on market (default true)"),
      }),
    },
    async ({ contractIdentifier, actionType, fundingTokens, actionAmount, minReceivedAmount, autoAdjust }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        const account = await getAccount();
        const result = await bitflowService.createKeeperOrder({
          contractIdentifier,
          stacksAddress: account.address,
          actionType,
          fundingTokens,
          actionAmount,
          minReceived: { amount: minReceivedAmount, autoAdjust: autoAdjust ?? true },
          account,
        });

        return createJsonResponse({
          success: true,
          network: NETWORK,
          orderId: result.orderId,
          status: result.status,
          order: {
            contractIdentifier,
            actionType,
            fundingTokens,
            actionAmount,
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get keeper order
  server.registerTool(
    "bitflow_get_order",
    {
      description: `Get details of a Bitflow Keeper order.

Retrieves the status and details of a specific order.
No API key required (public rate limits); BITFLOW_KEEPER_API_KEY raises them.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        orderId: z.string().describe("The order ID to retrieve"),
      }),
    },
    async ({ orderId }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        const order = await bitflowService.getKeeperOrder(orderId);

        return createJsonResponse({
          network: NETWORK,
          order,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Cancel keeper order
  server.registerTool(
    "bitflow_cancel_order",
    {
      description: `Cancel a Bitflow Keeper order.

Cancels a pending order before execution.
Requires an unlocked wallet (Bitflow Keeper requires signed requests).
No API key required (public rate limits); BITFLOW_KEEPER_API_KEY raises them.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        orderId: z.string().describe("The order ID to cancel"),
      }),
    },
    async ({ orderId }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        const account = await getAccount();
        const result = await bitflowService.cancelKeeperOrder(orderId, account);

        return createJsonResponse({
          network: NETWORK,
          orderId,
          cancelled: result.success,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get keeper user info
  server.registerTool(
    "bitflow_get_keeper_user",
    {
      description: `Get Bitflow Keeper user info and orders.

Retrieves user's keeper contracts and order history.
No API key required (public rate limits); BITFLOW_KEEPER_API_KEY raises them.

Note: Bitflow is only available on mainnet.`,
      inputSchema: z.object({
        stacksAddress: stacksAddressSchema
          .optional()
          .describe("Stacks address (uses wallet if not specified)"),
      }),
    },
    async ({ stacksAddress }) => {
      try {
        if (NETWORK !== "mainnet") {
          return createJsonErrorResponse({
            error: "Bitflow is only available on mainnet",
            network: NETWORK,
          });
        }

        const bitflowService = getBitflowService(NETWORK);

        const address = stacksAddress || (await getWalletAddress());
        const userInfo = await bitflowService.getKeeperUser(address);

        return createJsonResponse({
          network: NETWORK,
          userInfo,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
