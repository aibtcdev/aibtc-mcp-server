import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getWalletAddress, NETWORK, API_URL } from "../services/x402.service.js";
import { getStxBalance } from "../services/hiro-api.js";
import { createJsonResponse, createErrorResponse, formatStx } from "../utils/index.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { walletUnlockHint } from "../utils/wallet-password.js";
import { stacksAddressSchema } from "../utils/stacks-address.js";

export function registerWalletTools(server: McpServer): void {
  // Wallet addresses and state (ready, locked, or none)
  server.registerTool(
    "get_wallet_info",
    {
      description:
        "Get the agent's wallet: whether it has one, whether it is unlocked and ready to sign, " +
        "its Bitcoin (SegWit, Taproot) and Stacks addresses, and when the unlocked session expires. " +
        "If there is no wallet or it is locked, says what to do next.",
    },
    async () => {
      try {
        const walletManager = getWalletManager();
        const session = walletManager.getSessionInfo();
        const activeWalletId = await walletManager.getActiveWalletId();

        if (session) {
          return createJsonResponse({
            status: "ready",
            readyForTransactions: true,
            isUnlocked: true,
            message: session.btcAddress
              ? "Wallet ready. Bitcoin L1 (SegWit + Taproot) and Stacks L2 transactions enabled."
              : "Wallet ready. Stacks L2 transactions enabled.",
            network: NETWORK,
            apiUrl: API_URL,
            walletId: session.walletId,
            sessionExpiresAt: session.expiresAt?.toISOString() ?? "never",
            ...(session.btcAddress && session.taprootAddress
              ? {
                  "Bitcoin (L1)": {
                    "Native SegWit": `${session.btcAddress} (send/receive BTC)`,
                    "Taproot": `${session.taprootAddress} (receive inscriptions)`,
                  },
                }
              : {}),
            "Stacks (L2)": {
              "Address": session.address,
              "Tip": "Register a BNS name for on-chain identity",
            },
          });
        }

        if (process.env.CLIENT_MNEMONIC) {
          return createJsonResponse({
            status: "ready",
            readyForTransactions: true,
            isUnlocked: false,
            source: "CLIENT_MNEMONIC",
            message: "Wallet from CLIENT_MNEMONIC. Stacks L2 transactions enabled.",
            network: NETWORK,
            apiUrl: API_URL,
            "Stacks (L2)": { "Address": await getWalletAddress() },
          });
        }

        if (await walletManager.hasWallets()) {
          const wallets = await walletManager.listWallets();
          return createJsonResponse({
            status: "locked",
            readyForTransactions: false,
            isUnlocked: false,
            message:
              "I have a wallet but it's locked. Please unlock it so I can perform transactions.",
            activeWalletId,
            wallets: wallets.map((w) => ({
              id: w.id,
              name: w.name,
              "Bitcoin (L1)": {
                "Native SegWit": w.btcAddress,
                "Taproot": w.taprootAddress,
              },
              "Stacks (L2)": w.address,
              network: w.network,
            })),
            network: NETWORK,
            hint: walletUnlockHint(activeWalletId),
          });
        }

        return createJsonResponse({
          status: "no_wallet",
          readyForTransactions: false,
          isUnlocked: false,
          message:
            "I don't have a wallet yet. Would you like to assign me one? " +
            "You can create a fresh wallet for me or import an existing one.",
          network: NETWORK,
          options: [
            {
              action: "wallet_create",
              description: "Create a new wallet for the agent (generates a secure 24-word mnemonic)",
            },
            {
              action: "wallet_import",
              description: "Import an existing wallet for the agent to use",
            },
          ],
          hint: "Use wallet_create with a name and password to give me a wallet.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get STX balance
  server.registerTool(
    "get_stx_balance",
    {
      description: "Get the STX balance for a wallet address.",
      inputSchema: z.object({
        address: stacksAddressSchema
          .optional()
          .describe("Wallet address to check. Uses configured wallet if not provided."),
      }),
    },
    async ({ address }) => {
      try {
        const walletAddress = address || (await getWalletAddress());
        const balance = await getStxBalance(walletAddress, NETWORK);

        const stxBalance = formatStx(balance.stx);
        const stxLocked = formatStx(balance.stxLocked);

        return createJsonResponse({
          address: walletAddress,
          network: NETWORK,
          balance: {
            stx: stxBalance,
            microStx: balance.stx,
          },
          locked: {
            stx: stxLocked,
            microStx: balance.stxLocked,
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
