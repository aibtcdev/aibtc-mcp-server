/**
 * Ordinals tools
 *
 * These tools provide Bitcoin ordinals operations:
 * - get_inscription: Fetch and parse inscription content from a reveal transaction
 * - inscribe: Create a new inscription (broadcasts commit tx, returns immediately)
 * - inscribe_reveal: Complete inscription by broadcasting reveal tx after commit confirms
 * - estimate_inscription_fee: Calculate total cost for an inscription
 * - get_taproot_address: Get wallet's Taproot address for receiving inscriptions
 *
 * Uses micro-ordinals library to parse and create inscriptions.
 */

import { UnisatIndexer } from "../services/unisat-indexer.js";
import { McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { base64ContentSchema } from "../utils/base64.js";
import { NETWORK } from "../config/networks.js";
import {
  P2WPKH_INPUT_VBYTES,
  P2WPKH_OUTPUT_VBYTES,
  P2TR_OUTPUT_VBYTES,
  TX_OVERHEAD_VBYTES,
  DUST_THRESHOLD,
} from "../config/bitcoin-constants.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import {
  InscriptionParser,
  type ParsedInscription,
} from "../services/inscription-parser.js";
import { MempoolApi, getMempoolTxUrl } from "../services/mempool-api.js";
import { getWalletManager } from "../services/wallet-manager.js";
import {
  buildCommitTransaction,
  buildRevealTransaction,
  deriveRevealScript,
  estimateRevealVsize,
  SIZING_PUBKEY,
  type InscriptionData,
} from "../transactions/inscription-builder.js";
import {
  capRevealFeeRate,
  computeMaxRevealFeeRate,
} from "../transactions/child-inscription-builder.js";
import { signBtcTransaction } from "../transactions/bitcoin-builder.js";
import { meteredBtcBroadcast } from "../services/btc-spend.js";

/**
 * Format inscription data for display
 */
function formatInscription(inscription: ParsedInscription, index: number) {
  return {
    index,
    contentType: inscription.contentType || "unknown",
    size: inscription.body.length,
    bodyBase64: inscription.bodyBase64,
    bodyText:
      inscription.bodyText && inscription.bodyText.length <= 1000
        ? inscription.bodyText
        : inscription.bodyText
          ? `${inscription.bodyText.slice(0, 1000)}... (truncated)`
          : undefined,
    cursed: inscription.cursed || false,
    metadata: {
      pointer: inscription.pointer?.toString(),
      metaprotocol: inscription.metaprotocol,
      contentEncoding: inscription.contentEncoding,
      rune: inscription.rune?.toString(),
      note: inscription.note,
      hasMetadata: !!inscription.metadata,
    },
  };
}

export function registerOrdinalsTools(server: McpServer): void {
  // Get Taproot address for receiving inscriptions
  server.registerTool(
    "get_taproot_address",
    {
      description:
        "Get the wallet's Taproot (P2TR) address for receiving inscriptions. " +
        "This address follows BIP86 derivation (m/86'/0'/0'/0/0) and uses bc1p... (mainnet) or tb1p... (testnet) prefix.",
    },
    async () => {
      try {
        const walletManager = getWalletManager();
        const sessionInfo = walletManager.getSessionInfo();

        if (!sessionInfo?.taprootAddress) {
          return createErrorResponse(
            new Error(
              "Wallet not unlocked or doesn't have a Taproot address. Use wallet_unlock first."
            )
          );
        }

        return createJsonResponse({
          address: sessionInfo.taprootAddress,
          network: NETWORK,
          purpose: "receive_inscriptions",
          derivationPath: NETWORK === "mainnet" ? "m/86'/0'/0'/0/0" : "m/86'/1'/0'/0/0",
          note: "Use this address to receive inscriptions created by the inscribe tool",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Estimate inscription fee
  server.registerTool(
    "estimate_inscription_fee",
    {
      description:
        "Calculate the total cost (in satoshis) for creating an inscription. " +
        "Returns breakdown of commit fee, reveal fee, and total cost. " +
        "Content should be provided as base64-encoded string.",
      inputSchema: z.object({
        contentType: z
          .string()
          .describe("MIME type (e.g., 'text/plain', 'image/png')"),
        contentBase64: base64ContentSchema
          .describe("Content as base64-encoded string"),
        feeRate: z
          .number()
          .positive()
          .optional()
          .describe("Fee rate in sat/vB (optional, defaults to current medium fee)"),
      }),
    },
    async ({ contentType, contentBase64, feeRate }) => {
      try {
        // Decode base64 content
        const body = Buffer.from(contentBase64, "base64");

        // Get current fee estimate if not provided
        let actualFeeRate = feeRate;
        if (!actualFeeRate) {
          const mempoolApi = new MempoolApi(NETWORK);
          const fees = await mempoolApi.getFeeEstimates();
          actualFeeRate = fees.halfHourFee;
        }

        // Commit tx size (assuming 1-2 inputs for simplicity)
        const commitInputs = 2;
        const commitSize =
          TX_OVERHEAD_VBYTES +
          commitInputs * P2WPKH_INPUT_VBYTES +
          P2TR_OUTPUT_VBYTES +
          P2WPKH_OUTPUT_VBYTES;
        const commitFee = Math.ceil(commitSize * actualFeeRate);

        // Reveal fee from the same estimate inscribe's commit locks
        const revealScript = deriveRevealScript({
          inscription: { contentType, body },
          senderPubKey: SIZING_PUBKEY,
          network: NETWORK,
        });
        const revealFee = Math.ceil(estimateRevealVsize(revealScript) * actualFeeRate);

        // Amount locked in reveal output
        const revealAmount = revealFee + DUST_THRESHOLD + 1000;

        // Total cost
        const totalCost = commitFee + revealAmount;

        return createJsonResponse({
          contentType,
          contentSize: body.length,
          feeRate: actualFeeRate,
          fees: {
            commitFee,
            revealFee,
            revealAmount,
            totalCost,
          },
          breakdown: `Commit tx: ${commitFee} sats | Reveal amount: ${revealAmount} sats (includes ${revealFee} reveal fee) | Total: ${totalCost} sats`,
          note: "This is an estimate. Actual fees may vary based on UTXO selection.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Create inscription - Step 1: Commit (non-blocking)
  server.registerTool(
    "inscribe",
    {
      description:
        "Create a Bitcoin inscription - STEP 1: Broadcast commit transaction.\n\n" +
        "This tool broadcasts the commit tx and returns immediately. It does NOT wait for confirmation.\n\n" +
        "After the commit confirms (typically 10-60 min), use `inscribe_reveal` with the same " +
        "contentType and contentBase64 to complete the inscription.\n\n" +
        "Returns: commitTxid, revealAddress, revealAmount, and feeRate (save these for inscribe_reveal)",
      inputSchema: z.object({
        contentType: z
          .string()
          .describe("MIME type (e.g., 'text/plain', 'image/png', 'text/html')"),
        contentBase64: base64ContentSchema
          .describe("Content as base64-encoded string"),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .describe("Fee rate: 'fast' (~10 min), 'medium' (~30 min), 'slow' (~1 hr), or number in sat/vB (default: medium)"),
      }),
    },
    async ({ contentType, contentBase64, feeRate }) => {
      try {
        // Check wallet session
        const walletManager = getWalletManager();
        const sessionInfo = walletManager.getSessionInfo();

        if (!sessionInfo) {
          return createErrorResponse(
            new Error("Wallet not unlocked. Use wallet_unlock first.")
          );
        }

        if (!sessionInfo.btcAddress || !sessionInfo.taprootAddress) {
          return createErrorResponse(
            new Error("Wallet doesn't have Bitcoin addresses. Use a managed wallet.")
          );
        }

        // Get account with keys
        const account = walletManager.getAccount();
        if (!account || !account.btcPrivateKey || !account.btcPublicKey) {
          return createErrorResponse(
            new Error("Bitcoin keys not available. Wallet may not be unlocked.")
          );
        }

        // Decode content
        const body = Buffer.from(contentBase64, "base64");
        const inscription: InscriptionData = {
          contentType,
          body,
        };

        // Get fee rate
        const mempoolApi = new MempoolApi(NETWORK);
        let actualFeeRate: number;

        if (typeof feeRate === "string") {
          const fees = await mempoolApi.getFeeEstimates();
          switch (feeRate) {
            case "fast":
              actualFeeRate = fees.fastestFee;
              break;
            case "slow":
              actualFeeRate = fees.hourFee;
              break;
            default:
              actualFeeRate = fees.halfHourFee;
          }
        } else {
          actualFeeRate = feeRate || (await mempoolApi.getFeeEstimates()).halfHourFee;
        }

        // Get UTXOs for funding
        // Only cardinal UTXOs: spending one that carries an inscription or runes would lose them.
        const utxos = await new UnisatIndexer(NETWORK).getCardinalUtxos(sessionInfo.btcAddress);
        if (utxos.length === 0) {
          return createErrorResponse(
            new Error(
              `No cardinal (inscription- and rune-free) UTXOs for ${sessionInfo.btcAddress}. Send some BTC first.`
            )
          );
        }

        // Build and broadcast commit transaction
        const commitResult = buildCommitTransaction({
          utxos,
          inscription,
          feeRate: actualFeeRate,
          senderPubKey: account.btcPublicKey,
          senderAddress: sessionInfo.btcAddress,
          network: NETWORK,
        });

        const commitSigned = signBtcTransaction(commitResult.tx, account.btcPrivateKey);
        const commitTxid = await meteredBtcBroadcast(mempoolApi, commitSigned.txHex, account, NETWORK);
        const commitExplorerUrl = getMempoolTxUrl(commitTxid, NETWORK);

        // Return immediately with commit info
        return createJsonResponse({
          status: "commit_broadcast",
          message:
            "Commit transaction broadcast successfully. " +
            "Wait for confirmation (typically 10-60 min), then call inscribe_reveal to complete.",
          commitTxid,
          commitExplorerUrl,
          revealAddress: commitResult.revealAddress,
          revealAmount: commitResult.revealAmount,
          commitFee: commitResult.fee,
          feeRate: actualFeeRate,
          contentType,
          contentSize: body.length,
          contentSha256: createHash("sha256").update(body).digest("hex"),
          nextStep:
            "After commit confirms, call inscribe_reveal with the same contentType, contentBase64, " +
            "plus commitTxid and revealAmount from this response. Pass contentSha256 back to inscribe_reveal " +
            "to have the server abort before the reveal fee is spent if the decoded body differs by even one byte.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Complete inscription - Step 2: Reveal (after commit confirms)
  server.registerTool(
    "inscribe_reveal",
    {
      description:
        "Complete a Bitcoin inscription - STEP 2: Broadcast reveal transaction.\n\n" +
        "Call this AFTER the commit transaction from `inscribe` has confirmed.\n" +
        "You must provide the same contentType and contentBase64 used in the commit step.\n\n" +
        "Returns: inscriptionId ({revealTxid}i0) on success",
      inputSchema: z.object({
        commitTxid: z
          .string()
          .length(64)
          .describe("Transaction ID of the confirmed commit transaction"),
        revealAmount: z
          .number()
          .positive()
          .describe("Amount in the commit output (from inscribe response)"),
        contentType: z
          .string()
          .describe("MIME type (must match the commit step)"),
        contentBase64: base64ContentSchema
          .describe("Content as base64-encoded string (must match the commit step)"),
        contentSha256: z
          .string()
          .regex(/^[0-9a-f]{64}$/i)
          .optional()
          .describe(
            "Optional: sha256 hex digest of the decoded body from the inscribe commit response. " +
              "If provided, the server computes sha256 over the locally-decoded body and aborts before " +
              "broadcasting the reveal if they differ — prevents burning the reveal fee on a witness-hash " +
              "mismatch when the base64 param drifts between the inscribe and inscribe_reveal calls."
          ),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .describe(
            "Fee rate for reveal tx (default: medium). A named tier is capped at the most " +
              "the commit output can pay; a number above that is refused."
          ),
      }),
    },
    async ({ commitTxid, revealAmount, contentType, contentBase64, contentSha256, feeRate }) => {
      try {
        // Check wallet session
        const walletManager = getWalletManager();
        const sessionInfo = walletManager.getSessionInfo();

        if (!sessionInfo) {
          return createErrorResponse(
            new Error("Wallet not unlocked. Use wallet_unlock first.")
          );
        }

        if (!sessionInfo.taprootAddress) {
          return createErrorResponse(
            new Error("Wallet doesn't have Taproot address. Use a managed wallet.")
          );
        }

        // Get account with keys
        const account = walletManager.getAccount();
        if (!account || !account.btcPrivateKey || !account.btcPublicKey) {
          return createErrorResponse(
            new Error("Bitcoin keys not available. Wallet may not be unlocked.")
          );
        }

        // Verify commit is confirmed
        const mempoolApi = new MempoolApi(NETWORK);

        // Reconstruct the inscription and reveal script
        const body = Buffer.from(contentBase64, "base64");

        // If the caller supplied the sha256 digest from the commit response, verify the
        // decoded body matches BEFORE we spend the reveal fee. Silent byte drift between
        // the two calls would otherwise commit a tapscript hash that Bitcoin Core rejects
        // as witness-hash-mismatch, burning the reveal-address sats permanently.
        if (contentSha256) {
          const localSha256 = createHash("sha256").update(body).digest("hex");
          if (localSha256.toLowerCase() !== contentSha256.toLowerCase()) {
            return createErrorResponse(
              new Error(
                `contentSha256 mismatch: the decoded body's sha256 (${localSha256}) does not match ` +
                  `the digest from the inscribe commit response (${contentSha256}). This means the ` +
                  `base64 payload passed to inscribe_reveal is not the exact bytes committed on-chain. ` +
                  `Aborting BEFORE broadcasting the reveal so the reveal-address sats are not burned. ` +
                  `Re-send the exact base64 from the successful inscribe call (or fix the transport / ` +
                  `serialization layer that mutated it).`
              )
            );
          }
        }

        const inscription: InscriptionData = {
          contentType,
          body,
        };

        // Get fee rate
        let resolvedFeeRate: number;
        if (typeof feeRate === "string") {
          const fees = await mempoolApi.getFeeEstimates();
          switch (feeRate) {
            case "fast":
              resolvedFeeRate = fees.fastestFee;
              break;
            case "slow":
              resolvedFeeRate = fees.hourFee;
              break;
            default:
              resolvedFeeRate = fees.halfHourFee;
          }
        } else {
          resolvedFeeRate = feeRate || (await mempoolApi.getFeeEstimates()).halfHourFee;
        }

        // Derive the reveal script deterministically from inscription + sender key
        // (same derivation used in the commit step — no dummy UTXOs needed)
        const p2trReveal = deriveRevealScript({
          inscription,
          senderPubKey: account.btcPublicKey,
          network: NETWORK,
        });

        // The commit locked the reveal fee at its own rate plus 1,000 sats of
        // padding. Cap a named tier at what that output can pay; refuse an
        // explicit rate above it.
        const maxRevealFeeRate = computeMaxRevealFeeRate(revealAmount, p2trReveal);
        const { feeRate: actualFeeRate, clamped: feeRateClamped } = capRevealFeeRate({
          requested: feeRate,
          resolvedFeeRate,
          maxRevealFeeRate,
          revealAmount,
        });

        // Build reveal transaction
        const revealResult = buildRevealTransaction({
          commitTxid,
          commitVout: 0,
          commitAmount: revealAmount,
          revealScript: p2trReveal,
          recipientAddress: sessionInfo.taprootAddress,
          feeRate: actualFeeRate,
          network: NETWORK,
        });

        const revealSigned = signBtcTransaction(revealResult.tx, account.btcPrivateKey);
        const revealTxid = await meteredBtcBroadcast(mempoolApi, revealSigned.txHex, account, NETWORK);

        // Inscription ID is reveal txid + output index (always 0 for first inscription)
        const inscriptionId = `${revealTxid}i0`;
        const revealExplorerUrl = getMempoolTxUrl(revealTxid, NETWORK);
        const commitExplorerUrl = getMempoolTxUrl(commitTxid, NETWORK);

        return createJsonResponse({
          status: "success",
          message: "Inscription created successfully!",
          inscriptionId,
          contentType,
          contentSize: body.length,
          commit: {
            txid: commitTxid,
            explorerUrl: commitExplorerUrl,
          },
          reveal: {
            txid: revealTxid,
            fee: revealResult.fee,
            feeRate: actualFeeRate,
            maxRevealFeeRate,
            explorerUrl: revealExplorerUrl,
          },
          feeRateNote: feeRateClamped
            ? `The live "${feeRate ?? "medium"}" rate was ${resolvedFeeRate} sat/vB, above the ` +
              `${maxRevealFeeRate} sat/vB the commit output can pay, so the reveal was sent at ` +
              `${actualFeeRate} sat/vB. It may confirm slowly; wait, or CPFP it from a ` +
              `wallet that won't spend the inscription output.`
            : undefined,
          recipientAddress: sessionInfo.taprootAddress,
          note: "Inscription will appear at the recipient address once the reveal transaction confirms.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get inscription from transaction
  server.registerTool(
    "get_inscription",
    {
      description:
        "Get inscription content from a Bitcoin reveal transaction. " +
        "Fetches the transaction from mempool.space and parses inscription data from the witness. " +
        "Returns content type, body (as base64 and text if applicable), and metadata tags.",
      inputSchema: z.object({
        txid: z
          .string()
          .length(64)
          .describe(
            "Transaction ID of the reveal transaction containing the inscription"
          ),
      }),
    },
    async ({ txid }) => {
      try {
        const parser = new InscriptionParser(NETWORK);
        const inscriptions = await parser.getInscriptionsFromTx(txid);

        if (!inscriptions || inscriptions.length === 0) {
          return createJsonResponse({
            txid,
            network: NETWORK,
            explorerUrl: getMempoolTxUrl(txid, NETWORK),
            found: false,
            message: "No inscriptions found in this transaction",
          });
        }

        return createJsonResponse({
          txid,
          network: NETWORK,
          explorerUrl: getMempoolTxUrl(txid, NETWORK),
          found: true,
          count: inscriptions.length,
          inscriptions: inscriptions.map((ins, idx) =>
            formatInscription(ins, idx)
          ),
        });
      } catch (error) {
        if (error instanceof Error) {
          return createErrorResponse(
            `Failed to get inscription: ${error.message}`
          );
        }
        return createErrorResponse(
          `Failed to get inscription: ${String(error)}`
        );
      }
    }
  );
}
