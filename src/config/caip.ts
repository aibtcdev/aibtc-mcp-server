/**
 * CAIP-2 chain identifiers (https://chainagnostic.org/CAIPs/caip-2) for
 * Stacks: "stacks:<chain id>". x402 payment requirements name their network
 * this way.
 */

import type { Network } from "./networks.js";

/** Stacks chain ids: mainnet 1, testnet 2147483648 (0x80000000). */
const STACKS_CHAIN_IDS = {
  mainnet: "stacks:1",
  testnet: "stacks:2147483648",
} as const;

/** The network a Stacks CAIP-2 chain id names, or null for any other id. */
export function getNetworkFromStacksChainId(chainId: string): Network | null {
  if (chainId === STACKS_CHAIN_IDS.mainnet) return "mainnet";
  if (chainId === STACKS_CHAIN_IDS.testnet) return "testnet";
  return null;
}
