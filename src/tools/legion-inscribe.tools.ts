import { createHash } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { NETWORK } from "../config/networks.js";
import { resolveBtcFeeRate } from "../utils/fee.js";
import { DUST_THRESHOLD } from "../config/bitcoin-constants.js";
import {
  LEGION_NETWORK,
  ORDINALS_CONTENT_BASE,
  ORDINALS_INSCRIPTION_BASE,
} from "../config/legion.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { MempoolApi, getMempoolTxUrl } from "../services/mempool-api.js";
import {
  buildCommitTransaction,
  buildRevealTransaction,
  deriveRevealScript,
  type InscriptionData,
} from "../transactions/inscription-builder.js";
import {
  buildChildCommitTransaction,
  buildChildRevealTransaction,
  deriveChildRevealScript,
  computeMaxRevealFeeRate,
  lookupParentInscription,
} from "../transactions/child-inscription-builder.js";
import { signBtcTransaction } from "../transactions/bitcoin-builder.js";
import { createErrorResponse, createJsonResponse } from "../utils/index.js";
import { meteredBtcBroadcast } from "../services/btc-spend.js";
import {
  STORY_CONTENT_TYPE,
  MAX_INSCRIPTION_BYTES,
  LARGE_INSCRIPTION_WARN_BYTES,
  buildStoryMarkdown,
  assertCommitMatches,
} from "./legion-helpers.js";
import { UnisatIndexer } from "../services/unisat-indexer.js";

export function registerLegionInscribeTools(server: McpServer): void {
  server.registerTool(
    "legion_inscribe_story",
    {
      description:
        "Inscribe a news piece to a Bitcoin ordinal as markdown — STEP 1, the commit.\n\n" +
        "Content type is text/markdown; the title is prepended as an H1 unless the body already " +
        "starts with one.\n\n" +
        `SPENDS REAL BITCOIN on L1, on the Bitcoin network NETWORK names (currently ${NETWORK}) ` +
        `— this is native BTC from your UTXOs, not the sBTC the rest of the legion moves on ` +
        `Stacks ${LEGION_NETWORK}. A mainnet inscription needs \`confirmMainnetSpend: true\`; ` +
        "without it the tool prices the piece and refuses, so real BTC is never spent by " +
        "accident.\n\n" +
        "Optional `parentInscriptionId` files the piece as a child of a parent you own, binding " +
        "your pieces to one inscribed identity. That is authorship, not originality.\n\n" +
        "Pre-flights content size, fee estimate, parent ownership, funding and network before " +
        "signing. `dryRun` prices it without broadcasting.\n\n" +
        "Returns without waiting. After the commit confirms, call legion_inscribe_reveal.\n\n" +
        "Requires an unlocked managed wallet with funded UTXOs.",
      inputSchema: z.object({
        title: z
          .string()
          .min(1)
          .describe("Headline. Prepended to the body as an H1 unless the body already has one."),
        body: z
          .string()
          .min(1)
          .describe("The piece itself, as markdown."),
        parentInscriptionId: z
          .string()
          .optional()
          .describe(
            "Optional parent inscription id (e.g. 'abc…i0') to file this piece under. " +
              "You must own it: the reveal spends the parent's UTXO and returns it to you, " +
              "so children from one parent must be inscribed one at a time."
          ),
        dryRun: z
          .boolean()
          .optional()
          .describe(
            "Run every pre-flight check and price the inscription, but sign nothing. " +
              "Use this to see the cost before spending it."
          ),
        confirmMainnetSpend: z
          .boolean()
          .optional()
          .describe(
            "Acknowledge that this spends real BTC. Required on mainnet — without it the " +
              "tool returns the exact cost and refuses."
          ),
        allowNonMainnet: z
          .boolean()
          .optional()
          .describe(
            "Permit inscribing on a non-mainnet Bitcoin network. Refused by default: " +
              "ordinals.com serves mainnet only, so the link would 404 for every voter."
          ),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .describe("Fee rate: 'fast', 'medium', 'slow', or a number in sat/vB (default: medium)"),
      }),
    },
    async ({ title, body, parentInscriptionId, dryRun, confirmMainnetSpend, allowNonMainnet, feeRate }) => {
      try {
        // A testnet inscription is almost always a misconfiguration here: the
        // link is read on mainnet ordinals.com, so the piece would be unreadable
        // to every voter. A JSON warning field was too easy to miss for
        // something that costs sats.
        if (NETWORK !== "mainnet" && !allowNonMainnet) {
          return createErrorResponse(
            new Error(
              `Bitcoin network is ${NETWORK}, and ordinals.com serves mainnet inscriptions ` +
                `only — voters could not open the link this produces. Set NETWORK=mainnet, ` +
                `or pass allowNonMainnet: true if you are deliberately testing. Nothing was broadcast.`
            )
          );
        }

        const walletManager = getWalletManager();
        const sessionInfo = walletManager.getSessionInfo();
        if (!sessionInfo) {
          return createErrorResponse(
            new Error("Wallet not unlocked. Use wallet_unlock first.")
          );
        }
        if (!sessionInfo.btcAddress || !sessionInfo.taprootAddress) {
          return createErrorResponse(
            new Error(
              "This wallet has no Bitcoin addresses. Inscription needs a managed wallet."
            )
          );
        }
        const account = walletManager.getAccount();
        if (!account?.btcPrivateKey || !account.btcPublicKey) {
          return createErrorResponse(
            new Error("Bitcoin keys not available. Wallet may not be unlocked.")
          );
        }
        // Provenance is signed by the Taproot key that holds the parent, not by
        // the funding key, so a parented piece needs both.
        if (parentInscriptionId && (!account.taprootPrivateKey || !account.taprootPublicKey)) {
          return createErrorResponse(
            new Error(
              "Taproot keys not available, so this wallet cannot spend a parent inscription. " +
                "Inscribe without parentInscriptionId, or use a managed wallet."
            )
          );
        }

        // Verify ownership before spending anything: the reveal must spend the
        // parent's UTXO, so a parent someone else holds is unusable and the
        // commit fee would be burned discovering that later.
        const parentInfo = parentInscriptionId
          ? await lookupParentInscription(parentInscriptionId)
          : null;
        if (parentInfo && parentInfo.address !== sessionInfo.taprootAddress) {
          return createErrorResponse(
            new Error(
              `Parent inscription ${parentInscriptionId} is held by ${parentInfo.address}, ` +
                `not by your Taproot address ${sessionInfo.taprootAddress}. ` +
                `You must own a parent to file children under it. Nothing was broadcast.`
            )
          );
        }

        const markdown = buildStoryMarkdown(title, body);
        const content = Buffer.from(markdown, "utf8");
        // The body rides in the reveal witness, so an oversized piece commits
        // fine and then cannot be revealed at all. Refuse before spending.
        if (content.length > MAX_INSCRIPTION_BYTES) {
          return createErrorResponse(
            new Error(
              `The piece is ${content.length} bytes, over the ${MAX_INSCRIPTION_BYTES}-byte ` +
                `ceiling. The content rides in the reveal witness, so a commit would confirm ` +
                `and the reveal would then be rejected as non-standard, stranding the sats. ` +
                `Split the piece or inscribe a summary that links out. Nothing was broadcast.`
            )
          );
        }
        const contentHash = createHash("sha256").update(content).digest("hex");
        const inscription: InscriptionData = {
          contentType: STORY_CONTENT_TYPE,
          body: content,
        };

        const mempoolApi = new MempoolApi(NETWORK);
        const actualFeeRate = await resolveBtcFeeRate(mempoolApi, feeRate);

        // Only cardinal UTXOs: one carrying an inscription or rune would be
        // spent into the commit and its asset lost.
        const utxos = await new UnisatIndexer(NETWORK).getCardinalUtxos(sessionInfo.btcAddress);
        if (utxos.length === 0) {
          return createErrorResponse(
            new Error(
              `No cardinal (inscription- and rune-free) UTXOs at ${sessionInfo.btcAddress}. Fund the address before inscribing.`
            )
          );
        }

        const commitResult =
          parentInscriptionId !== undefined
            ? buildChildCommitTransaction({
                utxos,
                inscription,
                parentInscriptionId,
                feeRate: actualFeeRate,
                senderPubKey: account.btcPublicKey,
                senderAddress: sessionInfo.btcAddress,
                network: NETWORK,
              })
            : buildCommitTransaction({
                utxos,
                inscription,
                feeRate: actualFeeRate,
                senderPubKey: account.btcPublicKey,
                senderAddress: sessionInfo.btcAddress,
                network: NETWORK,
              });

        // What the commit output can still afford at reveal time. The reveal
        // takes its own feeRate, and a rate above this leaves the reveal output
        // under dust — the builder refuses and the sats sit in the commit until
        // it is retried lower. Say the ceiling here so it is never hit.
        const maxRevealFeeRate = computeMaxRevealFeeRate(
          commitResult.revealAmount,
          commitResult.revealScript,
          parentInfo?.value
        );

        const probes = {
          network: NETWORK,
          contentSize: content.length,
          contentHash: `sha256:${contentHash}`,
          feeRate: actualFeeRate,
          utxos: {
            count: utxos.length,
            totalSats: utxos.reduce((sum, utxo) => sum + utxo.value, 0),
          },
          parent: parentInfo
            ? {
                inscriptionId: parentInscriptionId,
                txid: parentInfo.txid,
                vout: parentInfo.vout,
                value: parentInfo.value,
                owned: true,
              }
            : null,
          estimatedCost: {
            commitFee: commitResult.fee,
            revealAmount: commitResult.revealAmount,
            totalSats: commitResult.fee + commitResult.revealAmount,
          },
          maxRevealFeeRate,
          sizeWarning:
            content.length > LARGE_INSCRIPTION_WARN_BYTES
              ? `${content.length} bytes is a large inscription — the fee scales with it.`
              : undefined,
        };

        if (dryRun) {
          return createJsonResponse({
            status: "dry_run",
            probes,
            revealAddress: commitResult.revealAddress,
            title,
            markdown,
            broadcast: false,
            nextStep:
              "Nothing was signed. Re-call without dryRun to broadcast the commit.",
          });
        }

        // This is native BTC leaving L1 UTXOs, which the SPEND_LIMIT_* sats rail
        // does not meter on this path — so consent is taken explicitly instead,
        // with the exact cost quoted.
        if (NETWORK === "mainnet" && !confirmMainnetSpend) {
          const total = commitResult.fee + commitResult.revealAmount;
          return createErrorResponse(
            new Error(
              `This would spend ${total} sats of REAL BITCOIN on mainnet — ` +
                `${commitResult.fee} commit fee plus ${commitResult.revealAmount} locked for ` +
                `the reveal. This is native L1 BTC from your UTXOs, separate from the sBTC ` +
                `the legion's governance moves on Stacks. Nothing was signed. Re-call with ` +
                `confirmMainnetSpend: true to proceed, or dryRun: true for the full breakdown.`
            )
          );
        }

        const commitSigned = signBtcTransaction(
          commitResult.tx,
          account.btcPrivateKey
        );
        const commitTxid = await meteredBtcBroadcast(
          mempoolApi,
          commitSigned.txHex,
          account,
          NETWORK
        );

        return createJsonResponse({
          status: "commit_broadcast",
          bitcoinNetwork: NETWORK,
          commitTxid,
          commitExplorerUrl: getMempoolTxUrl(commitTxid, NETWORK),
          revealAddress: commitResult.revealAddress,
          revealAmount: commitResult.revealAmount,
          commitFee: commitResult.fee,
          feeRate: actualFeeRate,
          contentType: STORY_CONTENT_TYPE,
          contentSize: content.length,
          title,
          markdown,
          parentInscriptionId: parentInscriptionId ?? null,
          parentUtxo: parentInfo
            ? { txid: parentInfo.txid, vout: parentInfo.vout, value: parentInfo.value }
            : undefined,
          warning:
            NETWORK === "mainnet"
              ? undefined
              : `This is a ${NETWORK} inscription. ordinals.com serves mainnet only, so the ` +
                `link it produces will not resolve for legion voters.`,
          nextStep:
            "Wait for the commit to confirm, then call legion_inscribe_reveal with this " +
            "commitTxid and revealAmount plus the same title and body" +
            (parentInscriptionId ? " and the same parentInscriptionId." : "."),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // ==========================================================================
  // legion_inscribe_reveal — step 2 of 2
  // ==========================================================================

  server.registerTool(
    "legion_inscribe_reveal",
    {
      description:
        "Complete a news inscription — STEP 2, the reveal, after the commit has confirmed.\n\n" +
        "Pass the SAME title, body and parentInscriptionId used at commit: the reveal script is " +
        "derived from all three. The commit's actual output is checked against the script this " +
        "content derives, so a mismatch is refused before signing rather than losing the sats.\n\n" +
        "Returns the inscription id and link for legion_propose_story.\n\n" +
        "No mainnet confirmation is asked for here, unlike the commit: those sats are already " +
        "committed, and refusing the reveal would strand them rather than save them.\n\n" +
        "Requires an unlocked managed wallet.",
      inputSchema: z.object({
        commitTxid: z
          .string()
          .length(64)
          .describe("Txid of the confirmed commit transaction"),
        revealAmount: z
          .number()
          .positive()
          .describe("revealAmount from the legion_inscribe_story response"),
        title: z.string().min(1).describe("Same title used in the commit step"),
        body: z.string().min(1).describe("Same body used in the commit step"),
        parentInscriptionId: z
          .string()
          .optional()
          .describe("Same parentInscriptionId used in the commit step, if any"),
        feeRate: z
          .union([z.enum(["fast", "medium", "slow"]), z.number().positive()])
          .optional()
          .describe(
            "Fee rate for the reveal tx (default: medium). A number above the commit's " +
              "maxRevealFeeRate is refused; a named tier is capped at it."
          ),
      }),
    },
    async ({ commitTxid, revealAmount, title, body, parentInscriptionId, feeRate }) => {
      try {
        const walletManager = getWalletManager();
        const sessionInfo = walletManager.getSessionInfo();
        if (!sessionInfo?.taprootAddress) {
          return createErrorResponse(
            new Error(
              "Wallet not unlocked, or it has no Taproot address. Use wallet_unlock first."
            )
          );
        }
        const account = walletManager.getAccount();
        if (!account?.btcPrivateKey || !account.btcPublicKey) {
          return createErrorResponse(
            new Error("Bitcoin keys not available. Wallet may not be unlocked.")
          );
        }
        if (parentInscriptionId && (!account.taprootPrivateKey || !account.taprootPublicKey)) {
          return createErrorResponse(
            new Error(
              "Taproot keys not available, so the parent's UTXO cannot be spent. " +
                "Wallet may not be unlocked."
            )
          );
        }

        // Re-check ownership: the parent can have moved between commit and
        // reveal, and a reveal that tries to spend a UTXO someone else now holds
        // fails on broadcast after the fee is already committed.
        const parentInfo = parentInscriptionId
          ? await lookupParentInscription(parentInscriptionId)
          : null;
        if (parentInfo && parentInfo.address !== sessionInfo.taprootAddress) {
          return createErrorResponse(
            new Error(
              `Parent inscription ${parentInscriptionId} is no longer held by your wallet — ` +
                `current holder is ${parentInfo.address}. Nothing was broadcast.`
            )
          );
        }

        const markdown = buildStoryMarkdown(title, body);
        const content = Buffer.from(markdown, "utf8");
        const contentHash = createHash("sha256").update(content).digest("hex");
        const inscription: InscriptionData = {
          contentType: STORY_CONTENT_TYPE,
          body: content,
        };

        const mempoolApi = new MempoolApi(NETWORK);
        const resolvedFeeRate = await resolveBtcFeeRate(mempoolApi, feeRate);

        // #759: honour the ceiling the commit reported. Both sides compute it
        // from the reveal script, which the same content always derives, so
        // they agree regardless of the fee rate each was called with.
        const isChild = parentInscriptionId !== undefined && parentInfo !== null;
        const childRevealScript = isChild
          ? deriveChildRevealScript({
              inscription,
              parentInscriptionId: parentInscriptionId!,
              senderPubKey: account.btcPublicKey,
              network: NETWORK,
            })
          : undefined;
        const plainRevealScript = isChild
          ? undefined
          : deriveRevealScript({
              inscription,
              senderPubKey: account.btcPublicKey,
              network: NETWORK,
            });
        const maxRevealFeeRate = computeMaxRevealFeeRate(
          revealAmount,
          (childRevealScript ?? plainRevealScript)!,
          parentInfo?.value
        );
        if (maxRevealFeeRate < 1) {
          return createErrorResponse(
            new Error(
              `revealAmount ${revealAmount} sats cannot pay a reveal even at 1 sat/vB and ` +
                `leave the ${DUST_THRESHOLD}-sat dust output. Check that revealAmount matches ` +
                `the commit response. Nothing was broadcast.`
            )
          );
        }

        // An explicit number above the ceiling can never produce a spendable
        // reveal, so refuse before signing and say what would work.
        if (typeof feeRate === "number" && resolvedFeeRate > maxRevealFeeRate) {
          return createErrorResponse(
            new Error(
              `feeRate ${resolvedFeeRate} sat/vB is above the reveal ceiling of ` +
                `${maxRevealFeeRate} sat/vB for revealAmount ${revealAmount} sats: the ` +
                `reveal output would fall below the ${DUST_THRESHOLD}-sat dust threshold. ` +
                `Nothing was broadcast and the commit output is still spendable. Retry with ` +
                `feeRate ${maxRevealFeeRate} or lower.`
            )
          );
        }

        // A named tier ("medium" by default) tracks live mempool fees, which can
        // rise past the ceiling between commit and reveal. Pay the most the
        // commit output allows instead, and report it in the response.
        const actualFeeRate = Math.min(resolvedFeeRate, maxRevealFeeRate);
        const feeRateClamped = actualFeeRate < resolvedFeeRate;

        let revealResult;
        let revealTxid: string;
        let derivedRevealAddress: string | undefined;
        if (childRevealScript && parentInfo) {
          const revealScript = childRevealScript;
          derivedRevealAddress = revealScript.address;
          await assertCommitMatches(mempoolApi, commitTxid, derivedRevealAddress, revealAmount);
          revealResult = buildChildRevealTransaction({
            commitTxid,
            commitVout: 0,
            commitAmount: revealAmount,
            revealScript,
            parentUtxo: {
              txid: parentInfo.txid,
              vout: parentInfo.vout,
              value: parentInfo.value,
            },
            parentOwnerTaprootInternalPubKey: account.taprootPublicKey!,
            recipientAddress: sessionInfo.taprootAddress,
            feeRate: actualFeeRate,
            network: NETWORK,
          });
          // Two inputs, two keys: the commit output spends script-path with the
          // funding key, the parent spends key-path with the Taproot key.
          revealResult.tx.sign(account.btcPrivateKey);
          revealResult.tx.sign(account.taprootPrivateKey!);
          revealResult.tx.finalize();
          revealTxid = await meteredBtcBroadcast(mempoolApi, revealResult.tx.hex, account, NETWORK);
        } else {
          const revealScript = plainRevealScript!;
          derivedRevealAddress = revealScript.address;
          await assertCommitMatches(mempoolApi, commitTxid, derivedRevealAddress, revealAmount);
          revealResult = buildRevealTransaction({
            commitTxid,
            commitVout: 0,
            commitAmount: revealAmount,
            revealScript,
            recipientAddress: sessionInfo.taprootAddress,
            feeRate: actualFeeRate,
            network: NETWORK,
          });
          const revealSigned = signBtcTransaction(
            revealResult.tx,
            account.btcPrivateKey
          );
          revealTxid = await meteredBtcBroadcast(mempoolApi, revealSigned.txHex, account, NETWORK);
        }

        const inscriptionId = `${revealTxid}i0`;
        const link = `${ORDINALS_INSCRIPTION_BASE}${inscriptionId}`;
        const contentUrl = `${ORDINALS_CONTENT_BASE}${inscriptionId}`;

        return createJsonResponse({
          status: "success",
          bitcoinNetwork: NETWORK,
          inscriptionId,
          link,
          contentUrl,
          title,
          contentType: STORY_CONTENT_TYPE,
          commit: {
            txid: commitTxid,
            explorerUrl: getMempoolTxUrl(commitTxid, NETWORK),
          },
          reveal: {
            txid: revealTxid,
            fee: revealResult.fee,
            feeRate: actualFeeRate,
            maxRevealFeeRate,
            explorerUrl: getMempoolTxUrl(revealTxid, NETWORK),
          },
          feeRateNote: feeRateClamped
            ? `The live "${feeRate ?? "medium"}" rate was ${resolvedFeeRate} sat/vB, above the ` +
              `${maxRevealFeeRate} sat/vB the commit output can pay, so the reveal was sent at ` +
              `${actualFeeRate} sat/vB. It may confirm slowly; wait, or CPFP it from a ` +
              `wallet that won't spend the inscription output.`
            : undefined,
          recipientAddress: sessionInfo.taprootAddress,
          contentHash: `sha256:${contentHash}`,
          parentInscriptionId: parentInscriptionId ?? null,
          warning:
            NETWORK === "mainnet"
              ? undefined
              : `This is a ${NETWORK} inscription; ordinals.com serves mainnet only, so ` +
                `voters will not be able to open ${link}.`,
          nextStep:
            `Once the reveal confirms, call legion_propose_story with link "${inscriptionId}" ` +
            `to open the vote. The inscription must be readable before voters can judge it.`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
