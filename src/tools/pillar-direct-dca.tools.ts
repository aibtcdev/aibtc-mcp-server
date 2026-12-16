import { confirmedTxResponse } from "../services/tx-outcome.js";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  tupleCV,
  stringAsciiCV,
  uintCV,
} from "@stacks/transactions";
import {
  generateAuthId,
} from "../services/signing-key.service.js";
import { getPillarApi, PillarApiError } from "../services/pillar-api.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import {
  requireActiveKey,
  formatSigAuthForApi,
  assertFastPoolPoxActive,
} from "./pillar-direct-helpers.js";
import { PILLAR_NETWORK } from "../config/pillar.js";

export function registerPillarDirectDcaTools(server: McpServer): void {
  // ==========================================================================
  // DCA Tools — twins of handoff DCA tools
  //
  // These are read-only API calls (no signing), but need the wallet address
  // from the signing key session rather than the handoff session.
  // ==========================================================================

  // --- pillar_direct_dca_invite (twin of pillar_dca_invite) ---
  server.registerTool(
    "pillar_direct_dca_invite",
    {
      description:
        "Invite a DCA partner by email or wallet address. " +
        "DCA partners hold each other accountable — both must boost each week to keep the streak alive.",
      inputSchema: z.object({
        partner: z
          .string()
          .describe("Partner's email address or Stacks wallet address (SP...)"),
      }),
    },
    async ({ partner }) => {
      try {
        const { session } = await requireActiveKey();
        const isEmail = partner.includes("@");

        const api = getPillarApi();
        const result = await api.post<{
          partnershipId: string;
          status: string;
          inviteLink?: string;
        }>("/api/dca-partner/invite", {
          walletAddress: session.smartWallet,
          ...(isEmail
            ? { partnerEmail: partner }
            : { partnerWalletAddress: partner }),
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

  // --- pillar_direct_dca_partners (twin of pillar_dca_partners) ---
  server.registerTool(
    "pillar_direct_dca_partners",
    {
      description:
        "View your DCA partners and weekly status. " +
        "Shows active partnerships with streak, PnL, and weekly status badges, plus any pending invites.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { session } = await requireActiveKey();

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
        }>("/api/dca-partner/my-partners", {
          walletAddress: session.smartWallet,
        });

        const active = result.partnerships.filter(
          (p) => p.status === "active"
        );
        const pending = result.pendingInvites || [];

        return createJsonResponse({
          success: true,
          activePartnerships: active.map((p) => ({
            partnershipId: p.partnershipId,
            partner: p.partnerName || p.partnerAddress,
            streak: p.streak,
            pnl: p.pnl,
            myStatus: p.myStatus,
            partnerStatus: p.partnerStatus,
          })),
          pendingInvites: pending.length,
          pendingDetails: pending.map((p) => ({
            partnershipId: p.partnershipId,
            partner: p.partnerEmail || p.partnerAddress,
            direction: p.direction,
          })),
          message:
            active.length > 0
              ? `${active.length} active partnership${active.length > 1 ? "s" : ""}, ${pending.length} pending invite${pending.length !== 1 ? "s" : ""}`
              : `No active partnerships. ${pending.length} pending invite${pending.length !== 1 ? "s" : ""}. Use pillar_direct_dca_invite to invite a partner.`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_dca_leaderboard (twin of pillar_dca_leaderboard) ---
  server.registerTool(
    "pillar_direct_dca_leaderboard",
    {
      description:
        "View the DCA streak leaderboard. Shows top partnerships by streak length, and highlights your entry if you have one.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { session } = await requireActiveKey();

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
        }>("/api/dca-partner/leaderboard", {
          walletAddress: session.smartWallet,
        });

        return createJsonResponse({
          success: true,
          leaderboard: result.leaderboard.map((entry) => ({
            rank: entry.rank,
            partners: entry.partnerNames.join(" & "),
            streak: entry.streak,
            pnl: entry.pnl,
            isYou: entry.isUser || false,
          })),
          yourRank: result.userEntry
            ? {
                rank: result.userEntry.rank,
                partner: result.userEntry.partnerName,
                streak: result.userEntry.streak,
                pnl: result.userEntry.pnl,
              }
            : null,
          message: result.userEntry
            ? `You're ranked #${result.userEntry.rank} with a ${result.userEntry.streak}-week streak with ${result.userEntry.partnerName}.`
            : "You don't have an active partnership on the leaderboard yet. Use pillar_direct_dca_invite to get started.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_dca_status (twin of pillar_dca_status) ---
  server.registerTool(
    "pillar_direct_dca_status",
    {
      description:
        "Check your DCA schedule status. Shows all active DCA schedules (up to 10) with chunk progress " +
        "(completed, pending, failed) and next execution time.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { session } = await requireActiveKey();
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
          allSchedules?: {
            schedule: DcaScheduleInfo;
            chunks: DcaChunkInfo[];
          }[];
          activeCount?: number;
          maxSchedules?: number;
        }

        const raw = await api.get<{
          success: boolean;
          data: DcaStatusResult | null;
        }>("/api/pillar/dca-status", {
          walletAddress: session.smartWallet,
        });

        const result = raw.data;

        if (!result) {
          return createJsonResponse({
            success: true,
            hasSchedule: false,
            activeCount: 0,
            maxSchedules: 10,
            message:
              "No active DCA schedule. Use pillar_direct_boost with an amount over 100,000 sats to start one.",
          });
        }

        const allSchedules = result.allSchedules || [
          { schedule: result.schedule, chunks: result.chunks },
        ];
        const activeCount =
          result.activeCount ??
          (result.schedule.status === "active" ? 1 : 0);
        const maxSchedules = result.maxSchedules ?? 10;

        const formatSchedule = (
          s: DcaScheduleInfo,
          chunks: DcaChunkInfo[]
        ) => {
          const pendingChunks = chunks.filter(
            (c) => c.status === "pending" || c.status === "executing"
          ).length;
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

        const activeSchedules = schedules.filter(
          (s) => s.status === "active"
        );

        if (activeSchedules.length === 0) {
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

        const summaries = activeSchedules.map(
          (s) =>
            `Schedule ${s.id.slice(0, 8)}: ${s.progress}, next: ${s.nextExecution || "pending"}`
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

  // ==========================================================================
  // Stacking Tools
  //
  // Stack STX via Fast Pool or Stacking DAO through the smart wallet.
  // Backend: POST /api/pillar/stack-stx
  // Contract: stack-stx-fast-pool / stake-stx-stacking-dao
  // ==========================================================================

  // --- pillar_direct_stack_stx ---
  server.registerTool(
    "pillar_direct_stack_stx",
    {
      description:
        "Stack STX from your Pillar smart wallet via Fast Pool or Stacking DAO. " +
        "Agent-signed, no browser needed. Backend sponsors gas. " +
        "Fast Pool delegates STX to the pox4-fast-pool-v3 contract through pox-4, and is refused while " +
        "pox-4 is not the active PoX contract (PoX-5 is live; use stack_stx for PoX-5 staking). " +
        "Stacking DAO deposits STX into Stacking DAO core for stSTX yield. " +
        "Your wallet must be enrolled in dual stacking first (automatic for v2 wallets with sBTC).",
      inputSchema: z.object({
        stxAmount: z
          .number()
          .positive()
          .describe("Amount of STX to stack in micro-STX (1 STX = 1,000,000 micro-STX)"),
        pool: z
          .enum(["fast-pool", "stacking-dao"])
          .describe(
            "Stacking pool to use: 'fast-pool' (delegates to pox4-fast-pool-v3) " +
            "or 'stacking-dao' (deposits into Stacking DAO for stSTX)"
          ),
      }),
    },
    async ({ stxAmount, pool }) => {
      try {
        if (pool === "fast-pool") {
          await assertFastPoolPoxActive("Fast Pool stacking");
        }
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        // Build SIP-018 structured data matching the contract's hash builder.
        // Fast Pool uses topic "stack-stx-fast-pool" with {auth-id, amount-ustx}
        // Stacking DAO uses topic "stake-stx-stacking-dao" with {auth-id, stx-amount}
        const structuredData =
          pool === "fast-pool"
            ? tupleCV({
                topic: stringAsciiCV("stack-stx-fast-pool"),
                "auth-id": uintCV(authId),
                "amount-ustx": uintCV(stxAmount),
              })
            : tupleCV({
                topic: stringAsciiCV("stake-stx-stacking-dao"),
                "auth-id": uintCV(authId),
                "stx-amount": uintCV(stxAmount),
              });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string; walletAddress: string; stxAmount: number; pool: string };
        }>("/api/pillar/stack-stx", {
          walletAddress: session.smartWallet,
          stxAmount,
          pool,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        const stxFormatted = (stxAmount / 1_000_000).toFixed(6);
        const poolLabel = pool === "fast-pool" ? "Fast Pool" : "Stacking DAO";

        return await confirmedTxResponse(result.data.txId, {
          operation: pool === "fast-pool" ? "stack-stx-fast-pool" : "stake-stx-stacking-dao",
          txId: result.data.txId,
          walletAddress: session.smartWallet,
          stxAmount,
          stxFormatted: `${stxFormatted} STX`,
          pool: poolLabel,
        }, { network: PILLAR_NETWORK });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_revoke_fast_pool ---
  server.registerTool(
    "pillar_direct_revoke_fast_pool",
    {
      description:
        "Revoke Fast Pool STX delegation from your Pillar smart wallet (pox-4 revoke-delegate-stx; " +
        "refused while pox-4 is not the active PoX contract). " +
        "Agent-signed, no browser needed. Backend sponsors gas. " +
        "After revoking, STX stays locked until the current PoX cycle ends, then returns to liquid.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        await assertFastPoolPoxActive("Revoking Fast Pool");
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("revoke-fast-pool"),
          "auth-id": uintCV(authId),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/pillar/revoke-fast-pool", {
          walletAddress: session.smartWallet,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return await confirmedTxResponse(result.data.txId, {
          operation: "revoke-fast-pool",
          txId: result.data.txId,
          walletAddress: session.smartWallet,
          note: "Delegation revoked. STX will unlock after the current PoX cycle ends.",
        }, { network: PILLAR_NETWORK });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_stacking_status ---
  // Read-only — fetches STX balance (locked vs liquid), PoX cycle info,
  // and enrollment status from on-chain data.
  server.registerTool(
    "pillar_direct_stacking_status",
    {
      description:
        "Check stacking status for your Pillar smart wallet. " +
        "No signing needed — reads on-chain data. " +
        "Shows STX balance (locked vs liquid), current PoX cycle info, " +
        "and dual stacking enrollment status.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const { session } = await requireActiveKey();
        const hiro = getHiroApi(PILLAR_NETWORK);

        // Fetch STX balance (includes locked amount from stacking)
        const stxBalance = await hiro.getStxBalance(session.smartWallet);

        const balanceMicro = BigInt(stxBalance.balance || "0");
        const lockedMicro = BigInt(stxBalance.locked || "0");
        const liquidMicro = balanceMicro - lockedMicro;

        const formatStx = (micro: bigint) => {
          const whole = micro / BigInt(1_000_000);
          const frac = (micro % BigInt(1_000_000)).toString().padStart(6, "0");
          return `${whole}.${frac} STX`;
        };

        // Fetch PoX cycle info — a global endpoint with no "not found" case,
        // so any failure is infrastructure and should surface.
        const pox = await hiro.getPoxInfo();
        const poxInfo = {
          currentCycleId: pox.current_cycle.id,
          nextCycleId: pox.next_cycle.id,
          blocksUntilNextCycle: pox.next_cycle.blocks_until_reward_phase,
          minAmountUstx: pox.min_amount_ustx,
          isPoxActive: pox.current_cycle.is_pox_active,
        };

        // Check enrollment status via backend
        const api = getPillarApi();
        const contractParts = session.smartWallet.split(".");
        const walletName = contractParts[1] || session.smartWallet;

        let enrollmentStatus: {
          enrolled: boolean;
          dualStackingTxId: string | null;
        } = { enrolled: false, dualStackingTxId: null };

        try {
          const walletInfo = await api.get<{
            success: boolean;
            data: {
              status: string;
              dualStackingTxId?: string | null;
            } | null;
          }>(`/api/smart-wallet/${walletName}`);

          if (walletInfo.data) {
            enrollmentStatus = {
              enrolled: !!walletInfo.data.dualStackingTxId,
              dualStackingTxId: walletInfo.data.dualStackingTxId || null,
            };
          }
        } catch (error) {
          // 404 = wallet not registered, so not enrolled. Other failures
          // must surface — defaulting to enrolled:false on a backend outage
          // misreports an enrolled wallet and could prompt re-enrollment.
          if (!(error instanceof PillarApiError && error.status === 404)) {
            throw error;
          }
        }

        const isStacking = lockedMicro > BigInt(0);

        return createJsonResponse({
          success: true,
          walletAddress: session.smartWallet,
          stxBalance: {
            total: formatStx(balanceMicro),
            totalMicroStx: stxBalance.balance,
            locked: formatStx(lockedMicro),
            lockedMicroStx: stxBalance.locked,
            liquid: formatStx(liquidMicro),
            lockHeight: stxBalance.lock_height || 0,
            burnchainUnlockHeight: stxBalance.burnchain_unlock_height || 0,
          },
          isStacking,
          enrollment: enrollmentStatus,
          poxCycle: poxInfo,
          message: isStacking
            ? `Stacking ${formatStx(lockedMicro)} (${formatStx(liquidMicro)} liquid). ` +
              `${enrollmentStatus.enrolled ? "Dual stacking enrolled." : "Not enrolled in dual stacking."}`
            : `Not currently stacking. ${formatStx(balanceMicro)} STX available. ` +
              `${enrollmentStatus.enrolled ? "Dual stacking enrolled." : "Not enrolled in dual stacking."}`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
