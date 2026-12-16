import { confirmedTxResponse } from "../services/tx-outcome.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PostConditionMode, PostCondition } from "@stacks/transactions";
import { getAccount, NETWORK } from "../services/x402.service.js";
import { callContract, deployContract, type TransferResult } from "../transactions/builder.js";
import { sponsoredContractCall, sponsoredContractDeploy, sponsorReport } from "../transactions/sponsor-builder.js";
import { parseArgToClarityValue } from "../transactions/clarity-values.js";
import { getHiroApi, getTransactionStatus } from "../services/hiro-api.js";
import { getExplorerTxUrl } from "../config/networks.js";
import { createJsonResponse, createErrorResponse, resolveFeeSetting } from "../utils/index.js";
import { sponsoredSchema } from "./schemas.js";
import {
  createStxPostCondition,
  createContractStxPostCondition,
  createFungiblePostCondition,
  createContractFungiblePostCondition,
  createNftSendPostCondition,
  createNftNotSendPostCondition,
} from "../transactions/post-conditions.js";
import { stacksAddressSchema } from "../utils/stacks-address.js";

/**
 * Parse a post condition descriptor from JSON to a PostCondition object
 */
function parsePostCondition(pc: unknown): PostCondition {
  if (typeof pc !== "object" || pc === null) {
    throw new Error("Post condition must be an object");
  }

  const condition = pc as Record<string, unknown>;
  const { type, principal, conditionCode, amount, asset, assetName, tokenId, notSend } = condition;

  if (typeof principal !== "string") {
    throw new Error("Post condition 'principal' must be a string");
  }

  const validConditionCodes = ["eq", "gt", "gte", "lt", "lte"];

  if (type === "stx") {
    if (typeof amount !== "string" && typeof amount !== "number") {
      throw new Error("STX post condition 'amount' must be a string or number");
    }
    if (typeof conditionCode !== "string" || !validConditionCodes.includes(conditionCode)) {
      throw new Error(`STX post condition 'conditionCode' must be one of: ${validConditionCodes.join(", ")}`);
    }
    const amountBigInt = BigInt(amount);
    const code = conditionCode as "eq" | "gt" | "gte" | "lt" | "lte";

    // Check if principal is a contract (contains a dot)
    if (principal.includes(".")) {
      return createContractStxPostCondition(principal, code, amountBigInt);
    }
    return createStxPostCondition(principal, code, amountBigInt);
  }

  if (type === "ft") {
    if (typeof asset !== "string") {
      throw new Error("FT post condition 'asset' must be a string (contract ID)");
    }
    if (typeof assetName !== "string") {
      throw new Error("FT post condition 'assetName' must be a string (token name)");
    }
    if (typeof amount !== "string" && typeof amount !== "number") {
      throw new Error("FT post condition 'amount' must be a string or number");
    }
    if (typeof conditionCode !== "string" || !validConditionCodes.includes(conditionCode)) {
      throw new Error(`FT post condition 'conditionCode' must be one of: ${validConditionCodes.join(", ")}`);
    }
    const amountBigInt = BigInt(amount);
    const code = conditionCode as "eq" | "gt" | "gte" | "lt" | "lte";

    // Check if principal is a contract (contains a dot)
    if (principal.includes(".")) {
      return createContractFungiblePostCondition(principal, asset, assetName, code, amountBigInt);
    }
    return createFungiblePostCondition(principal, asset, assetName, code, amountBigInt);
  }

  if (type === "nft") {
    if (typeof asset !== "string") {
      throw new Error("NFT post condition 'asset' must be a string (contract ID)");
    }
    if (typeof assetName !== "string") {
      throw new Error("NFT post condition 'assetName' must be a string (NFT name)");
    }
    if (typeof tokenId !== "string" && typeof tokenId !== "number") {
      throw new Error("NFT post condition 'tokenId' must be a string or number");
    }
    let tokenIdBigInt: bigint;
    try {
      tokenIdBigInt = BigInt(tokenId);
    } catch {
      throw new Error(`NFT post condition 'tokenId' must be a valid integer, got: ${tokenId}`);
    }

    if (notSend === true) {
      return createNftNotSendPostCondition(principal, asset, assetName, tokenIdBigInt);
    }
    return createNftSendPostCondition(principal, asset, assetName, tokenIdBigInt);
  }

  throw new Error(`Invalid post condition type: ${type}. Must be 'stx', 'ft', or 'nft'.`);
}

export function registerContractTools(server: McpServer): void {
  // Call contract
  server.registerTool(
    "call_contract",
    {
      description: `Call a function on a Stacks smart contract. Signs and broadcasts the transaction.

For typed arguments, use objects like {type: 'uint', value: 100} or {type: 'principal', value: 'SP...'}

Post conditions constrain what assets the transaction can move. Each condition is an object:
- STX: {type: 'stx', principal: 'SP...', conditionCode: 'eq'|'gt'|'gte'|'lt'|'lte', amount: '1000000'}
- FT: {type: 'ft', principal: 'SP...', asset: 'SP...contract', assetName: 'token-name', conditionCode: 'eq', amount: '1000'}
- NFT: {type: 'nft', principal: 'SP...', asset: 'SP...contract', assetName: 'nft-name', tokenId: '1', notSend?: boolean}

Spending limit: STX and sBTC leaving this wallet are metered against the wallet's spending cap. In 'deny' mode that is read from eq/lt/lte post conditions on this wallet ('gt'/'gte' on this wallet's own STX or sBTC are refused: they set no upper bound). In 'allow' mode, set maxStxSpend / maxSbtcSpend: they are added as on-chain post conditions on this wallet and metered.`,
      inputSchema: z.object({
        contractAddress: stacksAddressSchema.describe("The contract deployer's address (e.g., SP2...)"),
        contractName: z.string().describe("The contract name (e.g., 'my-token')"),
        functionName: z.string().describe("The function to call (e.g., 'transfer')"),
        functionArgs: z
          .array(z.unknown())
          .default([])
          .describe("Function arguments. For explicit types: {type: 'uint'|'int'|'principal'|..., value: ...}"),
        postConditionMode: z
          .enum(["allow", "deny"])
          .default("deny")
          .describe("'deny' (default): Blocks unexpected transfers. 'allow': Permits transfers not covered by a post condition, except this wallet's STX/sBTC, which maxStxSpend/maxSbtcSpend bound."),
        maxStxSpend: z
          .string()
          .regex(/^\d+$/)
          .default("0")
          .describe("'allow' mode only: most micro-STX this call may take from this wallet (on-chain post condition, metered). Default 0."),
        maxSbtcSpend: z
          .string()
          .regex(/^\d+$/)
          .default("0")
          .describe("'allow' mode only: most sBTC sats this call may take from this wallet (on-chain post condition, metered). Default 0."),
        postConditions: z
          .array(z.unknown())
          .optional()
          .describe("Optional post conditions to constrain asset movements. See description for format."),
        fee: z
          .string()
          .optional()
          .describe("Optional fee: 'low' | 'medium' | 'high' preset or micro-STX amount. Clamped to 50,000 uSTX max for contract calls. If omitted, the fee is sized to this call from the node's estimate for its payload (a light call costs a few hundred uSTX); 'low'/'medium'/'high' pick the node's 5th/50th/95th percentile estimate for this call (use 'high' when the network is busy). Ignored when sponsored=true."),
        sponsored: sponsoredSchema,
      }),
    },
    async ({ contractAddress, contractName, functionName, functionArgs, postConditionMode, maxStxSpend, maxSbtcSpend, postConditions, fee, sponsored }) => {
      try {
        const account = await getAccount();
        const clarityArgs = functionArgs.map(parseArgToClarityValue);

        // Parse post conditions if provided
        const parsedPostConditions = postConditions
          ? postConditions.map(parsePostCondition)
          : undefined;

        const contractCallOptions = {
          contractAddress,
          contractName,
          functionName,
          functionArgs: clarityArgs,
          postConditionMode:
            postConditionMode === "allow" ? PostConditionMode.Allow : PostConditionMode.Deny,
          ...(parsedPostConditions && { postConditions: parsedPostConditions }),
          ...(postConditionMode === "allow" && {
            callerSpendCaps: { ustx: BigInt(maxStxSpend), sats: BigInt(maxSbtcSpend) },
          }),
        };

        let result: TransferResult;
        if (sponsored) {
          // Sponsored: relay pays gas fees, so fee parameter is ignored
          result = await sponsoredContractCall(account, contractCallOptions, NETWORK);
        } else {
          // resolveFee applies clamps; if fee is undefined the builder will auto-resolve medium.
          const resolvedFee = await resolveFeeSetting(fee, NETWORK, "contract_call");
          result = await callContract(account, {
            ...contractCallOptions,
            ...(resolvedFee !== undefined && { fee: resolvedFee }),
          });
        }

        return await confirmedTxResponse(result.txid, {
          contract: `${contractAddress}.${contractName}`,
          function: functionName,
          args: functionArgs,
          network: NETWORK,
          ...sponsorReport(sponsored, result),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Deploy contract
  server.registerTool(
    "deploy_contract",
    {
      description: "Deploy a Clarity smart contract to the Stacks blockchain.",
      inputSchema: z.object({
        contractName: z.string().describe("Unique name for the contract (lowercase, hyphens allowed)"),
        codeBody: z.string().describe("The complete Clarity source code"),
        fee: z
          .string()
          .optional()
          .describe("Optional fee: 'low' | 'medium' | 'high' preset or micro-STX amount. Clamped to 50,000 uSTX max for deployments. If omitted, the fee is sized from the node's estimate for the deploy payload (deploys are priced high by the node and usually hit the cap). Ignored when sponsored=true."),
        sponsored: sponsoredSchema,
      }),
    },
    async ({ contractName, codeBody, fee, sponsored }) => {
      try {
        const account = await getAccount();

        let result: TransferResult;
        if (sponsored) {
          // Sponsored: relay pays gas fees, so fee parameter is ignored
          result = await sponsoredContractDeploy(account, { contractName, codeBody }, NETWORK);
        } else {
          const resolvedFee = await resolveFeeSetting(fee, NETWORK, "smart_contract");
          result = await deployContract(account, {
            contractName,
            codeBody,
            ...(resolvedFee !== undefined && { fee: resolvedFee }),
          });
        }

        return await confirmedTxResponse(result.txid, {
          contractId: `${account.address}.${contractName}`,
          network: NETWORK,
          ...sponsorReport(sponsored, result),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Get transaction status
  server.registerTool(
    "get_transaction_status",
    {
      description: "Check the status of a Stacks transaction by its txid.",
      inputSchema: z.object({
        txid: z.string().describe("The transaction ID (64 character hex string)"),
      }),
    },
    async ({ txid }) => {
      try {
        const status = await getTransactionStatus(txid, NETWORK);

        return createJsonResponse({
          txid,
          ...status,
          ...(status.status === "not_found"
            ? {
                note:
                  "The Stacks API has no record of this txid (not mined, not in its mempool). " +
                  "A transaction broadcast seconds ago may not be indexed yet; otherwise the txid is wrong or the transaction was never accepted.",
              }
            : {}),
          network: NETWORK,
          explorerUrl: getExplorerTxUrl(txid, NETWORK),
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Call read-only function
  server.registerTool(
    "call_read_only_function",
    {
      description: "Call a read-only function on a smart contract (no signing required).",
      inputSchema: z.object({
        contractId: z.string().describe("Contract ID in format: address.contract-name"),
        functionName: z.string().describe("The read-only function to call"),
        functionArgs: z
          .array(z.unknown())
          .default([])
          .describe("Function arguments. For explicit types: {type: 'uint'|'int'|'principal'|..., value: ...}"),
        senderAddress: stacksAddressSchema.optional().describe("Optional sender address for the call"),
      }),
    },
    async ({ contractId, functionName, functionArgs, senderAddress }) => {
      try {
        const hiro = getHiroApi(NETWORK);
        const clarityArgs = functionArgs.map(parseArgToClarityValue);
        const sender = senderAddress || contractId.split(".")[0];

        const result = await hiro.callReadOnlyFunction(contractId, functionName, clarityArgs, sender);
        if (!result.okay) {
          // The node's own reason (e.g. an unknown function or a runtime error).
          throw new Error(`${contractId}.${functionName} failed: ${result.cause ?? "the node gave no cause"}`);
        }

        return createJsonResponse({
          contractId,
          function: functionName,
          result: result.result,
          okay: result.okay,
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
