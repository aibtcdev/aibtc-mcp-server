/**
 * Runes tools
 *
 * MCP tools for the Bitcoin Runes protocol — a Bitcoin-native fungible token
 * standard introduced by Casey Rodarmor.
 *
 * Hiro shut down its Runes API on 2026-03-09, so the runes_* read tools that
 * used it (etchings, holders, activity, address balances/activity) are gone.
 *
 * Tools (Unisat API — requires UNISAT_API_KEY):
 * - get_rune_balances: Fetch rune token balances at a Bitcoin address
 * - get_rune_utxos: List UTXOs containing a specific rune (block:tx format)
 * - transfer_rune: Transfer runes via Runestone OP_RETURN encoding
 *
 * Set UNISAT_API_KEY for Unisat indexer access (5 req/s free tier).
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NETWORK } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { MempoolApi, getMempoolAddressUrl, getMempoolTxUrl } from "../services/mempool-api.js";
import { UnisatIndexer, type UnisatRuneUtxo } from "../services/unisat-indexer.js";
import { buildRuneTransfer, signRuneTransfer } from "../transactions/rune-transfer-builder.js";
import { parseRuneId } from "../transactions/runestone-builder.js";
import { meteredBtcBroadcast } from "../services/btc-spend.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Keep the rune UTXOs that can be spent now (not spent, not in an RBF-able
 * mempool tx) and sum their balance of `runeId`. Ids are compared as
 * (block, tx index) so "840000:01" matches "840000:1"; entries whose id does
 * not parse are other runes and are skipped.
 */
export function spendableRuneUtxos(
  utxos: UnisatRuneUtxo[],
  runeId: string
): { utxos: UnisatRuneUtxo[]; balance: bigint } {
  const wanted = parseRuneId(runeId);
  const spendable = utxos.filter((u) => !u.isSpent && !u.isOpInRBF);
  let balance = 0n;
  for (const u of spendable) {
    for (const r of u.runes) {
      let id: { block: bigint; txIndex: bigint };
      try {
        id = parseRuneId(r.runeid);
      } catch {
        continue;
      }
      if (id.block === wanted.block && id.txIndex === wanted.txIndex) {
        balance += BigInt(r.amount);
      }
    }
  }
  return { utxos: spendable, balance };
}

function formatRuneAmount(amount: string, divisibility: number, symbol: string): string {
  if (divisibility === 0) return `${amount} ${symbol}`;
  const num = BigInt(amount);
  const divisor = 10n ** BigInt(divisibility);
  const whole = num / divisor;
  const frac = num % divisor;
  const fracStr = frac.toString().padStart(divisibility, "0").replace(/0+$/, "");
  return fracStr ? `${whole}.${fracStr} ${symbol}` : `${whole} ${symbol}`;
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerRunesTools(server: McpServer): void {
  // --------------------------------------------------------------------------
  // get_rune_balances — Unisat: on-chain rune balances at a Bitcoin address
  // --------------------------------------------------------------------------
  server.registerTool(
    "get_rune_balances",
    {
      description:
        "Fetch all rune token balances held at a Bitcoin address via the Unisat indexer.\n\n" +
        "Returns rune IDs, amounts, symbols, and divisibility for all runes at the address.\n\n" +
        "If no address is provided, uses the active wallet's Taproot address.\n" +
        "Set UNISAT_API_KEY for higher rate limits (5 req/s on free tier).",
      inputSchema: z.object({
        address: z
          .string()
          .optional()
          .describe(
            "Bitcoin address to check (uses active wallet's Taproot address if omitted)"
          ),
      }),
    },
    async ({ address }) => {
      try {
        let resolvedAddress = address;

        if (!resolvedAddress) {
          const walletManager = getWalletManager();
          const sessionInfo = walletManager.getSessionInfo();
          if (!sessionInfo?.taprootAddress) {
            return createErrorResponse(
              new Error(
                "No address provided and wallet is not unlocked. " +
                  "Either provide an address or unlock your wallet first."
              )
            );
          }
          resolvedAddress = sessionInfo.taprootAddress;
        }

        const indexer = new UnisatIndexer(NETWORK);
        const balances = await indexer.getRuneBalances(resolvedAddress);

        const formattedBalances = balances.map((b) => ({
          rune: b.rune,
          runeId: b.runeid,
          spacedRune: b.spacedRune,
          amount: b.amount,
          formatted: formatRuneAmount(b.amount, b.divisibility, b.symbol),
          symbol: b.symbol,
          divisibility: b.divisibility,
        }));

        return createJsonResponse({
          address: resolvedAddress,
          network: NETWORK,
          balances: formattedBalances,
          summary: { runeCount: balances.length },
          explorerUrl: getMempoolAddressUrl(resolvedAddress, NETWORK),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // get_rune_utxos — Unisat: list UTXOs containing a specific rune
  // --------------------------------------------------------------------------
  server.registerTool(
    "get_rune_utxos",
    {
      description:
        "List UTXOs containing a specific rune at a Bitcoin address via the Unisat indexer.\n\n" +
        "Rune ID format: 'block:tx' (e.g., '840000:1' for UNCOMMONGOODS).\n\n" +
        "If no address is provided, uses the active wallet's Taproot address.",
      inputSchema: z.object({
        runeId: z
          .string()
          .describe("Rune ID in 'block:tx' format (e.g., '840000:1')"),
        address: z
          .string()
          .optional()
          .describe(
            "Bitcoin address to check (uses active wallet's Taproot address if omitted)"
          ),
      }),
    },
    async ({ runeId, address }) => {
      try {
        let resolvedAddress = address;

        if (!resolvedAddress) {
          const walletManager = getWalletManager();
          const sessionInfo = walletManager.getSessionInfo();
          if (!sessionInfo?.taprootAddress) {
            return createErrorResponse(
              new Error(
                "No address provided and wallet is not unlocked. " +
                  "Either provide an address or unlock your wallet first."
              )
            );
          }
          resolvedAddress = sessionInfo.taprootAddress;
        }

        const indexer = new UnisatIndexer(NETWORK);
        const utxos = await indexer.getRuneUtxos(resolvedAddress, runeId);

        const formattedUtxos = utxos.map((u) => ({
          txid: u.txid,
          vout: u.vout,
          satoshis: u.satoshi,
          address: u.address,
          height: u.height,
          runes: u.runes.map((r) => ({
            runeId: r.runeid,
            spacedRune: r.spacedRune,
            amount: r.amount,
            formatted: formatRuneAmount(r.amount, r.divisibility, r.symbol),
            symbol: r.symbol,
          })),
        }));

        return createJsonResponse({
          address: resolvedAddress,
          network: NETWORK,
          runeId,
          utxos: formattedUtxos,
          summary: {
            utxoCount: utxos.length,
            totalSatoshis: utxos.reduce((sum, u) => sum + u.satoshi, 0),
          },
          explorerUrl: getMempoolAddressUrl(resolvedAddress, NETWORK),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // transfer_rune — build and broadcast a rune transfer via Runestone OP_RETURN
  // --------------------------------------------------------------------------
  server.registerTool(
    "transfer_rune",
    {
      description:
        "Transfer runes to a recipient address using Runestone OP_RETURN encoding.\n\n" +
        "Builds a Bitcoin transaction with a Runestone, sends runes to the recipient, " +
        "and returns remaining runes to the sender Taproot address.\n\n" +
        "Requires wallet to be unlocked. Amount is in smallest rune units (raw integer).\n" +
        "Uses Unisat indexer to fetch rune UTXOs (UNISAT_API_KEY recommended).",
      inputSchema: z.object({
        runeId: z
          .string()
          .describe("Rune ID in 'block:tx' format (e.g., '840000:1')"),
        amount: z
          .string()
          .describe("Amount of runes to transfer in smallest unit (integer string, e.g., '1000')"),
        toAddress: z
          .string()
          .describe("Recipient Bitcoin address"),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .describe(
            "Fee rate: 'fast' (~10 min), 'medium' (~30 min), 'slow' (~1 hr), or sat/vB number (default: medium)"
          ),
      }),
    },
    async ({ runeId, amount, toAddress, feeRate }) => {
      try {
        const walletManager = getWalletManager();
        const account = walletManager.getAccount();

        if (!account) {
          return createErrorResponse(
            new Error("Wallet is not unlocked. Use wallet_unlock first.")
          );
        }

        if (
          !account.btcAddress ||
          !account.btcPrivateKey ||
          !account.btcPublicKey ||
          !account.taprootPrivateKey ||
          !account.taprootPublicKey ||
          !account.taprootAddress
        ) {
          return createErrorResponse(
            new Error(
              "Bitcoin and Taproot keys not available. Please unlock your wallet again."
            )
          );
        }

        const transferAmount = BigInt(amount);
        if (transferAmount <= 0n) {
          return createErrorResponse(new Error("amount must be a positive integer"));
        }

        const indexer = new UnisatIndexer(NETWORK);
        const mempoolApi = new MempoolApi(NETWORK);

        // Resolve fee rate
        let actualFeeRate: number;
        if (typeof feeRate === "string" || feeRate === undefined) {
          const fees = await mempoolApi.getFeeEstimates();
          if (!feeRate || feeRate === "medium") actualFeeRate = fees.halfHourFee;
          else if (feeRate === "fast") actualFeeRate = fees.fastestFee;
          else actualFeeRate = fees.hourFee;
        } else {
          actualFeeRate = feeRate;
        }

        const { utxos: runeUtxos, balance: runeBalance } = spendableRuneUtxos(
          await indexer.getRuneUtxos(account.taprootAddress, runeId),
          runeId
        );
        if (runeUtxos.length === 0) {
          return createErrorResponse(
            new Error(
              `No unspent UTXOs found for rune ${runeId} at address ${account.taprootAddress}`
            )
          );
        }

        const runeUtxosFormatted = runeUtxos.map((u) => ({
          txid: u.txid,
          vout: u.vout,
          value: u.satoshi,
          status: { confirmed: true, block_height: u.height, block_hash: "", block_time: 0 },
        }));

        const cardinalUtxos = await indexer.getCardinalUtxos(account.btcAddress);
        if (cardinalUtxos.length === 0) {
          return createErrorResponse(
            new Error(
              `No cardinal UTXOs available at ${account.btcAddress} to pay fees. ` +
                `Send some BTC to your SegWit address first.`
            )
          );
        }

        const transferResult = buildRuneTransfer({
          runeId,
          amount: transferAmount,
          runeUtxos: runeUtxosFormatted,
          runeBalance,
          feeUtxos: cardinalUtxos,
          recipientAddress: toAddress,
          feeRate: actualFeeRate,
          senderPubKey: account.btcPublicKey,
          senderTaprootPubKey: account.taprootPublicKey,
          senderAddress: account.btcAddress,
          senderTaprootAddress: account.taprootAddress,
          network: NETWORK,
        });

        const signed = signRuneTransfer(
          transferResult.tx,
          account.taprootPrivateKey,
          account.btcPrivateKey,
          transferResult.taprootInputIndices,
          transferResult.feeInputIndices
        );

        const txid = await meteredBtcBroadcast(mempoolApi, signed.txHex, account, NETWORK);

        return createJsonResponse({
          success: true,
          txid,
          explorerUrl: getMempoolTxUrl(txid, NETWORK),
          rune: { runeId, amount },
          recipient: toAddress,
          fee: { satoshis: transferResult.fee, rateUsed: `${actualFeeRate} sat/vB` },
          btcChange: { satoshis: transferResult.btcChange },
          network: NETWORK,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
