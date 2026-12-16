import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  tupleCV,
  stringAsciiCV,
  uintCV,
  principalCV,
  noneCV,
  trueCV,
  falseCV,
} from "@stacks/transactions";
import {
  generateAuthId,
} from "../services/signing-key.service.js";
import { getPillarApi, PillarApiError } from "../services/pillar-api.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { NETWORK } from "../config/networks.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import {
  SBTC_CONTRACT,
  explorerTxUrl,
  requireActiveKey,
  formatSigAuthForApi,
} from "./pillar-direct-helpers.js";

export function registerPillarDirectOpsTools(server: McpServer): void {
  // ==========================================================================
  // Direct Operation Tools — twins of handoff tools
  //
  // Each tool: build SIP-018 structured data → sign locally → call Pillar
  // backend API with sigAuth → backend builds tx, sponsors gas, broadcasts.
  // ==========================================================================

  // --- pillar_direct_boost (twin of pillar_boost) ---
  server.registerTool(
    "pillar_direct_boost",
    {
      description:
        "Create or increase a leveraged sBTC position (up to 1.5x) on your Pillar smart wallet. " +
        "Agent-signed, no browser needed. Your sBTC is supplied to Zest, borrowed against, " +
        "and re-supplied for amplified Bitcoin exposure. Backend sponsors gas. " +
        "For simple yield without leverage, use pillar_direct_supply instead.",
      inputSchema: z.object({
        sbtcAmount: z
          .number()
          .positive()
          .describe("sBTC amount in sats to supply as collateral"),
        aeUsdcToBorrow: z
          .number()
          .positive()
          .describe("aeUSDC amount to borrow (6 decimals)"),
        minSbtcFromSwap: z
          .number()
          .positive()
          .describe("Min sBTC from swap in sats (slippage protection)"),
      }),
    },
    async ({ sbtcAmount, aeUsdcToBorrow, minSbtcFromSwap }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("pillar-boost"),
          "auth-id": uintCV(authId),
          "sbtc-amount": uintCV(sbtcAmount),
          "aeusdc-to-borrow": uintCV(aeUsdcToBorrow),
          "min-sbtc-from-swap": uintCV(minSbtcFromSwap),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/boost", {
          walletAddress: session.smartWallet,
          sbtcAmount,
          aeUsdcToBorrow,
          minSbtcFromSwap,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "pillar-boost",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_unwind (twin of pillar_unwind) ---
  server.registerTool(
    "pillar_direct_unwind",
    {
      description:
        "Close or reduce your leveraged sBTC position. Agent-signed, no browser needed. " +
        "Swaps sBTC to aeUSDC to repay debt, then withdraws remaining sBTC collateral. Backend sponsors gas.",
      inputSchema: z.object({
        sbtcToSwap: z
          .number()
          .positive()
          .describe("sBTC to swap to aeUSDC for repayment (in sats)"),
        sbtcToWithdraw: z
          .number()
          .min(0)
          .describe("sBTC to withdraw after repayment (in sats)"),
        minAeUsdcFromSwap: z
          .number()
          .positive()
          .describe("Min aeUSDC from swap (slippage protection, 6 decimals)"),
      }),
    },
    async ({ sbtcToSwap, sbtcToWithdraw, minAeUsdcFromSwap }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("pillar-unwind"),
          "auth-id": uintCV(authId),
          "sbtc-to-swap": uintCV(sbtcToSwap),
          "sbtc-to-withdraw": uintCV(sbtcToWithdraw),
          "min-aeusdc-from-swap": uintCV(minAeUsdcFromSwap),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/unwind", {
          walletAddress: session.smartWallet,
          sbtcToSwap,
          sbtcToWithdraw,
          minAeUsdcFromSwap,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "pillar-unwind",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_supply (twin of pillar_supply / Earn) ---
  // pillar_supply in handoff = add-collateral (0x leverage supply to Zest)
  server.registerTool(
    "pillar_direct_supply",
    {
      description:
        "Earn yield on your Bitcoin. Supply sBTC from your Pillar smart wallet to Zest Protocol. " +
        "No leverage, no liquidation risk. Agent-signed, no browser needed. Backend sponsors gas. " +
        "For leveraged exposure (1.5x), use pillar_direct_boost instead.",
      inputSchema: z.object({
        sbtcAmount: z
          .number()
          .positive()
          .describe("sBTC amount in sats to supply"),
      }),
    },
    async ({ sbtcAmount }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("pillar-add-collateral"),
          "auth-id": uintCV(authId),
          "sbtc-amount": uintCV(sbtcAmount),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/add-collateral", {
          walletAddress: session.smartWallet,
          sbtcAmount,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "pillar-add-collateral",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_send (twin of pillar_send) ---
  // pillar_send sends sBTC via sip010-transfer
  server.registerTool(
    "pillar_direct_send",
    {
      description:
        "Send sBTC from your Pillar smart wallet to a recipient. " +
        "Agent-signed, no browser needed. Supports BNS names, wallet names, or Stacks addresses. " +
        "Backend sponsors gas.",
      inputSchema: z.object({
        to: z
          .string()
          .describe(
            "Recipient: BNS name (muneeb.btc), Pillar wallet name, or Stacks address (SP...)"
          ),
        amount: z
          .number()
          .positive()
          .describe("Amount in satoshis"),
        recipientType: z
          .enum(["bns", "wallet", "address"])
          .default("bns")
          .describe("Type of recipient: 'bns' (default), 'wallet', or 'address'"),
      }),
    },
    async ({ to, amount, recipientType }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const api = getPillarApi();

        // Resolve recipient to a Stacks address before building the hash.
        // principalCV() only accepts SP/ST addresses — BNS/wallet names must be resolved first.
        let resolvedAddress: string;

        if (recipientType === "address" || to.startsWith("SP") || to.startsWith("ST")) {
          resolvedAddress = to;
        } else if (recipientType === "wallet") {
          // Pillar wallet name → look up contract address via backend
          const walletLookup = await api.get<{
            success: boolean;
            data: { contractAddress: string } | null;
          }>(`/api/smart-wallet/${to}`);
          if (!walletLookup.data?.contractAddress) {
            throw new Error(`Pillar wallet "${to}" not found.`);
          }
          resolvedAddress = walletLookup.data.contractAddress;
        } else {
          // BNS name → resolve via backend (same as frontend bnsApi.resolve)
          const bnsName = to.endsWith(".btc") ? to : `${to}.btc`;
          const bnsLookup = await api.get<{
            success: boolean;
            data: { address: string } | null;
          }>("/api/bns/resolve", { name: bnsName });
          if (!bnsLookup.data?.address) {
            throw new Error(`BNS name "${bnsName}" could not be resolved.`);
          }
          resolvedAddress = bnsLookup.data.address;
        }

        const authId = generateAuthId();
        const structuredData = tupleCV({
          topic: stringAsciiCV("sip010-transfer"),
          "auth-id": uintCV(authId),
          amount: uintCV(amount),
          recipient: principalCV(resolvedAddress),
          memo: noneCV(),
          sip010: principalCV(SBTC_CONTRACT),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/smart-wallet/sip010-transfer", {
          walletAddress: session.smartWallet,
          amount,
          recipient: resolvedAddress,
          sip010: SBTC_CONTRACT,
          tokenName: "sbtc-token",
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "sip010-transfer",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
          to,
          resolvedAddress,
          amount,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_auto_compound (twin of pillar_auto_compound) ---
  server.registerTool(
    "pillar_direct_auto_compound",
    {
      description:
        "Configure auto-compound for your Pillar wallet. " +
        "When enabled, a keeper automatically boosts when sBTC accumulates above the trigger. " +
        "Agent-signed, no browser needed. Backend sponsors gas.",
      inputSchema: z.object({
        enabled: z.boolean().describe("Enable or disable auto-compound"),
        minSbtc: z
          .number()
          .min(0)
          .describe("Minimum sBTC to keep in wallet (in sats)"),
        trigger: z
          .number()
          .positive()
          .describe(
            "sBTC amount above minimum that triggers auto-compound (in sats)"
          ),
      }),
    },
    async ({ enabled, minSbtc, trigger }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("set-keeper-auto-compound"),
          "auth-id": uintCV(authId),
          enabled: enabled ? trueCV() : falseCV(),
          "min-sbtc": uintCV(minSbtc),
          trigger: uintCV(trigger),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/set-auto-compound", {
          walletAddress: session.smartWallet,
          enabled,
          minSbtc,
          trigger,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "set-keeper-auto-compound",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_position (twin of pillar_position) ---
  // Read-only — no signing needed, just fetches balances
  server.registerTool(
    "pillar_direct_position",
    {
      description:
        "View your Pillar smart wallet balances (STX, sBTC, aeUSDC) and Zest position. " +
        "No signing needed — reads on-chain data.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { session } = await requireActiveKey();
        const api = getPillarApi();

        // Extract wallet name from contract address (e.g. "SPxxx.telegram-wallet" → "telegram-wallet")
        const contractParts = session.smartWallet.split(".");
        const walletName = contractParts[1] || session.smartWallet;

        // First check wallet status in backend
        let walletStatus: string | null = null;
        try {
          const walletInfo = await api.get<{
            success: boolean;
            data: { status: string; contractAddress: string } | null;
          }>(`/api/smart-wallet/${walletName}`);
          walletStatus = walletInfo.data?.status || null;
        } catch (error) {
          // 404 = wallet not registered in backend. Anything else (network,
          // 5xx) must surface, or an initialized wallet gets misreported.
          if (!(error instanceof PillarApiError && error.status === 404)) {
            throw error;
          }
        }

        if (!walletStatus || walletStatus === "pending_init") {
          return createJsonResponse({
            success: true,
            walletAddress: session.smartWallet,
            status: walletStatus || "unknown",
            message: "Wallet is still being onboarded. The on-chain deployment may be confirmed " +
              "but the backend hasn't synced yet. Try again in a minute.",
          });
        }

        // Fetch on-chain balances (STX, sBTC, aeUSDC) from Hiro API
        const hiro = getHiroApi(NETWORK);
        let stxBalance = "0";
        let sbtcBalanceSats = 0;
        let aeusdcBalance = 0;
        let balanceApiError: string | null = null;

        try {
          const balances = await hiro.getAccountBalances(session.smartWallet);

          // STX balance (in micro-STX)
          stxBalance = balances.stx?.balance || "0";

          // sBTC balance (in sats)
          const sbtcKey = Object.keys(balances.fungible_tokens || {}).find(
            (k) => k.includes("sbtc-token")
          );
          if (sbtcKey) {
            sbtcBalanceSats = parseInt(balances.fungible_tokens[sbtcKey].balance || "0");
          }

          // aeUSDC balance (6 decimals)
          const aeusdcKey = Object.keys(balances.fungible_tokens || {}).find(
            (k) => k.includes("token-aeusdc")
          );
          if (aeusdcKey) {
            aeusdcBalance = parseInt(balances.fungible_tokens[aeusdcKey].balance || "0");
          }
        } catch (err) {
          // Hiro API may be down or fail for fresh wallets
          const errMsg = err instanceof Error ? err.message : String(err);
          balanceApiError = `Hiro API unavailable: ${errMsg}`;
        }

        const stxMicro = BigInt(stxBalance);
        const stxFormatted = `${stxMicro / BigInt(1_000_000)}.${(stxMicro % BigInt(1_000_000)).toString().padStart(6, "0")} STX`;

        const walletBalances: Record<string, unknown> = {
          stx: stxFormatted,
          stxMicroStx: stxBalance,
          sbtcSats: sbtcBalanceSats,
          sbtcBtc: sbtcBalanceSats / 1e8,
          aeusdcRaw: aeusdcBalance,
          aeusdcFormatted: (aeusdcBalance / 1e6).toFixed(2),
          ...(balanceApiError ? { apiError: balanceApiError } : {}),
        };

        // Wallet is deployed — fetch Zest position
        let position: Record<string, unknown> | null = null;
        try {
          const unwindQuote = await api.get<{
            success: boolean;
            data: {
              collateralSats: number;
              collateralBtc: number;
              collateralUsd: number;
              borrowedAeUsdc: number;
              borrowedUsd: number;
              btcPrice: number;
              canUnwind: boolean;
            };
          }>("/api/pillar/unwind-quote", {
            walletAddress: session.smartWallet,
          });

          position = unwindQuote.data as Record<string, unknown>;
        } catch (error) {
          // 4xx = fresh wallet with no position. Infra failures must surface.
          if (!(error instanceof PillarApiError && error.status < 500)) {
            throw error;
          }
        }

        return createJsonResponse({
          success: true,
          walletAddress: session.smartWallet,
          status: walletStatus,
          balances: walletBalances,
          zestPosition: position || {
            collateralSats: 0,
            borrowedAeUsdc: 0,
            message: "No Zest position yet. Supply sBTC or boost to get started.",
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_withdraw_collateral ---
  server.registerTool(
    "pillar_direct_withdraw_collateral",
    {
      description:
        "Withdraw sBTC collateral from Zest on the Pillar smart wallet. " +
        "Agent-signed, no browser needed. Backend sponsors gas.",
      inputSchema: z.object({
        sbtcAmount: z
          .number()
          .positive()
          .describe("sBTC amount in sats to withdraw"),
      }),
    },
    async ({ sbtcAmount }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("pillar-withdraw-collateral"),
          "auth-id": uintCV(authId),
          "sbtc-amount": uintCV(sbtcAmount),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/withdraw-collateral", {
          walletAddress: session.smartWallet,
          sbtcAmount,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return createJsonResponse({
          success: true,
          operation: "pillar-withdraw-collateral",
          txId: result.data.txId,
          explorerUrl: explorerTxUrl(result.data.txId),
          walletAddress: session.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_add_admin (twin of pillar_add_admin) ---
  // ==========================================================================
  // Utility Tools
  // ==========================================================================

  // --- pillar_direct_quote ---
  // Utility tool — get a boost quote before executing
  server.registerTool(
    "pillar_direct_quote",
    {
      description:
        "Get a boost quote showing projected leverage, LTV, and swap details. " +
        "No signing needed. Use this to determine aeUsdcToBorrow and minSbtcFromSwap before calling pillar_direct_boost.",
      inputSchema: z.object({
        sbtcAmount: z
          .number()
          .positive()
          .describe("sBTC amount in sats to boost"),
      }),
    },
    async ({ sbtcAmount }) => {
      try {
        const api = getPillarApi();
        const result = await api.get<{
          success: boolean;
          data: {
            sbtcAmount: number;
            aeUsdcToBorrow: number;
            minSbtcFromSwap: number;
            totalCollateralSats: number;
            effectiveLtv: number;
            leverageMultiplier: number;
            btcPriceUsd: number;
          };
        }>("/api/pillar/quote", { sbtcAmount });

        return createJsonResponse({
          success: true,
          quote: result.data,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_resolve_recipient ---
  // Resolve a BNS name, Pillar wallet name, or address before sending
  server.registerTool(
    "pillar_direct_resolve_recipient",
    {
      description:
        "Resolve a recipient before sending. Resolves BNS names (.btc) via backend, " +
        "Pillar wallet names via backend, or validates a Stacks address. " +
        "Use this BEFORE pillar_direct_send to confirm the resolved address with the user.",
      inputSchema: z.object({
        to: z
          .string()
          .describe(
            "Recipient: BNS name (muneeb.btc), Pillar wallet name, or Stacks address (SP...)"
          ),
        recipientType: z
          .enum(["bns", "wallet", "address"])
          .default("bns")
          .describe("Type of recipient: 'bns' (default), 'wallet', or 'address'"),
      }),
    },
    async ({ to, recipientType }) => {
      try {
        const api = getPillarApi();

        if (recipientType === "address" || to.startsWith("SP") || to.startsWith("ST")) {
          return createJsonResponse({
            success: true,
            input: to,
            resolvedAddress: to,
            type: "address",
          });
        }

        if (recipientType === "wallet") {
          const walletLookup = await api.get<{
            success: boolean;
            data: { contractAddress: string; walletName: string } | null;
          }>(`/api/smart-wallet/${to}`);
          if (!walletLookup.data?.contractAddress) {
            return createJsonErrorResponse({
              success: false,
              input: to,
              error: `Pillar wallet "${to}" not found.`,
            });
          }
          return createJsonResponse({
            success: true,
            input: to,
            resolvedAddress: walletLookup.data.contractAddress,
            walletName: walletLookup.data.walletName,
            type: "wallet",
          });
        }

        // BNS
        const bnsName = to.endsWith(".btc") ? to : `${to}.btc`;
        const bnsLookup = await api.get<{
          success: boolean;
          data: { address: string; name: string } | null;
        }>("/api/bns/resolve", { name: bnsName });
        if (!bnsLookup.data?.address) {
          return createJsonErrorResponse({
            success: false,
            input: to,
            bnsName,
            error: `BNS name "${bnsName}" could not be resolved.`,
          });
        }
        return createJsonResponse({
          success: true,
          input: to,
          bnsName,
          resolvedAddress: bnsLookup.data.address,
          type: "bns",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

}
