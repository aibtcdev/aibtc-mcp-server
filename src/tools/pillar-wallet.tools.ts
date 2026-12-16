import { confirmedTxResponse } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getPillarApi } from "../services/pillar-api.service.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import {
  PILLAR_FRONTEND_URL,
  MCP_DEFAULT_REFERRAL,
  type PillarSession,
  loadSession,
  saveSession,
  clearSession,
  openBrowser,
  pollOperationStatus,
} from "./pillar-session.js";
import { PILLAR_NETWORK } from "../config/pillar.js";

export function registerPillarWalletTools(server: McpServer): void {
  // Tool 1: Connect to Pillar (handoff to frontend, returns wallet address)
  server.registerTool(
    "pillar_connect",
    {
      description:
        "Connect to your Pillar smart wallet. Opens the Pillar website - if you're logged in, " +
        "it will automatically connect and return your wallet address. Use this first before other Pillar actions.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const api = getPillarApi();

        // Step 1: Create connect operation
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "connect",
        });

        const { opId } = createResult;

        // Step 2: Open frontend with operation ID
        const url = `${PILLAR_FRONTEND_URL}/?op=${opId}`;
        await openBrowser(url);

        // Step 3: Poll for completion
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.walletAddress) {
          // Save session locally
          const session: PillarSession = {
            walletAddress: result.walletAddress,
            walletName: result.walletName,
            connectedAt: Date.now(),
          };
          await saveSession(session);

          return createJsonResponse({
            success: true,
            message: `Connected to Pillar!`,
            walletAddress: result.walletAddress,
            walletName: result.walletName,
          });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({
            success: false,
            message: result.error || "Failed to connect. Make sure you're logged into Pillar.",
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({
            success: false,
            message: "Connection cancelled.",
          });
        }

        // Timeout
        return createJsonErrorResponse({
          success: false,
          message: "Timed out waiting for connection. Please try again.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 2: Disconnect from Pillar
  server.registerTool(
    "pillar_disconnect",
    {
      description: "Disconnect from Pillar. Clears locally stored wallet address.",
      inputSchema: z.object({}),
    },
    async () => {
      const session = await loadSession();
      await clearSession();
      return createJsonResponse({
        success: true,
        message: session
          ? `Disconnected from ${session.walletName || session.walletAddress}`
          : "Not connected to Pillar.",
      });
    }
  );

  // Tool 3: Get Pillar connection status
  server.registerTool(
    "pillar_status",
    {
      description: "Check if you're connected to Pillar and get your wallet address.",
      inputSchema: z.object({}),
    },
    async () => {
      const session = await loadSession();
      if (session) {
        return createJsonResponse({
          connected: true,
          walletAddress: session.walletAddress,
          walletName: session.walletName,
          connectedAt: new Date(session.connectedAt).toISOString(),
        });
      }
      return createJsonResponse({
        connected: false,
        message: "Not connected to Pillar. Use pillar_connect to connect.",
      });
    }
  );

  // Tool 4: Send sBTC (full handoff + polling flow)
  server.registerTool(
    "pillar_send",
    {
      description:
        "Send sBTC from your Pillar smart wallet. Requires being connected first (use pillar_connect). " +
        "Opens the frontend for signing, then waits for confirmation. " +
        "Supports three recipient types: 'bns' for BNS names (muneeb.btc), 'wallet' for Pillar wallet names (iphone), 'address' for Stacks addresses (SP...).",
      inputSchema: z.object({
        to: z.string().describe("Recipient: BNS name (muneeb.btc), Pillar wallet name (iphone), or Stacks address (SP...)"),
        amount: z.number().positive().describe("Amount in satoshis"),
        recipientType: z.enum(["bns", "wallet", "address"]).optional().describe("Type of recipient: 'bns' (default), 'wallet' for Pillar smart wallets, or 'address' for raw Stacks addresses"),
      }),
    },
    async ({ to, amount, recipientType }) => {
      try {
        // Get wallet address from session
        const session = await loadSession();
        if (!session) {
          return createJsonErrorResponse({
            success: false,
            message: "Not connected to Pillar. Please use pillar_connect first.",
          });
        }

        const walletAddress = session.walletAddress;
        const api = getPillarApi();

        // Step 1: Create pending operation
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "send",
          walletAddress,
          params: {
            to,
            amount,
            recipientType: recipientType || "bns",
          },
        });

        const { opId } = createResult;

        // Step 2: Open frontend with operation ID
        const url = `${PILLAR_FRONTEND_URL}/?op=${opId}`;
        await openBrowser(url);

        // Step 3: Poll for completion
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          return await confirmedTxResponse(result.txId, {
            message: `Transaction submitted successfully!`,
            txId: result.txId,
          }, { network: PILLAR_NETWORK });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({
            success: false,
            message: "Transaction was cancelled by user.",
          });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({
            success: false,
            message: `Transaction failed: ${result.error || "Unknown error"}`,
          });
        }

        // Timeout
        return createJsonErrorResponse({
          success: false,
          message: "Timed out waiting for transaction. Check the frontend to see if it completed.",
          opId,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 5: Fund wallet (multiple methods)
  server.registerTool(
    "pillar_fund",
    {
      description:
        "Fund your Pillar smart wallet. Supports multiple methods:\n" +
        "- 'exchange': Deposit BTC from an exchange (Coinbase, Binance, etc.) - generates a deposit address\n" +
        "- 'btc': Deposit BTC from your Leather/Xverse wallet - auto-converts to sBTC\n" +
        "- 'sbtc': Deposit sBTC directly from your Leather/Xverse wallet\n" +
        "Opens the frontend with the appropriate deposit flow.",
      inputSchema: z.object({
        method: z.enum(["exchange", "btc", "sbtc"]).describe(
          "Funding method: 'exchange' (deposit from Coinbase/Binance), 'btc' (from Leather/Xverse BTC), 'sbtc' (from Leather/Xverse sBTC)"
        ),
        amount: z.number().positive().optional().describe("Amount in satoshis to deposit (optional, can be set in UI)"),
      }),
    },
    async ({ method, amount }) => {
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
          action: "fund",
          walletAddress: session.walletAddress,
          params: { method, amount },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          // Only an sBTC deposit is a Stacks transaction this server can confirm.
          // A BTC or exchange deposit's txId is not a Stacks txid, so it is
          // reported as Pillar gave it, without a confirmation claim.
          if (method !== "sbtc") {
            return createJsonResponse({
              confirmed: false,
              method,
              txId: result.txId,
              message:
                `Pillar reported the ${method === "btc" ? "BTC" : "exchange"} deposit as completed with txId ${result.txId}. ` +
                "This is not a Stacks transaction, so it is not confirmed here; check it in the Pillar app.",
            });
          }
          return await confirmedTxResponse(result.txId, {
            message: "sBTC deposit submitted.",
            txId: result.txId,
          }, { network: PILLAR_NETWORK });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Deposit cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Deposit failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for deposit.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 6: Add backup admin
  server.registerTool(
    "pillar_add_admin",
    {
      description:
        "Add a backup admin address to your Pillar smart wallet for recovery purposes. " +
        "The admin can help recover funds if you lose access to your passkey.",
      inputSchema: z.object({
        adminAddress: z.string().optional().describe("Stacks address (SP...) to add as backup admin (can be set in UI)"),
      }),
    },
    async ({ adminAddress }) => {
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
          action: "add-admin",
          walletAddress: session.walletAddress,
          params: { adminAddress },
        });

        const { opId } = createResult;
        await openBrowser(`${PILLAR_FRONTEND_URL}/?op=${opId}`);
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.txId) {
          return await confirmedTxResponse(result.txId, {
            message: "Backup admin added successfully!",
            txId: result.txId,
          }, { network: PILLAR_NETWORK });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Add admin cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Add admin failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for add admin.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 7: Supply/Earn — supply sBTC to Zest for yield (Earn tab)
  server.registerTool(
    "pillar_create_wallet",
    {
      description:
        "Create a new Pillar smart wallet. Opens the Pillar website to complete registration. " +
        "You'll need to enter your email to receive updates. " +
        "If the user doesn't have a referral link, tell them they can DM @pillar_btc on X (https://x.com/pillar_btc) to request one before signing up.",
      inputSchema: z.object({
        referral: z.string().optional().describe("Referral wallet address (optional, defaults to MCP referral)"),
      }),
    },
    async ({ referral }) => {
      try {
        // Check if already connected
        const existingSession = await loadSession();
        if (existingSession) {
          return createJsonErrorResponse({
            success: false,
            message: `Already connected to wallet ${existingSession.walletName || existingSession.walletAddress}. Use pillar_disconnect first if you want to create a new wallet.`,
          });
        }

        const api = getPillarApi();

        // Create operation
        const createResult = await api.post<{ opId: string }>("/api/mcp/create-op", {
          action: "create-wallet",
          params: { referral: referral || MCP_DEFAULT_REFERRAL },
        });

        const { opId } = createResult;

        // Open frontend with referral
        const ref = referral || MCP_DEFAULT_REFERRAL;
        const url = `${PILLAR_FRONTEND_URL}/?op=${opId}&ref=${ref}`;
        await openBrowser(url);

        // Poll for completion
        const result = await pollOperationStatus(opId);

        if (result.status === "completed" && result.walletAddress) {
          // Save session
          const session: PillarSession = {
            walletAddress: result.walletAddress,
            walletName: result.walletName,
            connectedAt: Date.now(),
          };
          await saveSession(session);

          return createJsonResponse({
            success: true,
            message: "Wallet created successfully!",
            walletAddress: result.walletAddress,
            walletName: result.walletName,
          });
        }

        if (result.status === "cancelled") {
          return createJsonErrorResponse({ success: false, message: "Wallet creation cancelled." });
        }

        if (result.status === "failed") {
          return createJsonErrorResponse({ success: false, message: `Wallet creation failed: ${result.error || "Unknown error"}` });
        }

        return createJsonErrorResponse({ success: false, message: "Timed out waiting for wallet creation.", opId });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 13: Get referral/invite link
  server.registerTool(
    "pillar_invite",
    {
      description:
        "Get your Pillar referral link to invite friends. Share this link and earn rewards when friends sign up.",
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

        const referralLink = `${PILLAR_FRONTEND_URL}/?ref=${session.walletAddress}`;

        return createJsonResponse({
          success: true,
          referralLink,
          walletAddress: session.walletAddress,
          message: `Share this link to invite friends: ${referralLink}`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Tool 14: Invite a DCA partner (direct API, no handoff)
}
