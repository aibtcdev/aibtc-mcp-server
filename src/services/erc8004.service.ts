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
  boolCV,
  noneCV,
  someCV,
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
   */
  value: number | string;
  valueDecimals: number;
  wadValue: string;
  tag1: string;
  tag2: string;
  /** Present when returned by legacy contracts; omitted by reputation-registry-v2. */
  timestamp?: number;
  /** Explicit revocation flag from reputation-registry-v2 (`is-revoked`). */
  isRevoked?: boolean;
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
// Clarity JSON Unwrapping Helpers
// ============================================================================

/**
 * Decode a read-only call result, throwing when the node could not run it.
 */
function readOnlyJson(
  result: { okay: boolean; result?: string; cause?: unknown },
  context: string
): any {
  if (!result.okay || !result.result) {
    throw new Error(`${context}: ${result.cause || "read-only call failed"}`);
  }
  return cvToJSON(hexToCV(result.result));
}

/**
 * Unwrap a cvToJSON result that may be either a Clarity `(response T E)`
 * (has boolean `.success`) or a bare Clarity value (no `.success` property,
 * as returned by most ERC-8004 v2 read-only functions).
 * Throws if the value is an `(err ...)`.
 */
function unwrapResponse(data: any, context: string): any {
  if (typeof data?.success === "boolean" && !data.success) {
    throw new Error(`${context}: contract returned (err ${JSON.stringify(data.value?.value ?? data.value)})`);
  }
  return typeof data?.success === "boolean" ? data.value : data;
}

/**
 * Unwrap a cvToJSON `(optional T)` or `(response (optional T) E)`.
 * Returns the inner Clarity JSON node (e.g. `{ type, value }`), or `null` for `(none)`.
 * Throws on `(err ...)`.
 */
function unwrapOptional(data: any, context: string): any | null {
  const inner = unwrapResponse(data, context);
  if (inner === null || inner === undefined || inner.value === null || inner.value === undefined) {
    return null;
  }
  return inner.value;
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

    // Get URI (identity-registry-v2 `get-uri` returns bare `(optional (string-utf8 512))`)
    const uriResult = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-uri",
      [uintCV(agentId)],
      callerAddress
    );

    const uriContext = `Failed to read URI for agent ${agentId}`;
    const uriNode = unwrapOptional(readOnlyJson(uriResult, uriContext), uriContext);
    const uri = uriNode && typeof uriNode.value === "string" ? uriNode.value : "";

    // Get agent wallet (identity-registry-v2 `get-agent-wallet` returns bare `(optional principal)`)
    const walletResult = await this.hiro.callReadOnlyFunction(
      this.contracts.identityRegistry,
      "get-agent-wallet",
      [uintCV(agentId)],
      callerAddress
    );

    const walletContext = `Failed to read agent wallet for agent ${agentId}`;
    const walletNode = unwrapOptional(readOnlyJson(walletResult, walletContext), walletContext);
    const wallet: string | undefined =
      walletNode && typeof walletNode.value === "string" ? walletNode.value : undefined;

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

    const context = "Failed to read last agent ID";
    const unwrapped = unwrapResponse(readOnlyJson(result, context), context);
    if (unwrapped?.value === null || unwrapped?.value === undefined) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    return parseInt(String(unwrapped.value), 10);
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

    const context = `Failed to read metadata "${key}" for agent ${agentId}`;
    const node = unwrapOptional(readOnlyJson(result, context), context);
    if (!node || typeof node.value !== "string") {
      return null;
    }

    // Returns raw buffer as hex string
    return node.value;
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

    const contractCallOptions = {
      contractAddress: address,
      contractName: name,
      functionName: "set-approval-for-all",
      functionArgs: [uintCV(agentId), principalCV(operator), boolCV(approved)],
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
      functionName: "set-agent-wallet-direct",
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

    const unwrapped = unwrapResponse(
      cvToJSON(hexToCV(result.result)),
      `Failed to read reputation for agent ${agentId}`
    );
    const rep = unwrapped?.value;
    if (!rep || rep.count === undefined || rep["summary-value"] === undefined) {
      throw new Error(
        `Failed to parse reputation response for agent ${agentId}`
      );
    }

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

    const context = `Failed to read feedback count for agent ${agentId}`;
    const unwrapped = unwrapResponse(readOnlyJson(result, context), context);
    if (unwrapped?.value === undefined || unwrapped.value === null) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    return parseInt(String(unwrapped.value), 10);
  }

  /**
   * Get a specific feedback entry from reputation-registry-v2.
   *
   * On v2 contracts, `read-feedback(agent-id, client, index)` is keyed by
   * `(agent-id, client, index)` (1-based per-client index). When `client` is
   * provided, calls `read-feedback` directly. When omitted, falls back to
   * scanning `read-all-feedback` for a matching index.
   */
  async getFeedback(
    agentId: number,
    index: number,
    callerAddress: string,
    client?: string
  ): Promise<FeedbackEntry | null> {
    if (client) {
      const result = await this.hiro.callReadOnlyFunction(
        this.contracts.reputationRegistry,
        "read-feedback",
        [uintCV(agentId), principalCV(client), uintCV(index)],
        callerAddress
      );

      const context = `Failed to read feedback ${index} from ${client} for agent ${agentId}`;
      const node = unwrapOptional(readOnlyJson(result, context), context);
      const fb = node?.value;
      if (!fb) {
        return null;
      }

      return {
        client,
        value: parseInt(fb.value.value, 10),
        valueDecimals: parseInt(fb["value-decimals"].value, 10),
        wadValue: fb["wad-value"].value,
        tag1: fb.tag1.value,
        tag2: fb.tag2.value,
        isRevoked: Boolean(fb["is-revoked"]?.value),
      };
    }

    // Backwards-compatible fallback when caller only supplies (agentId, index)
    const matches: Array<FeedbackEntry & { index: number; revoked: boolean }> = [];
    let cursor: number | undefined;
    const MAX_PAGES = 20;
    let exhausted = false;
    for (let pageCount = 0; pageCount < MAX_PAGES; pageCount++) {
      const page = await this.readAllFeedback(
        agentId,
        callerAddress,
        undefined,
        undefined,
        true,
        cursor
      );
      for (const entry of page.entries) {
        if (entry.index === index) {
          matches.push(entry);
        }
      }
      if (page.nextCursor === undefined) {
        exhausted = true;
        break;
      }
      cursor = page.nextCursor;
    }
    if (!exhausted) {
      throw new Error(
        `Agent ${agentId} has more than ${MAX_PAGES} pages of feedback; pass the client Stacks address to read index ${index} directly.`
      );
    }

    if (matches.length === 0) {
      return null;
    }
    if (matches.length > 1) {
      const clients = matches.map((m) => m.client).join(", ");
      throw new Error(
        `Multiple clients have feedback at index ${index} for agent ${agentId} (${clients}). ` +
          "Pass the client Stacks address to read a specific entry."
      );
    }

    const match = matches[0];
    return {
      client: match.client,
      value: match.value,
      valueDecimals: match.valueDecimals,
      wadValue: match.wadValue,
      tag1: match.tag1,
      tag2: match.tag2,
      isRevoked: match.revoked,
    };
  }

  /**
   * Read all feedback for an agent with optional tag filtering and on-chain pagination
   * via `read-all-feedback(agent-id, opt-tag1, opt-tag2, include-revoked, opt-cursor)`.
   */
  async readAllFeedback(
    agentId: number,
    callerAddress: string,
    tag1?: string,
    tag2?: string,
    includeRevoked = false,
    cursor?: number
  ): Promise<FeedbackPage> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "read-all-feedback",
      [
        uintCV(agentId),
        tag1 ? someCV(stringUtf8CV(tag1)) : noneCV(),
        tag2 ? someCV(stringUtf8CV(tag2)) : noneCV(),
        boolCV(includeRevoked),
        cursor !== undefined && cursor > 0 ? someCV(uintCV(cursor)) : noneCV(),
      ],
      callerAddress
    );

    if (!result.okay || !result.result) {
      throw new Error(
        `Failed to read feedback for agent ${agentId}: ${(result as any).cause || "read-only call failed"}`
      );
    }

    const context = `Failed to read feedback for agent ${agentId}`;
    const unwrapped = unwrapResponse(cvToJSON(hexToCV(result.result)), context);
    const tuple = unwrapped?.value;
    if (!tuple || !Array.isArray(tuple.items?.value)) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    const rawItems: any[] = tuple.items.value;
    const entries: Array<FeedbackEntry & { index: number; revoked: boolean }> = rawItems.map(
      (item: any) => {
        const fb = item.value;
        const revoked = Boolean(fb["is-revoked"]?.value);
        return {
          client: fb.client.value,
          index: parseInt(fb.index.value, 10),
          value: parseInt(fb.value.value, 10),
          valueDecimals: parseInt(fb["value-decimals"].value, 10),
          wadValue: fb["wad-value"].value,
          tag1: fb.tag1.value,
          tag2: fb.tag2.value,
          isRevoked: revoked,
          revoked,
        };
      }
    );

    const nextCursorNode = unwrapOptional(tuple.cursor, context);
    const nextCursor =
      nextCursorNode && nextCursorNode.value !== undefined && nextCursorNode.value !== null
        ? parseInt(String(nextCursorNode.value), 10)
        : undefined;

    return { entries, nextCursor };
  }

  /**
   * Get list of clients who gave feedback to an agent (paginated)
   * via `get-clients(agent-id, opt-cursor)`.
   */
  async getClients(
    agentId: number,
    callerAddress: string,
    cursor?: number
  ): Promise<ClientPage> {
    const result = await this.hiro.callReadOnlyFunction(
      this.contracts.reputationRegistry,
      "get-clients",
      [
        uintCV(agentId),
        cursor !== undefined && cursor > 0 ? someCV(uintCV(cursor)) : noneCV(),
      ],
      callerAddress
    );

    const context = `Failed to read clients for agent ${agentId}`;
    const unwrapped = unwrapResponse(readOnlyJson(result, context), context);
    const val = unwrapped?.value;
    if (!val || !Array.isArray(val.clients?.value)) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    const clients: string[] = val.clients.value.map((c: { value: string }) => c.value);

    const nextCursorNode = unwrapOptional(val.cursor, context);
    const nextCursor =
      nextCursorNode && nextCursorNode.value !== undefined && nextCursorNode.value !== null
        ? parseInt(String(nextCursorNode.value), 10)
        : undefined;

    return { clients, nextCursor };
  }

  /**
   * Get the approved feedback limit for a specific client.
   *
   * On reputation-registry-v2, `get-approved-limit` returns a bare `uint`
   * (0 when the client has no approval). Throws on network/RPC errors.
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

    const context = `Failed to read approved limit for agent ${agentId} / client ${client}`;
    const unwrapped = unwrapResponse(readOnlyJson(result, context), context);
    if (unwrapped?.value === null || unwrapped?.value === undefined) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    return parseInt(String(unwrapped.value), 10);
  }

  /**
   * Get the last feedback index submitted by a specific client for an agent.
   *
   * On reputation-registry-v2, `get-last-index` returns a bare `uint`
   * (0 when the client has not submitted feedback). Throws on network/RPC errors.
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

    const context = `Failed to read last index for agent ${agentId} / client ${client}`;
    const unwrapped = unwrapResponse(readOnlyJson(result, context), context);
    if (unwrapped?.value === null || unwrapped?.value === undefined) {
      throw new Error(`${context}: unexpected response ${JSON.stringify(unwrapped)}`);
    }

    return parseInt(String(unwrapped.value), 10);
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

    const context = "Failed to read validation status";
    const node = unwrapOptional(readOnlyJson(result, context), context);
    const vs = node?.value;
    if (!vs) {
      return null;
    }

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

    const unwrapped = unwrapResponse(
      cvToJSON(hexToCV(result.result)),
      `Failed to read validation summary for agent ${agentId}`
    );
    const summary = unwrapped?.value;
    if (!summary || summary.count === undefined || summary["avg-response"] === undefined) {
      throw new Error(
        `Failed to parse validation summary for agent ${agentId}`
      );
    }

    return {
      count: parseInt(summary.count.value, 10),
      avgResponse: parseInt(summary["avg-response"].value, 10),
    };
  }
}
