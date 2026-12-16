/**
 * Relay Diagnostic Tools
 *
 * Tools for checking sponsor relay health and diagnosing nonce issues
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import { checkRelayHealth, formatRelayHealthStatus } from "../utils/relay-health.js";
import { NETWORK } from "../services/x402.service.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { forceResyncNonce } from "../transactions/builder.js";

export function registerRelayDiagnosticTools(server: McpServer): void {
  server.registerTool(
    "check_relay_health",
    {
      description: `Check the sponsor relay health and nonce status.

Use this tool for operator diagnostics around relay-owned sponsor state. It will:
- Check relay availability
- Inspect sponsor address nonce state
- Detect nonce gaps that block transactions
- Detect mempool desync (confirmed nonce far behind mempool nonce)
- List stuck transactions with txid, nonce, and how long they have been pending
- Report mempool congestion

This tool does not redefine caller-facing x402 payment states. Use paymentId
polling for payment lifecycle truth; use this output only as backup diagnostics.`,
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const status = await checkRelayHealth(NETWORK);

        return createJsonResponse({
          ...status,
          formatted: formatRelayHealthStatus(status),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "recover_sponsor_nonce",
    {
      description: `Force-reset the MCP server's in-memory nonce counter for the active wallet.

Use this when the local counter is out of sync with the chain (e.g. after a server
restart, a transaction sent outside the MCP server, or a confirmed-but-locally-stuck
counter). The counter is re-seeded from the chain on the next transaction. Requires
the wallet to be unlocked.

Stuck sponsored transactions are the relay's to recover: its nonce reset and gap-fill
endpoints are operator-only. Run check_relay_health for the txids and nonces to report.
To fill a gap in this wallet's own nonces, use nonce_fill_gap.`,
      inputSchema: z.object({
        action: z
          .enum(["resync-local-nonce"])
          .default("resync-local-nonce")
          .describe("The recovery operation (only resync-local-nonce)"),
      }),
    },
    async ({ action = "resync-local-nonce" }) => {
      try {
        const walletAccount = getWalletManager().getAccount();
        if (!walletAccount) {
          return createJsonErrorResponse({
            action,
            success: false,
            message: "Wallet must be unlocked to resync the local nonce counter. Use wallet_unlock first.",
          });
        }
        await forceResyncNonce(walletAccount.address);
        return createJsonResponse({
          action,
          success: true,
          address: walletAccount.address,
          message: `Local nonce counter cleared for ${walletAccount.address}. The next transaction will re-seed from the chain.`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
