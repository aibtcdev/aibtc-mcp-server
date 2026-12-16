import {
  getSigningKeyService,
  type SigAuth,
} from "../services/signing-key.service.js";
import { getHiroApi } from "../services/hiro-api.js";
import { NETWORK, getExplorerTxUrl } from "../config/networks.js";
import { PILLAR_USER_API_KEY } from "../config/pillar.js";
import { unlockPillarKey } from "../services/pillar-key-password.js";

// ============================================================================
// Token contract IDs (mainnet)
// ============================================================================

export const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
export const AEUSDC_CONTRACT = "SP3Y2ZSH8P7D50B0VBTSX11S7XSG24M1VB9YFQA4K.token-aeusdc";

export function explorerTxUrl(txId: string): string {
  const id = txId.startsWith("0x") ? txId : `0x${txId}`;
  return getExplorerTxUrl(id, "mainnet");
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Get active signing session, auto-unlocking if needed.
 * On first call after restart, finds the stored key and unlocks it
 * with the derived password — seamless, no user prompt needed.
 */
export async function requireActiveKey() {
  const keyService = getSigningKeyService();
  let session = keyService.getActiveKey();

  if (!session) {
    // Try auto-unlock: find stored keys and unlock the best one
    const keys = await keyService.listKeys();
    if (keys.length === 0) {
      throw new Error(
        "No signing key found. Use pillar_direct_create_wallet to create one."
      );
    }

    // Prefer keys with an actual wallet address (not "pending")
    const sortedKeys = [...keys].sort((a, b) => {
      const aReady = a.smartWallet !== "pending" ? 0 : 1;
      const bReady = b.smartWallet !== "pending" ? 0 : 1;
      return aReady - bReady;
    });

    // Try each key until one unlocks
    let unlocked = false;
    for (const key of sortedKeys) {
      try {
        await unlockPillarKey(key.id, PILLAR_USER_API_KEY);
        unlocked = true;
        break;
      } catch {
        // Wrong password for this key, try next
      }
    }

    if (!unlocked) {
      throw new Error(
        "Signing key locked and auto-unlock failed. Use pillar_key_unlock with your password."
      );
    }

    session = keyService.getActiveKey();
    if (!session) {
      throw new Error("Failed to unlock signing key.");
    }
  }

  return { keyService, session };
}

/**
 * Format sig-auth for the Pillar backend API (matches frontend api-client.ts).
 */
export function formatSigAuthForApi(sigAuth: SigAuth) {
  return {
    authId: sigAuth.authId,
    signature: sigAuth.signature.startsWith("0x")
      ? sigAuth.signature
      : "0x" + sigAuth.signature,
    pubkey: sigAuth.pubkey.startsWith("0x")
      ? sigAuth.pubkey
      : "0x" + sigAuth.pubkey,
  };
}

/**
 * The Pillar smart wallet's Fast Pool functions are hardcoded to pox-4
 * (`pox-4.allow-contract-caller` + `pox4-fast-pool-v3.delegate-stx`, and
 * `pox-4.revoke-delegate-stx`). Once PoX has moved past pox-4 those calls abort
 * on chain, so refuse before signing instead of burning gas on a sure failure.
 */
export async function assertFastPoolPoxActive(action: string): Promise<void> {
  const pox = await getHiroApi(NETWORK).getPoxInfo();
  if (!pox.contract_id.endsWith(".pox-4")) {
    throw new Error(
      `${action} is unavailable: the Pillar smart wallet's Fast Pool path calls pox-4, but the ` +
        `active PoX contract is ${pox.contract_id}, so the transaction would abort on chain. ` +
        `This needs a Pillar wallet contract update. For STX staking on PoX-5, use stack_stx ` +
        `with a signer manager (see list_stacking_signers).`
    );
  }
}

// ============================================================================
// Tool Registration
// ============================================================================

