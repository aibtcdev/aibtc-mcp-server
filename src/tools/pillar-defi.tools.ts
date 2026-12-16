import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getPillarApi } from "../services/pillar-api.service.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import { NETWORK, getExplorerTxUrl } from "../config/networks.js";
import { getHiroApi } from "../services/hiro-api.js";
import { MAINNET_CONTRACTS } from "../config/contracts.js";
import {
  PILLAR_FRONTEND_URL,
  loadSession,
  openBrowser,
  pollOperationStatus,
} from "./pillar-session.js";

export function registerPillarDefiTools(server: McpServer): void {
  server.registerTool(
    "pillar_supply",
    {
      description:
        "Earn yield on your Bitcoin. Supply sBTC from your Pillar smart wallet to Zest Protocol. " +
        "Your sBTC earns interest with no leverage and no liquidation risk. " +
        "This is the simplest way to earn on Pillar (Earn tab). For leveraged exposure, use pillar_boost instead.",
      inputSchema: z.object({
        amount: z.number().positive().optional().describe("Amount in satoshis to supply (optional, can be set in UI)"),
      }),
    },
    async ({ amount }) => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "supply",
          walletAddress: session.walletAddress,
          params: { amount },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          return createJsonResponse({
            success: true,
            message: "Supply to Zest submitted successfully!",
            txId: result.txId,
            explorerUrl: getExplorerTxUrl(result.txId, NETWORK),
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Supply cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Supply failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for supply.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 8: Auto-compound settings
  server.registerTool(
    "pillar_auto_compound",
    {
      description:
        "Configure auto-compound for your Pillar wallet. " +
        "When enabled, a keeper will automatically boost your position when sBTC accumulates in your wallet.",
      inputSchema: z.object({
        minSbtc: z.number().nonnegative().optional().describe("Minimum sBTC to keep in wallet (in sats)"),
        trigger: z.number().positive().optional().describe("Amount above minimum that triggers auto-compound (in sats)"),
      }),
    },
    async ({ minSbtc, trigger }) => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "auto-compound",
          walletAddress: session.walletAddress,
          params: { minSbtc, trigger },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed") {
          return createJsonResponse({
            success: true,
            message: "Auto-compound settings saved!",
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Auto-compound setup cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Auto-compound setup failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for auto-compound setup.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 9: Unwind (close/reduce leveraged position)
  server.registerTool(
    "pillar_unwind",
    {
      description:
        "Close or reduce your leveraged sBTC position. " +
        "Opens a modal to repay borrowed sBTC and withdraw collateral back to your wallet.",
      inputSchema: z.object({
        percentage: z.number().min(1).max(100).optional().describe("Percentage of position to unwind (1-100, optional, can be set in UI)"),
      }),
    },
    async ({ percentage }) => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "unwind",
          walletAddress: session.walletAddress,
          params: { percentage },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          return createJsonResponse({
            success: true,
            message: "Unwind position submitted successfully!",
            txId: result.txId,
            explorerUrl: getExplorerTxUrl(result.txId, NETWORK),
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Unwind cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Unwind failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for unwind.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 10: Boost (create/increase leveraged position — 3rd tab)
  server.registerTool(
    "pillar_boost",
    {
      description:
        "Create or increase a leveraged sBTC position (up to 1.5x) on your Pillar smart wallet. " +
        "Opens the Pillar website Boost tab where you can set the amount and confirm. " +
        "Your sBTC is supplied to Zest, borrowed against, and re-supplied for amplified Bitcoin exposure. " +
        "For simple yield without leverage, use pillar_supply (Earn) instead. " +
        "Amounts over 100,000 sats automatically enter DCA mode -- split into daily 100k-sat chunks " +
        "(max 700k sats per schedule). The first chunk executes immediately, the rest follow daily.",
      inputSchema: z.object({
        amount: z.number().positive().optional().describe("Amount in satoshis to boost (optional, shown as suggestion)"),
      }),
    },
    async ({ amount }) => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "boost",
          walletAddress: session.walletAddress,
          params: { amount },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          return createJsonResponse({
            success: true,
            message: "Boost position submitted successfully!",
            txId: result.txId,
            explorerUrl: getExplorerTxUrl(result.txId, NETWORK),
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Boost cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Boost failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for boost.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 11: Get position and balance (opens /position page + returns data)
  server.registerTool(
    "pillar_position",
    {
      description:
        "View your Pillar wallet balance and Zest position. " +
        "Opens the Position page in the browser AND returns the data (sBTC balance, collateral, borrowed, LTV, liquidation price).",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const walletAddress = session.walletAddress;

        // Read balances through the Hiro client (v3 principals endpoints). A
        // failed read throws: reporting 0 sBTC would misstate the position.
        const holdings = await getHiroApi("mainnet").getFungibleTokenBalances(walletAddress);
        const balanceOf = (match: (assetId: string) => boolean): number => {
          const holding = holdings.find((h) => match(h.asset_identifier));
          return holding ? parseInt(holding.balance, 10) || 0 : 0;
        };
        // sBTC balance (wallet balance): the sBTC token exactly, so zsBTC never matches.
        const sbtcBalance = balanceOf((id) => id.startsWith(`${MAINNET_CONTRACTS.SBTC_TOKEN}::`));
        // zsBTC balance (collateral in Zest)
        const zsbtcBalance = balanceOf((id) => id.includes("zsbtc"));

        // Fetch BTC price for USD values
        let btcPrice = 0;
        try {
          const priceRes = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");
          if (priceRes.ok) {
            const priceData = await priceRes.json();
            btcPrice = priceData.bitcoin?.usd || 0;
          }
        } catch {
          // Price fetch failed, continue without USD values
        }

        // Calculate display values
        const formatBtc = (sats: number) => (sats / 1e8).toFixed(8).replace(/\.?0+$/, "");
        const formatUsd = (usd: number) => `$${usd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

        const sbtcUsd = (sbtcBalance / 1e8) * btcPrice;
        const collateralUsd = (zsbtcBalance / 1e8) * btcPrice;
        const hasPosition = zsbtcBalance > 0;

        // Open the Position page directly (no MCP operation needed)
        await openBrowser(`${PILLAR_FRONTEND_URL}/position`);

        // Return only accurate data - full details are shown on the position page
        return createJsonResponse({
          success: true,
          walletAddress,
          walletName: session.walletName,
          walletBalance: {
            sbtc: sbtcBalance,
            sbtcFormatted: `${formatBtc(sbtcBalance)} sBTC`,
            sbtcUsd: btcPrice > 0 ? formatUsd(sbtcUsd) : null,
          },
          position: hasPosition ? {
            collateral: zsbtcBalance,
            collateralFormatted: `${formatBtc(zsbtcBalance)} BTC (zsBTC in Zest)`,
            collateralUsd: btcPrice > 0 ? formatUsd(collateralUsd) : null,
          } : null,
          message: hasPosition
            ? `Wallet: ${formatBtc(sbtcBalance)} sBTC | Collateral: ${formatBtc(zsbtcBalance)} BTC. See position page for borrowed, LTV, and liquidation price.`
            : `Wallet: ${formatBtc(sbtcBalance)} sBTC | No active position`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 12: Create a new Pillar wallet
  server.registerTool(
    "pillar_dca_invite",
    {
      description:
        "Invite a DCA partner by email or wallet address. " +
        "DCA partners hold each other accountable — both must boost each week to keep the streak alive.",
      inputSchema: z.object({
        partner: z.string().describe("Partner's email address or Stacks wallet address (SP...)"),
      }),
    },
    async ({ partner }) => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const isEmail = partner.includes("@");
        const api = getPillarApi();
        const result = await api.post<{
          partnershipId: string;
          status: string;
          inviteLink?: string;
        }>("/api/dca-partner/invite", {
          walletAddress: session.walletAddress,
          ...(isEmail ? { partnerEmail: partner } : { partnerWalletAddress: partner }),
        });

        return createJsonResponse({
          success: true,
          partnershipId: result.partnershipId,
          status: result.status,
          message: isEmail
            ? `Invite sent to ${partner}. They'll receive an email with a link to accept.`
            : `Partnership invite sent to ${partner}.`,
          ...(result.inviteLink ? { inviteLink: result.inviteLink } : {}),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 15: View DCA partners and weekly status (direct API)
  server.registerTool(
    "pillar_dca_partners",
    {
      description:
        "View your DCA partners and weekly status. " +
        "Shows active partnerships with streak, PnL, and weekly status badges, plus any pending invites.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const result = await api.get<{
          partnerships: Array<{
            partnershipId: string;
            partnerName?: string;
            partnerAddress: string;
            streak: number;
            pnl?: number;
            myStatus: string;
            partnerStatus: string;
            status: string;
          }>;
          pendingInvites: Array<{
            partnershipId: string;
            partnerEmail?: string;
            partnerAddress?: string;
            direction: string;
          }>;
        }>("/api/dca-partner/my-partners", { walletAddress: session.walletAddress });

        const active = result.partnerships.filter(p => p.status === "active");
        const pending = result.pendingInvites || [];

        return createJsonResponse({
          success: true,
          activePartnerships: active.map(p => ({
            partnershipId: p.partnershipId,
            partner: p.partnerName || p.partnerAddress,
            streak: p.streak,
            pnl: p.pnl,
            myStatus: p.myStatus,
            partnerStatus: p.partnerStatus,
          })),
          pendingInvites: pending.length,
          pendingDetails: pending.map(p => ({
            partnershipId: p.partnershipId,
            partner: p.partnerEmail || p.partnerAddress,
            direction: p.direction,
          })),
          message: active.length > 0
            ? `${active.length} active partnership${active.length > 1 ? "s" : ""}, ${pending.length} pending invite${pending.length !== 1 ? "s" : ""}`
            : `No active partnerships. ${pending.length} pending invite${pending.length !== 1 ? "s" : ""}. Use pillar_dca_invite to invite a partner.`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 16: DCA streak leaderboard (direct API)
  server.registerTool(
    "pillar_dca_leaderboard",
    {
      description:
        "View the DCA streak leaderboard. Shows top partnerships by streak length, and highlights your entry if you have one.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();
        const result = await api.get<{
          leaderboard: Array<{
            rank: number;
            partnerNames: string[];
            streak: number;
            pnl?: number;
            isUser?: boolean;
          }>;
          userEntry?: {
            rank: number;
            partnerName: string;
            streak: number;
            pnl?: number;
          };
        }>("/api/dca-partner/leaderboard", { walletAddress: session.walletAddress });

        return createJsonResponse({
          success: true,
          leaderboard: result.leaderboard.map(entry => ({
            rank: entry.rank,
            partners: entry.partnerNames.join(" & "),
            streak: entry.streak,
            pnl: entry.pnl,
            isYou: entry.isUser || false,
          })),
          yourRank: result.userEntry ? {
            rank: result.userEntry.rank,
            partner: result.userEntry.partnerName,
            streak: result.userEntry.streak,
            pnl: result.userEntry.pnl,
          } : null,
          message: result.userEntry
            ? `You're ranked #${result.userEntry.rank} with a ${result.userEntry.streak}-week streak with ${result.userEntry.partnerName}.`
            : "You don't have an active partnership on the leaderboard yet. Use pillar_dca_invite to get started.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 17: Check DCA schedule status (direct API)
  server.registerTool(
    "pillar_dca_status",
    {
      description:
        "Check your DCA schedule status. Shows all active DCA schedules (up to 10) with chunk progress " +
        "(completed, pending, failed) and next execution time.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const api = getPillarApi();

        interface DcaScheduleInfo {
          id: string;
          totalSbtcAmount: number;
          chunkSizeSats: number;
          totalChunks: number;
          completedChunks: number;
          failedChunks: number;
          status: string;
          btcPriceAtCreation: number | null;
          createdAt: number;
          completedAt: number | null;
        }

        interface DcaChunkInfo {
          id: string;
          chunkIndex: number;
          sbtcAmount: number;
          status: string;
          scheduledAt: number;
          executedAt: number | null;
          txId: string | null;
          retryCount: number;
          errorMessage: string | null;
        }

        interface DcaStatusResult {
          schedule: DcaScheduleInfo;
          chunks: DcaChunkInfo[];
          allSchedules?: { schedule: DcaScheduleInfo; chunks: DcaChunkInfo[] }[];
          activeCount?: number;
          maxSchedules?: number;
        }

        const raw = await api.get<{ success: boolean; data: DcaStatusResult | null }>(
          "/api/pillar/dca-status",
          { walletAddress: session.walletAddress }
        );

        const result = raw.data;

        if (!result) {
          return createJsonResponse({
            success: true,
            hasSchedule: false,
            activeCount: 0,
            maxSchedules: 10,
            message: "No active DCA schedule. Use pillar_boost with an amount over 100,000 sats to start one.",
          });
        }

        const allSchedules = result.allSchedules || [{ schedule: result.schedule, chunks: result.chunks }];
        const activeCount = result.activeCount ?? (result.schedule.status === "active" ? 1 : 0);
        const maxSchedules = result.maxSchedules ?? 10;

        const formatSchedule = (s: DcaScheduleInfo, chunks: DcaChunkInfo[]) => {
          const pendingChunks = chunks.filter((c) => c.status === "pending" || c.status === "executing").length;
          const nextPending = chunks
            .filter((c) => c.status === "pending")
            .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];
          const nextExecution = nextPending
            ? new Date(nextPending.scheduledAt).toISOString()
            : null;

          return {
            id: s.id,
            status: s.status,
            totalSbtcAmount: s.totalSbtcAmount,
            chunkSizeSats: s.chunkSizeSats,
            progress: `${s.completedChunks}/${s.totalChunks} chunks completed`,
            completedChunks: s.completedChunks,
            pendingChunks,
            failedChunks: s.failedChunks,
            nextExecution,
            createdAt: new Date(s.createdAt).toISOString(),
          };
        };

        const schedules = allSchedules.map((entry) =>
          formatSchedule(entry.schedule, entry.chunks)
        );

        const activeSchedules = schedules.filter((s) => s.status === "active");

        if (activeSchedules.length === 0) {
          // No active, show most recent
          const latest = schedules[0];
          return createJsonResponse({
            success: true,
            hasSchedule: true,
            activeCount: 0,
            maxSchedules,
            schedule: latest,
            message: `DCA ${latest.status}: ${latest.progress}.`,
          });
        }

        if (activeSchedules.length === 1) {
          const s = activeSchedules[0];
          return createJsonResponse({
            success: true,
            hasSchedule: true,
            activeCount,
            maxSchedules,
            schedule: s,
            message: `DCA active: ${s.progress} (${s.chunkSizeSats} sats/chunk). Next: ${s.nextExecution || "pending"}.`,
          });
        }

        // Multiple active schedules
        const summaries = activeSchedules.map(
          (s) => `Schedule ${s.id.slice(0, 8)}: ${s.progress}, next: ${s.nextExecution || "pending"}`
        );
        return createJsonResponse({
          success: true,
          hasSchedule: true,
          activeCount,
          maxSchedules,
          schedules: activeSchedules,
          message: `${activeCount} active DCA schedules (max ${maxSchedules}):\n${summaries.join("\n")}`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
