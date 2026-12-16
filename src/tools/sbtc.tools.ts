import { confirmedTxResponse, waitForTxOutcome } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getAccount, NETWORK } from "../services/x402.service.js";
import { getSbtcService } from "../services/sbtc.service.js";
import { getSbtcDepositService, EmilyApiError } from "../services/sbtc-deposit.service.js";
import { getExplorerTxUrl } from "../config/networks.js";
import { getContracts, parseContractId } from "../config/contracts.js";
import { createJsonResponse, createErrorResponse, resolveFeeSetting } from "../utils/index.js";
import { satsToSbtcString } from "../utils/formatting.js";
import { getWalletManager } from "../services/wallet-manager.js";
import { MempoolApi, getMempoolTxUrl } from "../services/mempool-api.js";
import { sponsoredSchema } from "./schemas.js";
import { sponsorReport } from "../transactions/sponsor-builder.js";
import { btcAddressToPoxAddr } from "../utils/bitcoin.js";
import { stacksAddressSchema } from "../utils/stacks-address.js";

function getReadonlySenderAddress(): string {
  const contracts = getContracts(NETWORK);
  return parseContractId(contracts.SBTC_REGISTRY).address;
}

export function registerSbtcTools(server: McpServer): void {
  // Transfer sBTC
  server.registerTool(
    "sbtc_transfer",
    {
      description: `Transfer sBTC tokens to a recipient address.

sBTC uses 8 decimals (same as Bitcoin).
Example: To send 0.001 sBTC, use amount "100000" (satoshis).`,
      inputSchema: z.object({
        recipient: stacksAddressSchema.describe("The recipient's Stacks address"),
        amount: z.string().describe("Amount in satoshis (0.00000001 sBTC). Example: '100000' for 0.001 sBTC"),
        memo: z.string().optional().describe("Optional memo message"),
        fee: z
          .string()
          .optional()
          .describe("Optional fee: 'low' | 'medium' | 'high' preset or micro-STX amount. If omitted, auto-estimated."),
        sponsored: sponsoredSchema,
      }),
    },
    async ({ recipient, amount, memo, fee, sponsored }) => {
      try {
        const sbtcService = getSbtcService(NETWORK);
        const account = await getAccount();
        const resolvedFee = await resolveFeeSetting(fee, NETWORK, "sbtc_transfer");
        const result = await sbtcService.transfer(account, recipient, BigInt(amount), memo, resolvedFee, sponsored);

        const btcAmount = satsToSbtcString(amount);

        return await confirmedTxResponse(result.txid, {
          from: account.address,
          recipient,
          amount: btcAmount + " sBTC",
          amountSats: amount,
          network: NETWORK,
          ...sponsorReport(sponsored, result),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Withdrawal logic for sbtc_initiate_withdrawal
  async function executeWithdrawal(params: {
    amount: number;
    btcRecipientAddress: string;
    maxFee: number;
    fee?: string;
    sponsored: boolean;
  }) {
    const { amount, btcRecipientAddress, maxFee, fee, sponsored } = params;

    if (amount <= maxFee) {
      throw new Error(
        `Withdrawal amount must exceed maxFee. amount=${amount}, maxFee=${maxFee}`
      );
    }

    const sbtcService = getSbtcService(NETWORK);
    const account = await getAccount();
    const resolvedFee = await resolveFeeSetting(fee, NETWORK, "contract_call");
    const recipientTuple = btcAddressToPoxAddr(btcRecipientAddress, NETWORK);

    const result = await sbtcService.initiateWithdrawal(
      account,
      BigInt(amount),
      BigInt(maxFee),
      recipientTuple,
      resolvedFee,
      sponsored
    );

    return { result, recipientTuple };
  }

  const withdrawalInputSchema = z.object({
    amount: z
      .number()
      .int()
      .positive()
      .describe("Amount to withdraw in satoshis"),
    btcRecipientAddress: z
      .string()
      .describe("Bitcoin recipient address (P2PKH/P2SH/P2WPKH/P2WSH/P2TR)"),
    maxFee: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(2000)
      .describe("Maximum signer fee in satoshis"),
    fee: z
      .string()
      .optional()
      .describe("Optional fee: 'low' | 'medium' | 'high' preset or micro-STX amount."),
    sponsored: sponsoredSchema,
  });

  // Initiate sBTC withdrawal (peg-out to BTC L1)
  server.registerTool(
    "sbtc_initiate_withdrawal",
    {
      description: `Initiate an sBTC peg-out to a Bitcoin L1 address.

Locks (amount + maxFee) of sBTC in the sBTC protocol and creates a withdrawal request.
Signers later process the request and send BTC on L1.`,
      inputSchema: withdrawalInputSchema,
    },
    async ({ amount, btcRecipientAddress, maxFee, fee, sponsored }) => {
      try {
        const { result, recipientTuple } = await executeWithdrawal({
          amount, btcRecipientAddress, maxFee, fee, sponsored,
        });
        // The request id is the call's (ok uint) result, so it exists only once mined.
        const outcome = await waitForTxOutcome(result.txid);
        const requestId =
          outcome.status === "success"
            ? await getSbtcService(NETWORK).getWithdrawalRequestIdFromTx(result.txid)
            : null;

        return await confirmedTxResponse(result.txid, {
          requestId,
          network: NETWORK,
          recipient: {
            address: btcRecipientAddress,
            version: recipientTuple.version,
            hashbytesHex: recipientTuple.hashbytesHex,
          },
          withdrawal: {
            amountSats: amount,
            maxFeeSats: maxFee,
            lockedSats: amount + maxFee,
          },
          nextStep:
            requestId !== null
              ? `Track with sbtc_withdrawal_status using requestId=${requestId}`
              : "Track with sbtc_withdrawal_status using this txid once it confirms.",
          ...sponsorReport(sponsored, result),
        }, { outcome });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Withdrawal status logic for sbtc_withdrawal_status
  async function fetchWithdrawalStatus(params: {
    requestId?: number;
    txid?: string;
  }) {
    const { requestId, txid } = params;

    if (requestId === undefined && !txid) {
      throw new Error("Provide either requestId or txid.");
    }

    const sbtcService = getSbtcService(NETWORK);
    let resolvedRequestId: number | null | undefined = requestId;

    if (resolvedRequestId === undefined && txid) {
      resolvedRequestId = await sbtcService.getWithdrawalRequestIdFromTx(txid);
      if (resolvedRequestId === null) {
        return createJsonResponse({
          txid,
          requestId: null,
          status: "pending_tx",
          message: "The withdrawal transaction is still pending, so it has no request id yet.",
          network: NETWORK,
          explorerUrl: getExplorerTxUrl(txid, NETWORK),
        });
      }
    }

    if (resolvedRequestId == null) {
      throw new Error("Unable to resolve withdrawal request ID.");
    }

    const request = await sbtcService.getWithdrawalRequest(
      resolvedRequestId,
      getReadonlySenderAddress()
    );

    if (!request) {
      return createJsonResponse({
        requestId: resolvedRequestId,
        status: "not_found",
        network: NETWORK,
      });
    }

    return createJsonResponse({
      requestId: request.id,
      status: request.status,
      network: NETWORK,
      amountSats: request.amountSats,
      maxFeeSats: request.maxFeeSats,
      sender: request.sender,
      blockHeight: request.blockHeight,
      recipient: request.recipient,
      txid,
      ...(txid ? { explorerUrl: getExplorerTxUrl(txid, NETWORK) } : {}),
    });
  }

  const withdrawalStatusInputSchema = z.object({
    requestId: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Withdrawal request ID"),
    txid: z
      .string()
      .optional()
      .describe("Initiate-withdrawal transaction ID (used to resolve requestId)"),
  });

  // Check withdrawal request status
  server.registerTool(
    "sbtc_withdrawal_status",
    {
      description:
        "Check status of an sBTC withdrawal request by requestId or initiating txid.",
      inputSchema: withdrawalStatusInputSchema,
    },
    async ({ requestId, txid }) => {
      try {
        return await fetchWithdrawalStatus({ requestId, txid });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get sBTC deposit info
  server.registerTool(
    "sbtc_get_deposit_info",
    {
      description:
        "sBTC deposit details for the active wallet: the deposit address built from its Taproot key, the " +
        "signer fee cap and reclaim lock time, and the live per-deposit limits from the Emily API. " +
        "To deposit, use sbtc_deposit: it broadcasts and registers the deposit with Emily, which minting needs.",
    },
    async () => {
      try {
        const account = getWalletManager().getActiveAccount();
        if (!account?.taprootPublicKey) {
          throw new Error(
            "The deposit address is built from the active wallet's Taproot key, and no wallet is unlocked. Use wallet_unlock first."
          );
        }
        const depositService = getSbtcDepositService(NETWORK);
        const reclaimPublicKey = Buffer.from(account.taprootPublicKey).toString("hex");
        const [depositAddressInfo, limits] = await Promise.all([
          depositService.buildDepositAddress(
            account.address,
            reclaimPublicKey,
            80000, // Default max signer fee
            950 // Default reclaim lock time (blocks)
          ),
          depositService.getLimits(),
        ]);

        return createJsonResponse({
          network: NETWORK,
          depositAddress: depositAddressInfo.depositAddress,
          maxSignerFee: `${depositAddressInfo.maxFee} satoshis`,
          reclaimLockTime: `${depositAddressInfo.lockTime} blocks`,
          stacksAddress: account.address,
          limits: {
            perDepositMinimumSats: limits.perDepositMinimum,
            perDepositCapSats: limits.perDepositCap,
          },
          note:
            "Deposit with sbtc_deposit. BTC sent to this address without registering the deposit with Emily is not minted; " +
            "it can only be reclaimed after the lock time.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get sBTC peg info
  server.registerTool(
    "sbtc_get_peg_info",
    {
      description: "Get sBTC peg information including total supply and peg ratio.",
    },
    async () => {
      try {
        const sbtcService = getSbtcService(NETWORK);
        const pegInfo = await sbtcService.getPegInfo();

        return createJsonResponse({
          network: NETWORK,
          totalSupply: {
            sats: pegInfo.totalSupplySats,
            btc: pegInfo.totalSupplyBtc + " sBTC",
          },
          pegRatio: pegInfo.pegRatio,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Deposit BTC → sBTC
  server.registerTool(
    "sbtc_deposit",
    {
      description: `Deposit BTC to receive sBTC on Stacks L2.

This builds, signs, and broadcasts a Bitcoin transaction to the sBTC deposit address.
After confirmation, sBTC tokens are minted to your Stacks address.

The transaction uses your wallet's Taproot address for the reclaim path.
If the deposit fails, you can reclaim your BTC after the lock time expires.

By default, only uses cardinal UTXOs (safe to spend - no inscriptions).
Set includeOrdinals=true to allow spending ordinal UTXOs (advanced users only).`,
      inputSchema: z.object({
        amount: z
          .number()
          .int()
          .positive()
          .describe("Amount to deposit in satoshis (1 BTC = 100,000,000 satoshis)"),
        feeRate: z
          .union([
            z.enum(["fast", "medium", "slow"]),
            z.number().int().positive(),
          ])
          .optional()
          .default("medium")
          .describe(
            "Fee rate: 'fast' (~10 min), 'medium' (~30 min), 'slow' (~1 hr), or number in sat/vB"
          ),
        maxSignerFee: z
          .number()
          .int()
          .positive()
          .optional()
          .default(80000)
          .describe(
            "Max fee the sBTC system can charge in satoshis (default: 80000 sats)"
          ),
        reclaimLockTime: z
          .number()
          .int()
          .positive()
          .optional()
          .default(950)
          .describe(
            "Block height when reclaim becomes available if deposit fails (default: 950 blocks)"
          ),
        includeOrdinals: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Include ordinal UTXOs (contains inscriptions). Default: false (cardinal only). " +
            "WARNING: Setting this to true may destroy valuable inscriptions!"
          ),
      }),
    },
    async ({ amount, feeRate, maxSignerFee, reclaimLockTime, includeOrdinals }) => {
      try {
        // Get wallet account (requires unlocked wallet)
        const walletManager = getWalletManager();
        const account = walletManager.getActiveAccount();

        if (!account) {
          throw new Error(
            "Wallet is not unlocked. Use wallet_unlock first to enable transactions."
          );
        }

        if (!account.btcAddress || !account.taprootAddress || !account.taprootPublicKey) {
          throw new Error(
            "Bitcoin or Taproot keys not available. Please unlock your wallet again."
          );
        }

        // Resolve fee rate
        let resolvedFeeRate: number;
        if (typeof feeRate === "number") {
          resolvedFeeRate = feeRate;
        } else {
          const api = new MempoolApi(NETWORK);
          const feeTiers = await api.getFeeTiers();
          switch (feeRate) {
            case "fast":
              resolvedFeeRate = feeTiers.fast;
              break;
            case "slow":
              resolvedFeeRate = feeTiers.slow;
              break;
            case "medium":
            default:
              resolvedFeeRate = feeTiers.medium;
              break;
          }
        }

        // Get deposit service
        const depositService = getSbtcDepositService(NETWORK);

        // The signers mint only deposits within Emily's live limits; one
        // outside them is broadcast and never minted (the BTC is stuck until
        // the reclaim lock time).
        const limits = await depositService.getLimits();
        if (amount < limits.perDepositMinimum || amount > limits.perDepositCap) {
          throw new Error(
            `Deposit amount ${amount} sats is outside Emily's per-deposit limits ` +
              `(${limits.perDepositMinimum} to ${limits.perDepositCap} sats); it would not be minted.`
          );
        }

        // Reclaim public key is the Taproot internal public key (x-only, 32 bytes)
        // Convert Uint8Array to hex string
        const reclaimPublicKey = Buffer.from(account.taprootPublicKey).toString("hex");

        // Step 1: Build and sign the deposit transaction
        // Passing btcPrivateKey allows the service to sign internally using
        // the sbtc package's @scure/btc-signer (avoids version mismatch)
        const depositResult = await depositService.buildDepositTransaction(
          amount,
          account.address, // Stacks address to receive sBTC
          account.btcAddress, // Bitcoin address for UTXOs and change
          reclaimPublicKey,
          resolvedFeeRate,
          maxSignerFee,
          reclaimLockTime,
          account.btcPrivateKey, // Sign with P2WPKH key (inputs are from user's address)
          includeOrdinals
        );

        // Step 2: Broadcast signed transaction and notify Emily API
        const result = await depositService.broadcastAndNotify(
          account,
          depositResult.txHex,
          depositResult.depositScript,
          depositResult.reclaimScript,
          depositResult.vout
        );

        const depositSats = BigInt(amount);
        const btcAmount = `${depositSats / BigInt(100_000_000)}.${(depositSats % BigInt(100_000_000)).toString().padStart(8, "0")}`;

        // A Bitcoin transaction: the Stacks API cannot confirm it, so report the
        // broadcast and point to the deposit status tool (Emily tracks it).
        return createJsonResponse({
          success: true,
          txid: result.txid,
          explorerUrl: getMempoolTxUrl(result.txid, NETWORK),
          deposit: {
            amount: btcAmount + " BTC",
            amountSats: amount,
            recipient: account.address,
            bitcoinAddress: account.btcAddress,
            taprootAddress: account.taprootAddress,
            maxSignerFee: maxSignerFee + " sats",
            reclaimLockTime: reclaimLockTime + " blocks",
            feeRate: `${resolvedFeeRate} sat/vB`,
          },
          network: NETWORK,
          note: "sBTC tokens will be minted to your Stacks address after Bitcoin transaction confirms.",
          nextStep: `Track with sbtc_deposit_status using txid=${result.txid}`,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Check sBTC deposit status
  server.registerTool(
    "sbtc_deposit_status",
    {
      description: "Check the status of an sBTC deposit transaction from Emily API.",
      inputSchema: z.object({
        txid: z.string().describe("Bitcoin transaction ID of the deposit"),
        vout: z
          .number()
          .int()
          .nonnegative()
          .optional()
          .default(0)
          .describe("Output index of the deposit (default: 0)"),
      }),
    },
    async ({ txid, vout }) => {
      try {
        const depositService = getSbtcDepositService(NETWORK);
        const status = await depositService.getDepositStatus(txid, vout);

        return createJsonResponse({
          txid,
          vout,
          status,
          explorerUrl: getMempoolTxUrl(txid, NETWORK),
          network: NETWORK,
        });
      } catch (error) {
        // Handle 404 (deposit not found) gracefully
        if (error instanceof EmilyApiError && error.status === 404) {
          return createJsonResponse({
            txid,
            vout,
            status: "not_found",
            message: "Deposit not found in Emily API. It may not be indexed yet, or the transaction may not be a valid sBTC deposit.",
            explorerUrl: getMempoolTxUrl(txid, NETWORK),
            network: NETWORK,
          });
        }
        return createErrorResponse(error);
      }
    }
  );

}
