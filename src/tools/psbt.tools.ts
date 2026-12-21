import { UnisatIndexer } from "../services/unisat-indexer.js";
import { McpServer } from "@modelcontextprotocol/server";
import * as btc from "@scure/btc-signer";
import { hex } from "@scure/base";
import { z } from "zod";
import { NETWORK } from "../config/networks.js";
import {
  DUST_THRESHOLD,
  P2TR_INPUT_BASE_VBYTES,
  P2WPKH_INPUT_VBYTES,
} from "../config/bitcoin-constants.js";
import { MempoolApi, getMempoolTxUrl } from "../services/mempool-api.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { psbtOutflowSats } from "../services/btc-spend.js";
import { getSpendLimiter } from "../services/spend-limiter.js";
import { getBtcNetwork, outputVbytes } from "../transactions/bitcoin-builder.js";
import { createErrorResponse, createJsonErrorResponse, createJsonResponse } from "../utils/index.js";
import {
  decodePsbtBase64,
  encodePsbtBase64,
  estimateBuyPsbtFeeSats,
  parseOutpoint,
} from "./psbt.helpers.js";

function decodeScriptType(script: Uint8Array): string {
  try {
    return btc.OutScript.decode(script).type;
  } catch {
    return "unknown";
  }
}

function detectInputScriptType(input: ReturnType<btc.Transaction["getInput"]>): string {
  if (!input.witnessUtxo?.script) {
    return "unknown";
  }
  return decodeScriptType(input.witnessUtxo.script);
}

function getInputSigningStatus(
  input: ReturnType<btc.Transaction["getInput"]>
): "finalized" | "partially_signed" | "unsigned" {
  if (input.finalScriptSig || input.finalScriptWitness) {
    return "finalized";
  }
  if (input.partialSig?.length || input.tapKeySig || input.tapScriptSig?.length) {
    return "partially_signed";
  }
  return "unsigned";
}

/**
 * Size of the seller's signed inscription input. A taproot key-path spend is
 * P2TR_INPUT_BASE_VBYTES (witness included); a script-path spend or any other
 * script type has no fixed size, so the PSBT is not priced on a guess.
 */
function chooseSellerInputVbytes(scriptType: string): number {
  if (scriptType === "tr") return P2TR_INPUT_BASE_VBYTES;
  if (scriptType === "wpkh") return P2WPKH_INPUT_VBYTES;
  throw new Error(
    `The inscription output is a ${scriptType} script; only P2TR (key path) and P2WPKH seller inputs can be sized for the fee.`
  );
}

function resolveFeeRateWithTiers(
  feeRate: "fast" | "medium" | "slow" | number,
  tiers: { fast: number; medium: number; slow: number }
): number {
  if (typeof feeRate === "number") {
    return feeRate;
  }

  switch (feeRate) {
    case "fast":
      return tiers.fast;
    case "slow":
      return tiers.slow;
    case "medium":
    default:
      return tiers.medium;
  }
}

export function registerPsbtTools(server: McpServer): void {
  server.registerTool(
    "psbt_create_ordinal_buy",
    {
      description:
        "Create a PSBT for buying an ordinal: buyer pays seller in BTC, seller's inscription UTXO is transferred to buyer. " +
        "This prepares the PSBT for both parties to sign.",
      inputSchema: z.object({
        inscriptionUtxo: z
          .string()
          .describe("Seller inscription outpoint in txid:vout format"),
        sellerAddress: z.string().describe("Seller BTC address to receive payment"),
        priceSats: z
          .number()
          .int()
          .positive()
          .describe("Purchase price in satoshis paid to seller"),
        buyerReceiveAddress: z
          .string()
          .describe("Buyer BTC address that will receive the inscription UTXO"),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .default("medium")
          .describe(
            "Fee rate: 'fast' (~10 min), 'medium' (~30 min), 'slow' (~1 hr), or explicit sat/vB"
          ),
      }),
    },
    async ({ inscriptionUtxo, sellerAddress, priceSats, buyerReceiveAddress, feeRate }) => {
      try {
        const walletManager = getWalletManager();
        const account = walletManager.getActiveAccount();

        if (!account?.btcAddress || !account.btcPublicKey) {
          throw new Error(
            "Wallet must be unlocked with Bitcoin keys. Use wallet_unlock first."
          );
        }

        const outpoint = parseOutpoint(inscriptionUtxo);
        const mempool = new MempoolApi(NETWORK);
        const btcNetwork = getBtcNetwork(NETWORK);

        const sellerTxHex = await mempool.getTxHex(outpoint.txid);
        const sellerTx = btc.Transaction.fromRaw(Buffer.from(sellerTxHex, "hex"), {
          allowUnknownInputs: true,
          allowUnknownOutputs: true,
          disableScriptCheck: true,
        });

        if (outpoint.vout >= sellerTx.outputsLength) {
          throw new Error(
            `Invalid outpoint: vout ${outpoint.vout} out of range (outputs=${sellerTx.outputsLength})`
          );
        }

        const inscriptionOutput = sellerTx.getOutput(outpoint.vout);
        if (inscriptionOutput.amount === undefined || inscriptionOutput.script === undefined) {
          throw new Error("Inscription outpoint is missing amount/script in source transaction.");
        }

        const inscriptionAmount = inscriptionOutput.amount;
        const inscriptionScript = inscriptionOutput.script;
        const inscriptionValueSats = Number(inscriptionAmount);
        if (!Number.isSafeInteger(inscriptionValueSats) || inscriptionValueSats <= 0) {
          throw new Error("Inscription output amount is invalid or too large.");
        }

        const sellerScriptType = decodeScriptType(inscriptionScript);

        const sellerInputVbytes = chooseSellerInputVbytes(sellerScriptType);
        // Inscription to the buyer, payment to the seller, change to the
        // buyer's SegWit address, each sized from its own script (a P2TR
        // output is 43 vB, not 31).
        const outputsVbytes =
          outputVbytes(buyerReceiveAddress, NETWORK) +
          outputVbytes(sellerAddress, NETWORK) +
          outputVbytes(account.btcAddress, NETWORK);
        const feeTiers = await mempool.getFeeTiers();
        const resolvedFeeRate = resolveFeeRateWithTiers(feeRate, feeTiers);

        // Only cardinal UTXOs: spending one that carries an inscription or runes would lose them.
        const utxos = (await new UnisatIndexer(NETWORK).getCardinalUtxos(account.btcAddress))
          .filter((u) => u.status.confirmed)
          .filter((u) => !(u.txid.toLowerCase() === outpoint.txid && u.vout === outpoint.vout))
          .sort((a, b) => b.value - a.value);

        if (utxos.length === 0) {
          throw new Error(
            `No confirmed buyer UTXOs available at ${account.btcAddress}. Fund the wallet first.`
          );
        }

        const selectedUtxos: typeof utxos = [];
        let selectedTotal = 0;
        let estimatedFee = 0;

        for (const utxo of utxos) {
          selectedUtxos.push(utxo);
          selectedTotal += utxo.value;

          estimatedFee = estimateBuyPsbtFeeSats({
            feeRate: resolvedFeeRate,
            buyerInputCount: selectedUtxos.length,
            sellerInputVbytes,
            outputsVbytes,
          });

          if (selectedTotal >= priceSats + estimatedFee) {
            break;
          }
        }

        if (selectedTotal < priceSats + estimatedFee) {
          throw new Error(
            `Insufficient buyer funds: have ${selectedTotal} sats, need at least ${priceSats + estimatedFee} sats.`
          );
        }

        const changeSats = selectedTotal - priceSats - estimatedFee;
        const includeChange = changeSats >= DUST_THRESHOLD;

        const tx = new btc.Transaction({
          allowUnknownInputs: true,
          allowUnknownOutputs: true,
          disableScriptCheck: true,
        });

        tx.addInput({
          txid: outpoint.txid,
          index: outpoint.vout,
          witnessUtxo: {
            amount: inscriptionAmount,
            script: inscriptionScript,
          },
        });

        const buyerP2wpkh = btc.p2wpkh(account.btcPublicKey, btcNetwork);

        for (const utxo of selectedUtxos) {
          tx.addInput({
            txid: utxo.txid,
            index: utxo.vout,
            witnessUtxo: {
              amount: BigInt(utxo.value),
              script: buyerP2wpkh.script,
            },
          });
        }

        tx.addOutputAddress(buyerReceiveAddress, inscriptionAmount, btcNetwork);
        tx.addOutputAddress(sellerAddress, BigInt(priceSats), btcNetwork);

        if (includeChange) {
          tx.addOutputAddress(account.btcAddress, BigInt(changeSats), btcNetwork);
        }

        const psbtBase64 = encodePsbtBase64(tx);

        return createJsonResponse({
          success: true,
          network: NETWORK,
          psbtBase64,
          summary: {
            inscriptionUtxo: `${outpoint.txid}:${outpoint.vout}`,
            inscriptionValueSats,
            sellerAddress,
            buyerFundingAddress: account.btcAddress,
            buyerReceiveAddress,
            priceSats,
            feeRate: resolvedFeeRate,
            estimatedFeeSats: estimatedFee,
            buyerInputCount: selectedUtxos.length,
            includesChange: includeChange,
            changeSats: includeChange ? changeSats : 0,
            sellerInputScriptType: sellerScriptType,
            sellerInputIndex: 0,
            buyerInputIndexes: selectedUtxos.map((_, idx) => idx + 1),
          },
          nextSteps: [
            "1. Share PSBT with seller to sign seller input (index 0)",
            "2. Sign buyer inputs with psbt_sign",
            "3. Finalize and broadcast with psbt_broadcast",
          ],
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "psbt_sign",
    {
      description:
        "Sign one or more PSBT inputs with the active wallet. Supports buyer (P2WPKH) and taproot keys.",
      inputSchema: z.object({
        psbtBase64: z.string().describe("PSBT in base64 format"),
        signInputs: z
          .array(z.number().int().nonnegative())
          .optional()
          .describe("Optional input indexes to sign. Signs all signable inputs if omitted."),
        finalizeSignedInputs: z
          .boolean()
          .optional()
          .default(false)
          .describe("Finalize only the inputs signed in this call"),
      }),
    },
    async ({ psbtBase64, signInputs, finalizeSignedInputs }) => {
      try {
        const walletManager = getWalletManager();
        const account = walletManager.getActiveAccount();

        if (!account?.btcPrivateKey && !account?.taprootPrivateKey) {
          throw new Error(
            "No BTC signing keys available. Unlock wallet first with wallet_unlock."
          );
        }

        const tx = decodePsbtBase64(psbtBase64);
        const indexes =
          signInputs && signInputs.length > 0
            ? Array.from(new Set(signInputs))
            : Array.from({ length: tx.inputsLength }, (_, i) => i);

        const signedInputs: number[] = [];
        const skippedInputs: Array<{ index: number; reason: string }> = [];
        const finalizedInputs: number[] = [];

        for (const idx of indexes) {
          if (idx < 0 || idx >= tx.inputsLength) {
            skippedInputs.push({ index: idx, reason: "input index out of range" });
            continue;
          }

          let signed = false;
          const errors: string[] = [];

          if (account.btcPrivateKey) {
            try {
              signed = tx.signIdx(account.btcPrivateKey, idx) || signed;
            } catch (e) {
              errors.push(`btc key: ${String(e)}`);
            }
          }

          if (!signed && account.taprootPrivateKey) {
            try {
              // A key-path input on this wallet's own Taproot output can arrive
              // without tapInternalKey (psbt_create_ordinal_buy builds the
              // seller input from witnessUtxo only), and the signer only does a
              // key-path signature when it is set. Add it when the output is
              // exactly this wallet's key-path output, never for anyone else's.
              const input = tx.getInput(idx);
              if (
                account.taprootPublicKey &&
                !input.tapInternalKey &&
                !input.tapLeafScript?.length &&
                input.witnessUtxo?.script &&
                hex.encode(input.witnessUtxo.script) ===
                  hex.encode(btc.p2tr(account.taprootPublicKey, undefined, getBtcNetwork(NETWORK)).script)
              ) {
                tx.updateInput(idx, { tapInternalKey: account.taprootPublicKey });
              }
              signed = tx.signIdx(account.taprootPrivateKey, idx) || signed;
            } catch (e) {
              errors.push(`taproot key: ${String(e)}`);
            }
          }

          if (!signed) {
            skippedInputs.push({
              index: idx,
              reason: errors.length > 0 ? errors.join(" | ") : "no matching key for this input",
            });
            continue;
          }

          signedInputs.push(idx);

          if (finalizeSignedInputs) {
            try {
              tx.finalizeIdx(idx);
              finalizedInputs.push(idx);
            } catch (e) {
              skippedInputs.push({
                index: idx,
                reason: `signed but not finalizable yet: ${String(e)}`,
              });
            }
          }
        }

        // A signed PSBT can be broadcast by anyone (a marketplace, the
        // counterparty), so the spend is metered here, before it is handed back.
        const outflowSats = psbtOutflowSats(tx, signedInputs, account, NETWORK);
        await getSpendLimiter().reserve([{ unit: "sats", amount: outflowSats }], account.address);

        // Nothing signed is a failed call: the PSBT comes back unchanged.
        return (signedInputs.length > 0 ? createJsonResponse : createJsonErrorResponse)({
          success: signedInputs.length > 0,
          network: NETWORK,
          signedInputs,
          finalizedInputs,
          skippedInputs,
          psbtBase64: encodePsbtBase64(tx),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "psbt_broadcast",
    {
      description:
        "Finalize a fully signed PSBT and broadcast it to the Bitcoin network via mempool.space.",
      inputSchema: z.object({
        psbtBase64: z.string().describe("Fully signed PSBT in base64 format"),
      }),
    },
    async ({ psbtBase64 }) => {
      try {
        const tx = decodePsbtBase64(psbtBase64);
        // Inputs another party already finalized (a seller's input, a
        // finalizeSignedInputs multisig step) keep their final fields;
        // finalizing them again fails with "Not enough partial sign".
        for (let i = 0; i < tx.inputsLength; i++) {
          const input = tx.getInput(i);
          if (!input.finalScriptWitness && !input.finalScriptSig) tx.finalizeIdx(i);
        }

        const rawTx = tx.extract();
        const txHex = Buffer.from(rawTx).toString("hex");

        const mempool = new MempoolApi(NETWORK);
        const txid = await mempool.broadcastTransaction(txHex);

        return createJsonResponse({
          success: true,
          network: NETWORK,
          txid,
          explorerUrl: getMempoolTxUrl(txid, NETWORK),
          txHex,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  server.registerTool(
    "psbt_decode",
    {
      description:
        "Decode a PSBT to inspect inputs, outputs, signatures, and signing status before broadcast.",
      inputSchema: z.object({
        psbtBase64: z.string().describe("PSBT in base64 format"),
      }),
    },
    async ({ psbtBase64 }) => {
      try {
        const tx = decodePsbtBase64(psbtBase64);
        const btcNetwork = getBtcNetwork(NETWORK);

        const inputs = Array.from({ length: tx.inputsLength }, (_, idx) => {
          const input = tx.getInput(idx);
          const txidHex = input.txid
            ? Buffer.from(input.txid).toString("hex")
            : undefined;

          return {
            index: idx,
            outpoint: txidHex !== undefined ? `${txidHex}:${input.index}` : undefined,
            scriptType: detectInputScriptType(input),
            amountSats: input.witnessUtxo?.amount?.toString(),
            hasWitnessUtxo: !!input.witnessUtxo,
            hasNonWitnessUtxo: !!input.nonWitnessUtxo,
            partialSigCount: input.partialSig?.length ?? 0,
            hasTapKeySig: !!input.tapKeySig,
            status: getInputSigningStatus(input),
          };
        });

        const outputs = Array.from({ length: tx.outputsLength }, (_, idx) => {
          const output = tx.getOutput(idx);
          return {
            index: idx,
            amountSats: output.amount?.toString(),
            address: tx.getOutputAddress(idx, btcNetwork),
            scriptHex: output.script ? Buffer.from(output.script).toString("hex") : undefined,
          };
        });

        // The fee needs every input's previous amount; when one is missing, say why.
        let feeSats: string | null = null;
        let feeUnavailable: string | undefined;
        try {
          feeSats = tx.fee.toString();
        } catch (e) {
          feeUnavailable = e instanceof Error ? e.message : String(e);
        }

        return createJsonResponse({
          network: NETWORK,
          txidIfFinalized: tx.isFinal ? tx.id : undefined,
          isFinal: tx.isFinal,
          inputsLength: tx.inputsLength,
          outputsLength: tx.outputsLength,
          // vsize is only defined once every input is finalized.
          vsize: tx.isFinal ? tx.vsize : null,
          feeSats,
          ...(feeUnavailable ? { feeUnavailable } : {}),
          inputs,
          outputs,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
