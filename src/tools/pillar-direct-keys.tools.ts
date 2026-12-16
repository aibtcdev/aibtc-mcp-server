import { confirmedTxResponse } from "../services/tx-outcome.js";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import {
  tupleCV,
  stringAsciiCV,
  uintCV,
  principalCV,
} from "@stacks/transactions";
import {
  getSigningKeyService,
  generateAuthId,
} from "../services/signing-key.service.js";
import { getPillarApi } from "../services/pillar-api.service.js";
import { PILLAR_USER_API_KEY } from "../config/pillar.js";
import { currentPillarKeyPassword, unlockPillarKey } from "../services/pillar-key-password.js";
import { createJsonResponse, createJsonErrorResponse, createErrorResponse } from "../utils/index.js";
import {
  requireActiveKey,
  formatSigAuthForApi,
} from "./pillar-direct-helpers.js";
import { PILLAR_NETWORK } from "../config/pillar.js";
import { getExplorerTxUrl } from "../config/networks.js";

export function registerPillarDirectKeyTools(server: McpServer): void {
  // ==========================================================================
  // Key Management Tools (4)
  // ==========================================================================

  server.registerTool(
    "pillar_key_generate",
    {
      description:
        "Generate a new secp256k1 signing keypair for Pillar smart wallet direct operations. " +
        "Returns the compressed public key (33 bytes hex). " +
        "After generation, propose this pubkey on your smart wallet contract (admin must do this).",
      inputSchema: z.object({
        smartWallet: z
          .string()
          .default("pending")
          .describe(
            "Smart wallet contract ID this key is for (e.g. SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.my-wallet). " +
            "Use 'pending' if creating a new wallet — pillar_direct_create_wallet will update it automatically."
          ),
      }),
    },
    async ({ smartWallet }) => {
      try {
        const keyService = getSigningKeyService();
        const password = await currentPillarKeyPassword(PILLAR_USER_API_KEY);
        const { keyId, pubkey } = await keyService.generateKey(
          password,
          smartWallet
        );

        return createJsonResponse({
          success: true,
          keyId,
          pubkey,
          smartWallet,
          note: "Pubkey generated. An admin must propose and confirm this pubkey on the smart wallet contract before it can sign operations.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "pillar_key_unlock",
    {
      description:
        "Unlock a signing key for Pillar direct operations. " +
        "Uses auto-derived password. Usually not needed — tools auto-unlock on first use.",
      inputSchema: z.object({
        keyId: z
          .string()
          .optional()
          .describe("The signing key ID to unlock. If omitted, unlocks the first stored key."),
      }),
    },
    async ({ keyId }) => {
      try {
        const keyService = getSigningKeyService();

        let targetKeyId = keyId;
        if (!targetKeyId) {
          const keys = await keyService.listKeys();
          if (keys.length === 0) {
            throw new Error("No signing keys found.");
          }
          targetKeyId = keys[0].id;
        }

        await unlockPillarKey(targetKeyId, PILLAR_USER_API_KEY);
        const session = keyService.getActiveKey();

        return createJsonResponse({
          success: true,
          message: "Signing key unlocked.",
          keyId: targetKeyId,
          pubkey: session!.pubkey,
          smartWallet: session!.smartWallet,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "pillar_key_lock",
    {
      description: "Lock the signing key, clearing sensitive data from memory.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const keyService = getSigningKeyService();
        keyService.lock();

        return createJsonResponse({
          success: true,
          message: "Signing key locked.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "pillar_key_info",
    {
      description:
        "Show signing key info: pubkey, smart wallet, lock status, and all stored keys.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const keyService = getSigningKeyService();
        const session = keyService.getActiveKey();
        const keys = await keyService.listKeys();

        return createJsonResponse({
          unlocked: session !== null,
          activeKey: session
            ? {
                keyId: session.keyId,
                pubkey: session.pubkey,
                smartWallet: session.smartWallet,
              }
            : null,
          storedKeys: keys.map((k) => ({
            keyId: k.id,
            pubkey: k.pubkey,
            smartWallet: k.smartWallet,
            createdAt: k.createdAt,
          })),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "pillar_direct_add_admin",
    {
      description:
        "Add a backup admin address to your Pillar smart wallet for recovery purposes. " +
        "Agent-signed, no browser needed. The admin can help recover funds if you lose access to your passkey. " +
        "Backend sponsors gas.",
      inputSchema: z.object({
        newAdmin: z
          .string()
          .describe(
            "Stacks address (SP...) to add as backup admin"
          ),
      }),
    },
    async ({ newAdmin }) => {
      try {
        const { keyService, session } = await requireActiveKey();
        const authId = generateAuthId();

        const structuredData = tupleCV({
          topic: stringAsciiCV("add-admin"),
          "auth-id": uintCV(authId),
          "new-admin": principalCV(newAdmin),
        });

        const sigAuth = keyService.sign(structuredData, authId);
        const api = getPillarApi();
        const result = await api.post<{
          success: boolean;
          data: { txId: string };
        }>("/api/smart-wallet/add-admin", {
          walletAddress: session.smartWallet,
          newAdmin,
          sigAuth: formatSigAuthForApi(sigAuth),
        });

        return await confirmedTxResponse(result.data.txId, {
          operation: "add-admin",
          txId: result.data.txId,
          walletAddress: session.smartWallet,
          newAdmin,
        }, { network: PILLAR_NETWORK });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --- pillar_direct_create_wallet (twin of pillar_create_wallet) ---
  // Bundled: generates keypair + unlocks + deploys wallet in one shot.
  // Backend deploys contract + calls onboard(pubkey) in background.
  server.registerTool(
    "pillar_direct_create_wallet",
    {
      description:
        "Create a new Pillar smart wallet for agent direct operations. " +
        "This is a bundled operation: generates a signing keypair, unlocks it, " +
        "and deploys a new smart wallet with the pubkey registered. " +
        "Backend deploys the contract and calls onboard() in background. " +
        "After ~20-30 seconds the wallet is ready for pillar_direct_* operations.",
      inputSchema: z.object({
        walletName: z
          .string()
          .min(3)
          .max(20)
          .describe(
            "Wallet name (3-20 chars, lowercase letters, numbers, hyphens). " +
            "The contract will be deployed as {walletName}-wallet."
          ),
        referredBy: z
          .string()
          .default("SPV9K21TBFAK4KNRJXF5DFP8N7W46G4V9RCJDC22.beta-v2-wallet")
          .describe(
            "Contract address of the referring wallet. " +
            "Defaults to the Pillar team wallet if not provided."
          ),
      }),
    },
    async ({ walletName, referredBy }) => {
      try {
        const api = getPillarApi();
        const password = await currentPillarKeyPassword(PILLAR_USER_API_KEY);

        // Step 0: Check name availability before doing anything
        const nameCheck = await api.get<{
          success: boolean;
          data: {
            name: string;
            available: boolean;
            reason?: string;
            message?: string;
            contractName?: string;
          };
        }>("/api/smart-wallet/check-name", { name: walletName });

        if (!nameCheck.data.available) {
          return createJsonErrorResponse({
            success: false,
            error: nameCheck.data.message || `Wallet name "${walletName}" is not available.`,
            reason: nameCheck.data.reason,
          });
        }

        // Step 1: Generate signing keypair
        const keyService = getSigningKeyService();
        const { keyId, pubkey } = await keyService.generateKey(
          password,
          "pending"
        );

        // Step 2: Unlock it
        await keyService.unlock(keyId, password);

        // Step 3: Deploy wallet with this pubkey
        const pubkeyPrefixed = pubkey.startsWith("0x")
          ? pubkey
          : "0x" + pubkey;

        // Replace hyphens — backend DANGEROUS_CHARS regex blocks them in emails
        const safeWalletName = walletName.replace(/-/g, "");
        const email = `${safeWalletName}@agent.pillarbtc.com`;
        const privyWalletAddress = "0x0000000000000000000000000000000000000000";

        const result = await api.post<{
          success: boolean;
          data: {
            walletName: string;
            contractName: string;
            contractAddress: string;
            deployTxId: string;
            initTxId: string | null;
            status: string;
          };
        }>("/api/smart-wallet/deploy", {
          walletName,
          ownerPubkey: pubkeyPrefixed,
          email,
          privyWalletAddress,
          referredBy,
        });

        // Step 4: Associate signing key with the new wallet
        await keyService.updateKeyWallet(keyId, result.data.contractAddress);

        return createJsonResponse({
          success: true,
          operation: "create-wallet",
          keyId,
          pubkey: pubkeyPrefixed,
          walletName: result.data.walletName,
          contractName: result.data.contractName,
          contractAddress: result.data.contractAddress,
          deployTxId: result.data.deployTxId,
          explorerUrl: getExplorerTxUrl(
            result.data.deployTxId.startsWith("0x") ? result.data.deployTxId : `0x${result.data.deployTxId}`,
            PILLAR_NETWORK
          ),
          status: result.data.status,
          note: "Signing key generated, unlocked, and wallet deployed. " +
            "Backend is calling onboard() in background (~20-30s). " +
            "Once status changes to deployed, pillar_direct_* operations are ready.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

}
