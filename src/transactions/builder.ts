import {
  makeSTXTokenTransfer,
  makeContractCall,
  makeContractDeploy,
  makeUnsignedSTXTokenTransfer,
  makeUnsignedContractCall,
  makeUnsignedContractDeploy,
  privateKeyToPublic,
  broadcastTransaction,
  ClarityValue,
  PostConditionMode,
  PostCondition,
  type StacksTransactionWire,
} from "@stacks/transactions";
import { hexToBytes } from "@stacks/common";
import { getStacksNetwork, getApiBaseUrl, type Network } from "../config/networks.js";
import { getHiroApi } from "../services/hiro-api.js";
import { estimateFeeForTransaction, type FeeSetting } from "../utils/fee.js";
import {
  getSpendLimiter,
  planContractCallSpends,
  type CallerSpendCaps,
  type SpendUnit,
} from "../services/spend-limiter.js";
import { getContracts } from "../config/contracts.js";
import type { WalletAddresses } from "../utils/storage.js";
import {
  getTrackedNonce,
  recordNonceUsed,
  resetTrackedNonce,
  reconcileWithChain,
} from "../services/nonce-tracker.js";

/**
 * Resolve the fee a builder pays. An exact amount is used as given. A preset,
 * or no fee at all (`medium`), is priced from the node's estimate for this
 * transaction. The spend limiter books the fee ahead of signing, so the price
 * comes from an unsigned draft (nonce 0, fee 0, no network calls, nothing
 * signed) rather than from the final transaction.
 */
async function resolveBuilderFee(
  fee: FeeSetting | undefined,
  buildDraft: (nonce: bigint, fee: bigint) => Promise<StacksTransactionWire>,
  network: Network,
  txType: "token_transfer" | "contract_call" | "sbtc_transfer" | "smart_contract"
): Promise<bigint> {
  if (typeof fee === "bigint") return fee;
  return estimateFeeForTransaction(await buildDraft(0n, 0n), network, txType, fee ?? "medium");
}

// ---------------------------------------------------------------------------
// Pending nonce tracking (unified via SharedNonceTracker, issue #413)
//
// All nonce state is now managed by src/services/nonce-tracker.ts which
// persists to ~/.aibtc/nonce-state.json. This module delegates to the tracker
// and keeps the same public API surface for backward compatibility.
// ---------------------------------------------------------------------------

/**
 * Reset the pending nonce for an address (called on wallet unlock/lock/switch
 * so the counter re-syncs with the chain on the next transaction).
 */
export async function resetPendingNonce(address: string): Promise<void> {
  await resetTrackedNonce(address);
}

/**
 * Force-resync the local pending nonce for an address.
 * Identical to resetPendingNonce but exported under a name that makes the
 * intent clear for the recover_sponsor_nonce tool's resync-local-nonce action.
 */
export async function forceResyncNonce(address: string): Promise<void> {
  await resetPendingNonce(address);
}

/**
 * Fetch the next nonce to use for `address`.
 *
 * Algorithm:
 * 1. Check the shared nonce tracker for a locally-tracked next nonce.
 * 2. Fetch `possible_next_nonce` and `detected_missing_nonces` from Hiro.
 * 3. Reconcile: if chain advanced past local, update tracker.
 * 4. Return max(chain_next, local_tracked) so rapid sequential calls
 *    get strictly increasing nonces even before the mempool reflects the first tx.
 * 5. Warn if the network reports missing nonces.
 */
export async function getNextNonce(address: string, network: Network): Promise<bigint> {
  // Read local tracker state (no network call)
  const localNext = await getTrackedNonce(address);

  try {
    const hiroApi = getHiroApi(network);
    const nonceInfo = await hiroApi.getNonceInfo(address);
    const networkNext = BigInt(nonceInfo.possible_next_nonce);

    // Reconcile: if chain advanced past local state, update the tracker
    await reconcileWithChain(address, nonceInfo.possible_next_nonce);

    // Warn about detected nonce gaps that could stall the queue.
    if (nonceInfo.detected_missing_nonces && nonceInfo.detected_missing_nonces.length > 0) {
      console.warn(
        `[nonce] detected_missing_nonces for ${address}: [${nonceInfo.detected_missing_nonces.join(", ")}]. ` +
        `These gaps may stall pending transactions. Use recover_sponsor_nonce with action=fill-gaps to resolve.`
      );
    }

    const localNextBig = localNext !== null ? BigInt(localNext) : 0n;
    return networkNext > localNextBig ? networkNext : localNextBig;
  } catch (err) {
    // Fallback: if we have a fresh local counter, use it to keep the queue moving
    // even when Hiro is temporarily unreachable (e.g., between rapid sequential calls).
    if (localNext !== null && localNext > 0) {
      console.warn(`[nonce] API call failed, using local tracked nonce (${localNext}) for ${address}:`, err);
      return BigInt(localNext);
    }
    throw err;
  }
}

/**
 * Record that a transaction with `nonce` was successfully broadcast for
 * `address`, so the next call advances past it.
 *
 * @param txid - Optional transaction ID for the pending log. Pass empty string
 *               if not available (e.g., legacy callers).
 */
export function advancePendingNonce(address: string, nonce: bigint, txid = ""): void {
  // Delegate to shared tracker (fire-and-forget since callers are sync)
  recordNonceUsed(address, Number(nonce), txid).catch((err) => {
    console.error(`[nonce] Failed to record nonce ${nonce} for ${address}:`, err);
  });
}

export interface Account extends WalletAddresses {
  privateKey: string;
  /**
   * Bitcoin private key as raw bytes (32 bytes) for signing BTC transactions.
   * SECURITY: Never serialize to WIF/hex. Only held in memory during session.
   */
  btcPrivateKey?: Uint8Array;
  /**
   * Bitcoin public key as raw bytes (33 bytes compressed) for building transactions.
   */
  btcPublicKey?: Uint8Array;
  /**
   * Taproot private key as raw bytes (32 bytes) for signing Taproot transactions.
   * SECURITY: Never serialize. Only held in memory during session.
   */
  taprootPrivateKey?: Uint8Array;
  /**
   * Taproot internal public key as raw bytes (32 bytes, x-only) for building Taproot transactions.
   */
  taprootPublicKey?: Uint8Array;
  /**
   * Nostr private key as raw bytes (32 bytes) for BIP-340 Schnorr signing of NIP-01 events.
   * Derived via NIP-06 path m/44'/1237'/0'/0/0.
   * SECURITY: Never serialize. Only held in memory during session.
   */
  nostrPrivateKey?: Uint8Array;
  /**
   * Nostr public key as x-only bytes (32 bytes, no 02/03 prefix).
   * Derived via NIP-06 path m/44'/1237'/0'/0/0.
   * This is the Nostr public key used in NIP-01 events.
   */
  nostrPublicKey?: Uint8Array;
  network: Network;
}

export interface TransferResult {
  txid: string;
  rawTx: string;
  /** True when the tx was submitted directly (sender pays fee) as a relay fallback. */
  fallback?: boolean;
  /** Human-readable reason for the fallback, e.g. "relay unhealthy" or relay error code. */
  fallbackReason?: string;
}

export interface ContractCallOptions {
  contractAddress: string;
  contractName: string;
  functionName: string;
  functionArgs: ClarityValue[];
  postConditionMode?: PostConditionMode;
  postConditions?: PostCondition[];
  /**
   * Required in post condition mode Allow: the most STX (micro-STX) and sBTC
   * (sats) this call may take from the caller. Enforced on chain as `lte`
   * post conditions on the caller and metered by the spending limit.
   */
  callerSpendCaps?: CallerSpendCaps;
  /** Optional fee in micro-STX. If omitted, fee is auto-estimated. */
  fee?: FeeSetting;
  /**
   * Which fee clamp prices a preset or default fee. A plain sBTC `transfer`
   * passes "sbtc_transfer" (ceiling 3,000 uSTX); everything else is a
   * "contract_call" (ceiling 50,000 uSTX), the default.
   */
  feeType?: "contract_call" | "sbtc_transfer";
}

export interface ContractDeployOptions {
  contractName: string;
  codeBody: string;
  /** Optional fee in micro-STX. If omitted, fee is auto-estimated. */
  fee?: FeeSetting;
}

/** sBTC token contract id for a network, for caller spend post conditions. */
export function sbtcContract(network: Network): `${string}.${string}` {
  return getContracts(network).SBTC_TOKEN as `${string}.${string}`;
}

/** Add the transaction fee (micro-STX) to the STX ledger of a spend plan. */
export function withFee(
  spends: Array<{ unit: SpendUnit; amount: bigint }>,
  fee: bigint
): Array<{ unit: SpendUnit; amount: bigint }> {
  const ustx = spends.find((s) => s.unit === "ustx")?.amount ?? 0n;
  return [
    ...spends.filter((s) => s.unit !== "ustx"),
    ...(ustx + fee > 0n ? [{ unit: "ustx" as const, amount: ustx + fee }] : []),
  ];
}

/**
 * Transfer STX tokens to a recipient
 * @param fee Optional fee in micro-STX. If omitted, it is sized to this transaction from the node's estimate.
 */
/**
 * Fetch for stacks.js `broadcastTransaction`. stacks.js parses a rejected
 * broadcast's body as JSON; when the node answers with text it throws "unable
 * to parse node response" and the text is lost. This turns such a reply into
 * the `{ error, reason }` shape callers already treat as an explicit rejection,
 * with the node's own status and text.
 */
export const nodeBroadcastClient = {
  fetch: async (url: string, init?: RequestInit): Promise<Response> => {
    const res = await fetch(url, init);
    if (res.ok) return res;
    const text = await res.clone().text();
    try {
      JSON.parse(text);
      return res;
    } catch {
      return new Response(
        JSON.stringify({ error: `HTTP ${res.status} ${res.statusText}`.trim(), reason: text.slice(0, 2000) }),
        { status: res.status, headers: { "Content-Type": "application/json" } }
      );
    }
  },
};

export async function transferStx(
  account: Account,
  recipient: string,
  amount: bigint,
  memo?: string,
  fee?: FeeSetting
): Promise<TransferResult> {
  const resolvedFee = await resolveBuilderFee(
    fee,
    (nonce, draftFee) =>
      makeUnsignedSTXTokenTransfer({
        recipient,
        amount,
        publicKey: privateKeyToPublic(account.privateKey),
        network: getStacksNetwork(account.network),
        memo: memo || "",
        nonce,
        fee: draftFee,
      }),
    account.network,
    "token_transfer"
  );

  // Safety rail: book the amount plus fee against the wallet's cumulative
  // spending limit (per-session and per-day) before signing; refused if over.
  const limiter = getSpendLimiter();
  const reservation = await limiter.reserve(
    [{ unit: "ustx", amount: amount + resolvedFee }],
    account.address
  );

  const networkName = getStacksNetwork(account.network);
  let transaction;
  let nonce;
  try {
    nonce = await getNextNonce(account.address, account.network);

    transaction = await makeSTXTokenTransfer({
      recipient,
      amount,
      senderKey: account.privateKey,
      network: networkName,
      memo: memo || "",
      nonce,
      fee: resolvedFee,
    });

  } catch (error) {
    await limiter.release(reservation);
    throw error;
  }

  // A throw here (timeout, reset) leaves it unknown whether the node took the
  // transaction, so the booking stands. Only an explicit rejection gives it back.
  const broadcastResponse = await broadcastTransaction({
    transaction,
    network: networkName,
    client: nodeBroadcastClient,
  });

  if ("error" in broadcastResponse) {
    await limiter.release(reservation);
    throw new Error(
      `Broadcast failed: ${broadcastResponse.error} - ${broadcastResponse.reason}`
    );
  }

  advancePendingNonce(account.address, nonce, broadcastResponse.txid);

  return {
    txid: broadcastResponse.txid,
    rawTx: transaction.serialize(),
  };
}

/**
 * Call a smart contract function
 */
export async function callContract(
  account: Account,
  options: ContractCallOptions
): Promise<TransferResult> {
  // Safety rail. Swaps, lending and pot entries all funnel through here, and
  // their amounts are denominated in whatever token the call moves — there is no
  // ledger to bill 1,000 ALEX against. The post conditions are the way in: they
  // already bound, in native units, how much of each asset may leave this
  // address. Deliberately before makeContractCall, so an over-cap call never signs.
  const { postConditions, spends } = planContractCallSpends(
    { ...options, sbtcContract: sbtcContract(account.network) },
    account.address
  );
  const networkName = getStacksNetwork(account.network);
  const resolvedFee = await resolveBuilderFee(
    options.fee,
    (nonce, draftFee) =>
      makeUnsignedContractCall({
        contractAddress: options.contractAddress,
        contractName: options.contractName,
        functionName: options.functionName,
        functionArgs: options.functionArgs,
        publicKey: privateKeyToPublic(account.privateKey),
        network: networkName,
        nonce,
        postConditionMode: options.postConditionMode || PostConditionMode.Deny,
        postConditions,
        fee: draftFee,
      }),
    account.network,
    options.feeType ?? "contract_call"
  );

  const limiter = getSpendLimiter();
  const reservation = await limiter.reserve(withFee(spends, resolvedFee), account.address);

  let transaction;
  let nonce;
  try {
    nonce = await getNextNonce(account.address, account.network);

    transaction = await makeContractCall({
      contractAddress: options.contractAddress,
      contractName: options.contractName,
      functionName: options.functionName,
      functionArgs: options.functionArgs,
      senderKey: account.privateKey,
      network: networkName,
      nonce,
      postConditionMode: options.postConditionMode || PostConditionMode.Deny,
      postConditions,
      fee: resolvedFee,
    });

  } catch (error) {
    await limiter.release(reservation);
    throw error;
  }

  // A throw here (timeout, reset) leaves it unknown whether the node took the
  // transaction, so the booking stands. Only an explicit rejection gives it back.
  const broadcastResponse = await broadcastTransaction({
    transaction,
    network: networkName,
    client: nodeBroadcastClient,
  });

  if ("error" in broadcastResponse) {
    await limiter.release(reservation);
    throw new Error(
      `Broadcast failed: ${broadcastResponse.error} - ${broadcastResponse.reason}`
    );
  }

  advancePendingNonce(account.address, nonce, broadcastResponse.txid);

  return {
    txid: broadcastResponse.txid,
    rawTx: transaction.serialize(),
  };
}

/**
 * Deploy a smart contract
 */
export async function deployContract(
  account: Account,
  options: ContractDeployOptions
): Promise<TransferResult> {
  const resolvedFee = await resolveBuilderFee(
    options.fee,
    (nonce, draftFee) =>
      makeUnsignedContractDeploy({
        contractName: options.contractName,
        codeBody: options.codeBody,
        publicKey: privateKeyToPublic(account.privateKey),
        network: getStacksNetwork(account.network),
        nonce,
        fee: draftFee,
      }),
    account.network,
    "smart_contract"
  );

  // Safety rail: a deploy moves no tokens, but the wallet pays its fee, which is
  // the most expensive fee class. Book it against the spending limit before
  // signing, the same way transferStx and callContract do. This also covers the
  // self-paid fallback in sponsoredContractDeploy, which calls this function.
  const limiter = getSpendLimiter();
  const reservation = await limiter.reserve(
    [{ unit: "ustx", amount: resolvedFee }],
    account.address
  );

  const networkName = getStacksNetwork(account.network);
  let transaction;
  let nonce;
  try {
    nonce = await getNextNonce(account.address, account.network);

    transaction = await makeContractDeploy({
      contractName: options.contractName,
      codeBody: options.codeBody,
      senderKey: account.privateKey,
      network: networkName,
      nonce,
      fee: resolvedFee,
    });
  } catch (error) {
    await limiter.release(reservation);
    throw error;
  }

  // A throw here (timeout, reset) leaves it unknown whether the node took the
  // transaction, so the booking stands. Only an explicit rejection gives it back.
  const broadcastResponse = await broadcastTransaction({
    transaction,
    network: networkName,
    client: nodeBroadcastClient,
  });

  if ("error" in broadcastResponse) {
    await limiter.release(reservation);
    throw new Error(
      `Broadcast failed: ${broadcastResponse.error} - ${broadcastResponse.reason}`
    );
  }

  advancePendingNonce(account.address, nonce, broadcastResponse.txid);

  return {
    txid: broadcastResponse.txid,
    rawTx: transaction.serialize(),
  };
}

/**
 * Sign a transaction without broadcasting (for offline signing)
 */
export async function signStxTransfer(
  account: Account,
  recipient: string,
  amount: bigint,
  memo?: string,
  fee?: bigint
): Promise<{ signedTx: string; txid: string }> {
  const networkName = getStacksNetwork(account.network);

  const transaction = await makeSTXTokenTransfer({
    recipient,
    amount,
    senderKey: account.privateKey,
    network: networkName,
    memo: memo || "",
    // Same nonce source as transferStx (local tracker + configured API), not
    // stacks.js's built-in default URL.
    nonce: await getNextNonce(account.address, account.network),
    ...(fee !== undefined && { fee }),
  });

  return {
    signedTx: transaction.serialize(),
    txid: transaction.txid(),
  };
}

/**
 * Sign a contract call without broadcasting
 */
export async function signContractCall(
  account: Account,
  options: ContractCallOptions
): Promise<{ signedTx: string; txid: string }> {
  const networkName = getStacksNetwork(account.network);

  const transaction = await makeContractCall({
    contractAddress: options.contractAddress,
    contractName: options.contractName,
    functionName: options.functionName,
    functionArgs: options.functionArgs,
    senderKey: account.privateKey,
    network: networkName,
    postConditionMode: options.postConditionMode || PostConditionMode.Deny,
    postConditions: options.postConditions || [],
    nonce: await getNextNonce(account.address, account.network),
    ...(options.fee !== undefined && { fee: options.fee }),
  });

  return {
    signedTx: transaction.serialize(),
    txid: transaction.txid(),
  };
}

/**
 * Broadcast a pre-signed transaction
 */
export async function broadcastSignedTransaction(
  signedTx: string,
  network: Network
): Promise<{ txid: string }> {
  const baseUrl = getApiBaseUrl(network);
  const txBytes = Buffer.from(hexToBytes(signedTx));

  const response = await fetch(`${baseUrl}/v2/transactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
    },
    body: txBytes,
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Broadcast failed: ${response.statusText} - ${errorText}`);
  }

  const txid = await response.text();
  return { txid: txid.replace(/"/g, "") };
}
