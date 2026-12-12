/**
 * ERC-8004 Service
 *
 * Service for interacting with ERC-8004 identity, reputation, and validation contracts.
 * Deployed on mainnet and testnet with identical interfaces.
 */

import {
  ClarityValue,
  uintCV,
  intCV,
  stringUtf8CV,
  bufferCV,
  principalCV,
  listCV,
  tupleCV,
  cvToJSON,
  hexToCV,
} from "@stacks/transactions";
import { HiroApiService, getHiroApi } from "./hiro-api.js";
import { getErc8004Contracts, parseContractId, type Network } from "../config/index.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";
import { sponsoredContractCall } from "../transactions/sponsor-builder.js";
import type { FeeSetting } from "../utils/fee.js";

// ============================================================================
// Types
// ============================================================================

export interface IdentityInfo {
  agentId: number;
  owner: string;
  uri: string;
  wallet?: string;
}

export interface ReputationSummary {
  agentId: number;
  totalFeedback: number;
  summaryValue: string;
  summaryValueDecimals: number;
}

export interface FeedbackEntry {
  client: string;
  /**
   * Raw feedback value as returned by the contract (integer, may be string from JSON parse).
   * A value of 0 / "0" signals revocation — the contract zeros out a revoked entry rather
   * than removing it, so callers should treat value === 0 as "revoked".
   */
  value: number | string;
  valueDecimals: number;
  wadValue: string;
  tag1: string;
  tag2: string;
  timestamp: number;
}

export interface FeedbackPage {
  entries: Array<FeedbackEntry & { index: number; revoked: boolean }>;
  nextCursor?: number;
}

export interface ClientPage {
  clients: string[];
  nextCursor?: number;
}

export interface ValidationStatus {
  validator: string;
  agentId: number;
  response: number;
  responseHash: string;
  tag: string;
  lastUpdate: number;
  hasResponse: boolean;
}

export interface ValidationSummary {
  count: number;
  avgResponse: number;
}

// ============================================================================
// ERC8004 Service
// ============================================================================

export class Erc8004Service {
  private hiro: HiroApiService;
  private contracts: ReturnType<typeof getErc8004Contracts>;

  constructor(private network: Network) {
    this.hiro = getHiroApi(network);
    this.contracts = getErc8004Contracts(network);
  }

  // ==========================================================================
  // Identity Registry
  // ==========================================================================

  /**
   * Register a new agent identity
   */
  async registerIdentity(
    account: Account,
    uri?: string,
    metadata?: Array<{ key: string; value: Buffer }>,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    let functionName: string;
    let functionArgs: ClarityValue[];

    if (metadata && metadata.length > 0) {
      // Use register-full with metadata
      functionName = "register-full";
      functionArgs = [
        stringUtf8CV(uri || ""),
        listCV(
          metadata.map((m) =>
            tupleCV({
              key: stringUtf8CV(m.key),
              value: bufferCV(m.value),
            })
          )
        ),
      ];
    } else if (uri) {
      // Use register-with-uri
      functionName = "register-with-uri";
      functionArgs = [stringUtf8CV(uri)];
    } else {
      // Use basic register
      functionName = "register";
      functionArgs = [];
    }

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName,
      functionArgs,
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Get agent identity information
   */
  async getIdentity(agentId: number, callerAddress: string): Promise<IdentityInfo | null> {
    // Get owner
    const ownerResult = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-owner",
      [uintCV(agentId)],
      callerAddress
    );

    if (!ownerResult.okay || !ownerResult.result) {
      throw new Error(
        `Failed to read identity for agent ${agentId}: ${(ownerResult as any).cause || "read-only call failed"}`
      );
    }

    const ownerData = cvToJSON(hexToCV(ownerResult.result));
    if (!ownerData.success || ownerData.value.value === null) {
      return null; // Contract returned (none) — agent not found
    }

    const owner = ownerData.value.value.value;

    // Get URI
    const uriResult = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-uri",
      [uintCV(agentId)],
      callerAddress
    );

    let uri = "";
    if (uriResult.okay && uriResult.result) {
      const uriData = cvToJSON(hexToCV(uriResult.result));
      if (uriData.success && uriData.value.value !== null) {
        uri = uriData.value.value.value;
      }
    }

    // Get agent wallet
    const walletResult = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-agent-wallet",
      [uintCV(agentId)],
      callerAddress
    );

    let wallet: string | undefined;
    if (walletResult.okay && walletResult.result) {
      const walletData = cvToJSON(hexToCV(walletResult.result));
      if (walletData.success && walletData.value.value !== null) {
        wallet = walletData.value.value.value;
      }
    }

    return {
      agentId,
      owner,
      uri,
      wallet,
    };
  }

  /**
   * Get the last (most recently minted) agent ID
   */
  async getLastId(callerAddress: string): Promise<number | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-last-token-id",
      [],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null;
    }

    return parseInt(data.value.value, 10);
  }

  /**
   * Get a single metadata value by key
   */
  async getMetadata(agentId: number, key: string, callerAddress: string): Promise<string | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-metadata",
      [uintCV(agentId), stringUtf8CV(key)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null;
    }

    // Returns raw buffer as hex string
    return data.value.value.value;
  }

  /**
   * Update identity URI
   */
  async updateIdentityUri(
    account: Account,
    agentId: number,
    newUri: string,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "set-agent-uri",
      functionArgs: [uintCV(agentId), stringUtf8CV(newUri)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Set a single metadata key-value pair
   */
  async setMetadata(
    account: Account,
    agentId: number,
    key: string,
    value: Buffer,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "set-metadata",
      functionArgs: [uintCV(agentId), stringUtf8CV(key), bufferCV(value)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Approve or revoke an operator for an agent identity
   */
  async setApproval(
    account: Account,
    agentId: number,
    operator: string,
    approved: boolean,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const functionName = approved ? "set-approval-for" : "revoke-approval-for";
    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName,
      functionArgs: [uintCV(agentId), principalCV(operator)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Link active Stacks address to agent identity
   */
  async setWallet(
    account: Account,
    agentId: number,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "set-agent-wallet",
      functionArgs: [uintCV(agentId)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Remove agent wallet association
   */
  async unsetWallet(
    account: Account,
    agentId: number,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "unset-agent-wallet",
      functionArgs: [uintCV(agentId)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Transfer identity NFT to a new owner
   */
  async transferIdentity(
    account: Account,
    agentId: number,
    recipient: string,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.identityRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "transfer",
      functionArgs: [uintCV(agentId), principalCV(account.address), principalCV(recipient)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  // ==========================================================================
  // Reputation Registry
  // ==========================================================================

  /**
   * Give feedback for an agent
   */
  async giveFeedback(
    account: Account,
    agentId: number,
    value: number,
    valueDecimals: number,
    tag1?: string,
    tag2?: string,
    endpoint?: string,
    feedbackUri?: string,
    feedbackHash?: Buffer,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.reputationRegistry);

    const functionArgs = [
      uintCV(agentId),
      intCV(value),
      uintCV(valueDecimals),
      stringUtf8CV(tag1 || ""),
      stringUtf8CV(tag2 || ""),
      stringUtf8CV(endpoint || ""),
      stringUtf8CV(feedbackUri || ""),
      bufferCV(feedbackHash || Buffer.alloc(32)),
    ];

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "give-feedback",
      functionArgs,
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Get aggregated reputation for an agent
   */
  async getReputation(agentId: number, callerAddress: string): Promise<ReputationSummary> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-summary",
      [uintCV(agentId)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      throw new Error(
        `Failed to read reputation for agent ${agentId}: ${result.cause || "unknown error"}`
      );
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success) {
      throw new Error(
        `Failed to parse reputation response for agent ${agentId}`
      );
    }

    const rep = data.value.value;
    return {
      agentId,
      totalFeedback: parseInt(rep.count.value, 10),
      summaryValue: rep["summary-value"].value,
      summaryValueDecimals: parseInt(rep["summary-value-decimals"].value, 10),
    };
  }

  /**
   * Get total feedback count for an agent
   */
  async getFeedbackCount(agentId: number, callerAddress: string): Promise<number> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-agent-feedback-count",
      [uintCV(agentId)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return 0;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success) {
      return 0;
    }

    return parseInt(data.value.value, 10);
  }

  /**
   * Get specific feedback entry by index
   */
  async getFeedback(
    agentId: number,
    index: number,
    callerAddress: string
  ): Promise<FeedbackEntry | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-feedback-at-index",
      [uintCV(agentId), uintCV(index)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null;
    }

    const fb = data.value.value.value;
    return {
      client: fb.client.value,
      value: parseInt(fb.value.value, 10),
      valueDecimals: parseInt(fb["value-decimals"].value, 10),
      wadValue: fb["wad-value"].value,
      tag1: fb.tag1.value,
      tag2: fb.tag2.value,
      timestamp: parseInt(fb.timestamp.value, 10),
    };
  }

  /**
   * Read all feedback for an agent with optional tag filtering and pagination.
   *
   * NOTE: This method issues one RPC call per feedback entry (N+1 pattern).
   * For agents with large feedback sets this can be slow. Use the cursor/pagination
   * parameters to limit the number of entries fetched per call.
   */
  async readAllFeedback(
    agentId: number,
    callerAddress: string,
    tag1?: string,
    tag2?: string,
    includeRevoked = false,
    cursor = 0
  ): Promise<FeedbackPage> {
    const count = await this.getFeedbackCount(agentId, callerAddress);
    if (count === 0) {
      return { entries: [] };
    }

    const PAGE_SIZE = 20;
    const entries: Array<FeedbackEntry & { index: number; revoked: boolean }> = [];

    let i = cursor;
    for (; i < count && entries.length < PAGE_SIZE; i++) {
      const fb = await this.getFeedback(agentId, i, callerAddress);
      if (!fb) continue;

      // Revocation is signaled by value === 0 (zeroed-out feedback entry).
      // The contract does not delete revoked entries; it sets their value to zero.
      const revoked = fb.value === "0" || fb.value === 0 || BigInt(fb.value ?? 0) === 0n;
      if (!includeRevoked && revoked) continue;

      if (tag1 && fb.tag1 !== tag1) continue;
      if (tag2 && fb.tag2 !== tag2) continue;

      entries.push({ ...fb, index: i, revoked });
    }

    return {
      entries,
      nextCursor: i < count ? i : undefined,
    };
  }

  /**
   * Get list of clients who gave feedback to an agent (paginated)
   */
  async getClients(
    agentId: number,
    callerAddress: string,
    cursor = 0
  ): Promise<ClientPage> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-agent-clients",
      [uintCV(agentId), uintCV(cursor)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return { clients: [] };
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success) {
      return { clients: [] };
    }

    const val = data.value.value;
    const clients: string[] = Array.isArray(val?.clients?.value)
      ? val.clients.value.map((c: { value: string }) => c.value)
      : [];
    const nextCursor =
      val?.["next-cursor"]?.value !== undefined && val["next-cursor"].value !== null
        ? parseInt(val["next-cursor"].value, 10)
        : undefined;

    return { clients, nextCursor };
  }

  /**
   * Get the approved feedback limit for a specific client.
   *
   * Returns `null` when the client has no approval record (contract returned none/not-okay).
   * Throws on network/RPC errors so callers can distinguish "not approved" from "call failed".
   */
  async getApprovedLimit(
    agentId: number,
    client: string,
    callerAddress: string
  ): Promise<number | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-approved-limit",
      [uintCV(agentId), principalCV(client)],
      callerAddress
    );

    if (!result.okay) {
      throw new Error(
        `Failed to read approved limit for agent ${agentId} / client ${client}: ${(result as any).cause || "read-only call failed"}`
      );
    }

    if (!result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null; // Contract returned (none) — no approval record
    }

    return parseInt(data.value.value, 10);
  }

  /**
   * Get the last feedback index submitted by a specific client for an agent.
   *
   * Returns `null` when the client has no feedback record (contract returned none/not-okay).
   * Throws on network/RPC errors so callers can distinguish "no record" from "call failed".
   */
  async getLastIndex(
    agentId: number,
    client: string,
    callerAddress: string
  ): Promise<number | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-last-index",
      [uintCV(agentId), principalCV(client)],
      callerAddress
    );

    if (!result.okay) {
      throw new Error(
        `Failed to read last index for agent ${agentId} / client ${client}: ${(result as any).cause || "read-only call failed"}`
      );
    }

    if (!result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null; // Contract returned (none) — no feedback record
    }

    return parseInt(data.value.value, 10);
  }

  /**
   * Revoke a previously submitted feedback entry
   */
  async revokeFeedback(
    account: Account,
    agentId: number,
    index: number,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.reputationRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "revoke-feedback",
      functionArgs: [uintCV(agentId), uintCV(index)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Append a response to received feedback
   */
  async appendResponse(
    account: Account,
    agentId: number,
    client: string,
    index: number,
    responseUri: string,
    responseHash: Buffer,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.reputationRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "append-response",
      functionArgs: [
        uintCV(agentId),
        principalCV(client),
        uintCV(index),
        stringUtf8CV(responseUri),
        bufferCV(responseHash),
      ],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Approve a client with an index limit
   */
  async approveClient(
    account: Account,
    agentId: number,
    client: string,
    indexLimit: number,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.reputationRegistry);

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "approve-client",
      functionArgs: [uintCV(agentId), principalCV(client), uintCV(indexLimit)],
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  // ==========================================================================
  // Validation Registry
  // ==========================================================================

  /**
   * Request validation from a validator
   */
  async requestValidation(
    account: Account,
    validator: string,
    agentId: number,
    requestUri: string,
    requestHash: Buffer,
    fee?: FeeSetting,
    sponsored?: boolean
  ): Promise<TransferResult> {
    const { address, name } = parseContractId(this.contracts.validationRegistry);

    const functionArgs = [
      principalCV(validator),
      uintCV(agentId),
      stringUtf8CV(requestUri),
      bufferCV(requestHash),
    ];

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "validation-request",
      functionArgs,
      fee,
    };

    if (sponsored) {
      return sponsoredContractCall(account, contractCallOptions, this.network);
    }

    return callContract(account, contractCallOptions);
  }

  /**
   * Get validation status for a request
   */
  async getValidationStatus(
    requestHash: Buffer,
    callerAddress: string
  ): Promise<ValidationStatus | null> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.validationRegistry,
      "get-validation-status",
      [bufferCV(requestHash)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      return null;
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success || data.value.value === null) {
      return null;
    }

    const vs = data.value.value.value;
    return {
      validator: vs.validator.value,
      agentId: parseInt(vs["agent-id"].value, 10),
      response: parseInt(vs.response.value, 10),
      responseHash: vs["response-hash"].value,
      tag: vs.tag.value,
      lastUpdate: parseInt(vs["last-update"].value, 10),
      hasResponse: vs["has-response"].value,
    };
  }

  /**
   * Get validation summary for an agent
   */
  async getValidationSummary(
    agentId: number,
    callerAddress: string
  ): Promise<ValidationSummary> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.validationRegistry,
      "get-summary",
      [uintCV(agentId)],
      callerAddress
    );

    if (!result.okay || !result.result) {
      throw new Error(
        `Failed to read validation summary for agent ${agentId}: ${(result as any).cause || "read-only call failed"}`
      );
    }

    const data = cvToJSON(hexToCV(result.result));
    if (!data.success) {
      throw new Error(
        `Failed to parse validation summary for agent ${agentId}`
      );
    }

    const summary = data.value.value;
    return {
      count: parseInt(summary.count.value, 10),
      avgResponse: parseInt(summary["avg-response"].value, 10),
    };
  }
}
