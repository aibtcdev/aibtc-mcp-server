import {
  ClarityValue,
  uintCV,
  principalCV,
  someCV,
  noneCV,
  bufferCV,
  tupleCV,
  hexToCV,
  cvToJSON,
} from "@stacks/transactions";
import { HiroApiService, getHiroApi } from "./hiro-api.js";
import { getContracts, parseContractId, type Network } from "../config/index.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";
import { sponsoredContractCall } from "../transactions/sponsor-builder.js";
import { createFungiblePostCondition } from "../transactions/post-conditions.js";
import { satsToSbtcString } from "../utils/formatting.js";
import type { FeeSetting } from "../utils/fee.js";

// ============================================================================
// Types
// ============================================================================

export interface SbtcBalance {
  balance: string;
  balanceSats: string;
  balanceBtc: string;
}

export interface SbtcPegInfo {
  totalSupply: string;
  totalSupplySats: string;
  totalSupplyBtc: string;
  pegRatio: string;
}

export interface SbtcWithdrawalRecipient {
  version: number;
  hashbytesHex: string;
}

export interface SbtcWithdrawalRequest {
  id: number;
  amountSats: string;
  maxFeeSats: string;
  sender: string;
  blockHeight: string;
  recipient: SbtcWithdrawalRecipient;
  status: "pending" | "accepted" | "rejected";
}

// ============================================================================
// sBTC Service
// ============================================================================

export class SbtcService {
  private hiro: HiroApiService;
  private contracts: ReturnType<typeof getContracts>;

  constructor(private network: Network) {
    this.hiro = getHiroApi(network);
    this.contracts = getContracts(network);
  }

  /**
   * Get sBTC balance for an address
   */
  async getBalance(address: string): Promise<SbtcBalance> {
    const sbtcContract = this.contracts.SBTC_TOKEN;
    const balance = await this.hiro.getTokenBalance(address, sbtcContract);

    // sBTC uses 8 decimals (same as Bitcoin)
    const balanceSats = balance;
    const balanceBtc = satsToSbtcString(balance);

    return {
      balance,
      balanceSats,
      balanceBtc,
    };
  }

  /**
   * Transfer sBTC to a recipient
   * @param fee Optional fee: micro-STX or a low/medium/high preset. If omitted,
   *            the node's medium estimate, clamped as an sbtc_transfer.
   */
  async transfer(
    account: Account,
    recipient: string,
    amount: bigint,
    memo?: string,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const sbtcContract = this.contracts.SBTC_TOKEN;
    const { address: contractAddress, name: contractName } = parseContractId(sbtcContract);

    const functionArgs: ClarityValue[] = [
      uintCV(amount),
      principalCV(account.address),
      principalCV(recipient),
      memo ? someCV(bufferCV(Buffer.from(memo).subarray(0, 34))) : noneCV(),
    ];

    // Add post condition: sender must send exactly `amount` of sBTC
    const postCondition = createFungiblePostCondition(
      account.address,
      sbtcContract,
      "sbtc-token",
      "eq",
      amount
    );

    const contractCallOptions = {
      contractAddress,
      contractName,
      functionName: "transfer",
      functionArgs,
      postConditions: [postCondition],
      feeType: "sbtc_transfer" as const,
      ...(fee !== undefined && { fee }),
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Get sBTC peg information
   */
  async getPegInfo(): Promise<SbtcPegInfo> {
    const sbtcContract = this.contracts.SBTC_TOKEN;
    // The supply from the token contract itself (SIP-010 get-total-supply).
    const read = await this.hiro.callReadOnlyFunction(
      sbtcContract,
      "get-total-supply",
      [],
      sbtcContract.split(".")[0]
    );
    if (!read.okay || !read.result) {
      throw new Error(`${sbtcContract}.get-total-supply failed: ${read.cause ?? "no result"}`);
    }
    const supply = cvToJSON(hexToCV(read.result));
    if (!supply.success || supply.value?.type !== "uint") {
      throw new Error(`${sbtcContract}.get-total-supply returned an unexpected value`);
    }
    const totalSupply = String(supply.value.value);
    const totalSupplySats = totalSupply;
    const totalSupplyBtc = satsToSbtcString(totalSupply);

    return {
      totalSupply,
      totalSupplySats,
      totalSupplyBtc,
      pegRatio: "1:1",
    };
  }

  /**
   * Initiate an sBTC withdrawal request (peg-out) through sbtc-withdrawal.
   * Locks (amount + maxFee) of sBTC until signer acceptance/rejection.
   */
  async initiateWithdrawal(
    account: Account,
    amount: bigint,
    maxFee: bigint,
    recipient: SbtcWithdrawalRecipient,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const withdrawalContract = this.contracts.SBTC_WITHDRAWAL;
    const { address: contractAddress, name: contractName } =
      parseContractId(withdrawalContract);

    const recipientHash = Buffer.from(recipient.hashbytesHex, "hex");
    const functionArgs: ClarityValue[] = [
      uintCV(amount),
      tupleCV({
        version: bufferCV(Buffer.from([recipient.version])),
        hashbytes: bufferCV(recipientHash),
      }),
      uintCV(maxFee),
    ];

    // sbtc-withdrawal locks amount + maxFee in sbtc-token.
    const lockAmount = amount + maxFee;
    const postCondition = createFungiblePostCondition(
      account.address,
      this.contracts.SBTC_TOKEN,
      "sbtc-token",
      "eq",
      lockAmount
    );

    const contractCallOptions = {
      contractAddress,
      contractName,
      functionName: "initiate-withdrawal-request",
      functionArgs,
      postConditions: [postCondition],
      ...(fee !== undefined && { fee }),
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Extract withdrawal request id from initiate-withdrawal transaction result.
   * Returns null if tx is still pending or result is unavailable.
   */
  /**
   * The request id a confirmed `initiate-withdrawal-request` returned as `(ok uint)`.
   * Null while the transaction is still pending; an error when it failed or returned
   * anything else.
   */
  async getWithdrawalRequestIdFromTx(txid: string): Promise<number | null> {
    const tx = await this.hiro.getTransaction(txid);
    if (tx.tx_status === "pending") {
      return null;
    }
    const repr = tx.tx_result?.repr ?? "no result";
    if (tx.tx_status !== "success" || !tx.tx_result?.hex) {
      throw new Error(`Withdrawal transaction ${txid} is ${tx.tx_status}: ${repr}`);
    }
    const decoded = cvToJSON(hexToCV(tx.tx_result.hex));
    if (!decoded.success || decoded.value?.type !== "uint") {
      throw new Error(`Withdrawal transaction ${txid} returned ${repr}, not (ok uint)`);
    }
    return Number(decoded.value.value);
  }

  /**
   * Fetch withdrawal request details from sbtc-registry.
   */
  async getWithdrawalRequest(
    requestId: number,
    senderAddress: string
  ): Promise<SbtcWithdrawalRequest | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.SBTC_REGISTRY,
      "get-withdrawal-request",
      [uintCV(requestId)],
      senderAddress
    );

    if (!result.okay || !result.result) {
      throw new Error(result.cause || "Failed to read withdrawal request");
    }

    const decoded = cvToJSON(hexToCV(result.result));
    if (decoded.value === null) {
      return null;
    }

    const value = decoded.value as {
      type: string;
      value: Record<string, { type: string; value: unknown }>;
    };
    const tuple = value.value;

    const recipientTuple = tuple.recipient?.value as
      | Record<string, { type: string; value: unknown }>
      | undefined;

    if (!recipientTuple?.version || !recipientTuple?.hashbytes) {
      throw new Error("Malformed recipient tuple in withdrawal request");
    }

    const versionHex = String(recipientTuple.version.value).replace(/^0x/, "");
    const hashHex = String(recipientTuple.hashbytes.value).replace(/^0x/, "");

    const statusValue = tuple.status?.value as
      | { type: string; value: unknown }
      | null
      | undefined;

    let status: "pending" | "accepted" | "rejected" = "pending";
    if (statusValue?.type === "bool") {
      status = statusValue.value === true ? "accepted" : "rejected";
    }

    return {
      id: requestId,
      amountSats: String(tuple.amount?.value ?? "0"),
      maxFeeSats: String(tuple["max-fee"]?.value ?? "0"),
      sender: String(tuple.sender?.value ?? ""),
      blockHeight: String(tuple["block-height"]?.value ?? "0"),
      recipient: {
        version: Number.parseInt(versionHex, 16),
        hashbytesHex: hashHex.toLowerCase(),
      },
      status,
    };
  }

}

// ============================================================================
// Helper Functions
// ============================================================================

let _sbtcServiceInstance: SbtcService | null = null;

export function getSbtcService(network: Network): SbtcService {
  if (!_sbtcServiceInstance || _sbtcServiceInstance["network"] !== network) {
    _sbtcServiceInstance = new SbtcService(network);
  }
  return _sbtcServiceInstance;
}
