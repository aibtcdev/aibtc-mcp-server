/**
 * Runes tools
 *
 * MCP tools for the Bitcoin Runes protocol — a Bitcoin-native fungible token
 * standard introduced by Casey Rodarmor.
 *
 * Read-only tools (Xverse API, mainnet; XVERSE_API_KEY or 1 sat per call over
 * Lightning — see services/xverse-api.ts):
 * - runes_list_etchings: Search rune etchings by name prefix
 * - runes_get_etching: Get details for a specific rune by name or ID
 * - runes_get_holders: Get holder list for a rune
 * - runes_get_activity: Get recent mint/transfer/burn activity for a rune
 * - runes_get_address_balances: Get all rune balances for a Bitcoin address
 * - runes_get_address_activity: Get one rune's activity for a Bitcoin address
 *
 * Wallet tools (Unisat API — requires UNISAT_API_KEY):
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
import { xverseGet } from "../services/xverse-api.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { MempoolApi, getMempoolAddressUrl, getMempoolTxUrl } from "../services/mempool-api.js";
import { UnisatIndexer, inscriptionOutpoint, type UnisatRuneUtxo } from "../services/unisat-indexer.js";
import { buildRuneTransfer, signRuneTransfer } from "../transactions/rune-transfer-builder.js";
import { parseRuneId } from "../transactions/runestone-builder.js";
import { meteredBtcBroadcast } from "../services/btc-spend.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Keep the rune UTXOs that can be spent now (not spent, not in an RBF-able
 * mempool tx, not holding an inscription) and sum their balance of `runeId`.
 * Unisat's rune UTXO rows do not say whether an inscription sits on the same
 * output, so the caller passes the address's inscribed outpoints
 * (`txid:vout`): spending one would hand the inscription to the recipient or
 * the change. Ids are compared as (block, tx index) so "840000:01" matches
 * "840000:1"; entries whose id does not parse are other runes and are skipped.
 */
export function spendableRuneUtxos(
  utxos: UnisatRuneUtxo[],
  runeId: string,
  inscribedOutpoints: ReadonlySet<string>
): { utxos: UnisatRuneUtxo[]; balance: bigint; inscribed: string[] } {
  const wanted = parseRuneId(runeId);
  const inscribed: string[] = [];
  const spendable = utxos.filter((u) => {
    if (u.isSpent || u.isOpInRBF) return false;
    const outpoint = `${u.txid}:${u.vout}`;
    if (inscribedOutpoints.has(outpoint)) {
      inscribed.push(outpoint);
      return false;
    }
    return true;
  });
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
  return { utxos: spendable, balance, inscribed };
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
// Xverse API (Hiro's Runes API was shut down on 2026-03-09)
// ---------------------------------------------------------------------------

const RUNE_ID_DESC =
  "Rune name (e.g., 'DOGGOTOTHEMOON' or 'DOG•GO•TO•THE•MOON') or rune ID in 'block:tx' format (e.g., '840000:3')";

const PAYMENT_NOTE =
  "\n\nData from the Xverse API (mainnet only). Uses XVERSE_API_KEY when set; otherwise each call " +
  "pays 1 sat over the unlocked Lightning wallet (metered on the sats spend limit).";

function encodeRune(rune: string): string {
  // Xverse matches names without spacers; ids pass through.
  return encodeURIComponent(rune.trim().replace(/[•.]/g, ""));
}

async function runesRead(path: string): Promise<ReturnType<typeof createJsonResponse>> {
  const { data, payment } = await xverseGet<Record<string, unknown>>(path, NETWORK);
  return createJsonResponse({
    ...data,
    source: "xverse",
    ...(payment && { lightningPayment: payment }),
  });
}

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

// ---------------------------------------------------------------------------
// Tool registration
// ---------------------------------------------------------------------------

export function registerRunesTools(server: McpServer): void {
  // --------------------------------------------------------------------------
  // runes_list_etchings — search rune etchings by name prefix
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_list_etchings",
    {
      description:
        "Search Bitcoin Rune etchings (token deployments) by name prefix.\n\n" +
        "Returns rune ID, name, symbol and divisibility for each match. " +
        "Use runes_get_etching for full details on one rune." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        startingWith: z
          .string()
          .min(1)
          .describe("Name prefix to search for (e.g., 'DOG'); spacers are ignored"),
        sortBy: z
          .enum(["runeName", "etch"])
          .optional()
          .describe("'runeName' (default, A-Z) or 'etch' (etching order)"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("Number of results to return (1-10, default: 5)"),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Number of results to skip for pagination (default: 0)"),
      }),
    },
    async ({ startingWith, sortBy, limit, offset }) => {
      try {
        return await runesRead(
          `/v1/runes${query({ startingWith: startingWith.replace(/[•.]/g, ""), sortBy, limit, offset })}`
        );
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // runes_get_etching — Get a specific rune by name or ID
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_get_etching",
    {
      description:
        "Get details for a specific Bitcoin Rune by name or ID.\n\n" +
        "Returns name, ID, symbol, divisibility, premine, mint terms (amount, cap, block/height " +
        "windows), mint progress, holder count, turbo flag and market price fields." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        rune: z.string().min(1).describe(RUNE_ID_DESC),
      }),
    },
    async ({ rune }) => {
      try {
        return await runesRead(`/v1/runes/${encodeRune(rune)}`);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // runes_get_holders — Get holders of a rune
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_get_holders",
    {
      description:
        "Get the holders of a specific Bitcoin Rune.\n\n" +
        "Returns Bitcoin addresses with their balances (raw units), sorted by balance descending, " +
        "plus the total holder count." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        rune: z.string().min(1).describe(RUNE_ID_DESC),
        limit: z
          .number()
          .int()
          .min(1)
          .max(25)
          .optional()
          .describe("Number of results to return (1-25)"),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Number of results to skip for pagination (default: 0)"),
      }),
    },
    async ({ rune, limit, offset }) => {
      try {
        return await runesRead(`/v1/runes/${encodeRune(rune)}/holders${query({ limit, offset })}`);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // runes_get_activity — Get recent activity for a rune
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_get_activity",
    {
      description:
        "Get recent on-chain activity (mints, transfers, burns) for a specific Bitcoin Rune.\n\n" +
        "Returns 25 events per page with type, amount, address, txid, block height and time." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        rune: z.string().min(1).describe(RUNE_ID_DESC),
        offset: z
          .number()
          .int()
          .min(0)
          .multipleOf(25)
          .optional()
          .describe("Events to skip; a multiple of 25 (pages are fixed at 25, default: 0)"),
      }),
    },
    async ({ rune, offset }) => {
      try {
        return await runesRead(`/v1/runes/${encodeRune(rune)}/activity${query({ offset })}`);
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // runes_get_address_balances — Get rune balances for a Bitcoin address
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_get_address_balances",
    {
      description:
        "Get all Bitcoin Rune balances for a Bitcoin address, mempool-aware.\n\n" +
        "For each rune: confirmed balance (ignores mempool), available balance (confirmed minus " +
        "amounts spent in mempool) and pending incoming balance, with symbol and divisibility." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        address: z.string().describe("Bitcoin address to check rune balances for"),
        runeId: z
          .string()
          .optional()
          .describe("Only this rune, in 'block:tx' format (e.g., '840000:3')"),
      }),
    },
    async ({ address, runeId }) => {
      try {
        return await runesRead(
          `/v2/runes/address/${encodeURIComponent(address)}/balance${query({ runeId })}`
        );
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // --------------------------------------------------------------------------
  // runes_get_address_activity — Get one rune's activity for a Bitcoin address
  // --------------------------------------------------------------------------
  server.registerTool(
    "runes_get_address_activity",
    {
      description:
        "Get a Bitcoin address's activity (mints, transfers sent/received, burns) for one rune.\n\n" +
        "Returns 25 events per page. Use runes_get_address_balances to see which runes the address holds." +
        PAYMENT_NOTE,
      inputSchema: z.object({
        address: z.string().describe("Bitcoin address to query rune activity for"),
        rune: z.string().min(1).describe(RUNE_ID_DESC),
        offset: z
          .number()
          .int()
          .min(0)
          .multipleOf(25)
          .optional()
          .describe("Events to skip; a multiple of 25 (pages are fixed at 25, default: 0)"),
        fromBlockHeight: z.number().int().min(0).optional().describe("Only events at or after this block"),
        toBlockHeight: z.number().int().min(0).optional().describe("Only events at or before this block"),
      }),
    },
    async ({ address, rune, offset, fromBlockHeight, toBlockHeight }) => {
      try {
        return await runesRead(
          `/v1/ordinals/address/${encodeURIComponent(address)}/runes/${encodeRune(rune)}/activity` +
            query({ offset, fromBlockHeight, toBlockHeight })
        );
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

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

        const [allRuneUtxos, inscriptions] = await Promise.all([
          indexer.getRuneUtxos(account.taprootAddress, runeId),
          indexer.getInscriptionsForAddress(account.taprootAddress),
        ]);
        const { utxos: runeUtxos, balance: runeBalance, inscribed } = spendableRuneUtxos(
          allRuneUtxos,
          runeId,
          new Set(inscriptions.map(inscriptionOutpoint))
        );
        if (runeUtxos.length === 0) {
          return createErrorResponse(
            new Error(
              inscribed.length > 0
                ? `Every UTXO holding rune ${runeId} at ${account.taprootAddress} also holds an inscription ` +
                    `(${inscribed.join(", ")}); sending would move the inscription too.`
                : `No unspent UTXOs found for rune ${runeId} at address ${account.taprootAddress}`
            )
          );
        }

        if (inscribed.length > 0 && runeBalance < transferAmount) {
          return createErrorResponse(
            new Error(
              `The rune UTXOs without an inscription hold ${runeBalance} of ${runeId}, transfer needs ${transferAmount}. ` +
                `Left out because they also hold an inscription: ${inscribed.join(", ")}.`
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
