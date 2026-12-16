/**
 * BNS V2 API client (api.bnsv2.com) for .btc name lookups.
 */
import { HiroApiError, isNotFoundError } from "./hiro-api.js";
import type { Network } from "../config/networks.js";
import { timedFetch } from "../utils/http.js";

export interface BnsV2NameData {
  name_string: string;
  namespace_string: string;
  full_name: string;
  owner: string;
  registered_at: string;
  renewal_height: string;
  stx_burn: string;
  revoked: boolean;
  imported_at: string;
  preordered_by: string;
  is_valid: boolean;
}

export interface BnsV2NameResponse {
  current_burn_block: number;
  status: string;
  is_managed: boolean;
  data: BnsV2NameData;
}

export interface BnsV2NamesOwnedResponse {
  total: number;
  current_burn_block: number;
  names: Array<{
    full_name: string;
    name_string: string;
    namespace_string: string;
    owner: string;
    registered_at: number;
    renewal_height: number;
    stx_burn: string;
  }>;
}

// The same host serves testnet under /testnet.
const BNSV2_API_URL: Record<Network, string> = {
  mainnet: "https://api.bnsv2.com",
  testnet: "https://api.bnsv2.com/testnet",
};

export class BnsV2ApiService {
  private baseUrl: string;

  constructor(network: Network) {
    this.baseUrl = BNSV2_API_URL[network];
  }

  private async fetch<T>(path: string, options?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const response = await timedFetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...options?.headers,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new HiroApiError(
        `BNS V2 API error (${response.status}): ${errorText}`,
        response.status
      );
    }

    return response.json();
  }

  /**
   * Get BNS V2 name info
   */
  async getNameInfo(fullName: string): Promise<BnsV2NameResponse> {
    return this.fetch<BnsV2NameResponse>(`/names/${encodeURIComponent(fullName)}`);
  }

  /**
   * Get names owned by an address
   */
  async getNamesOwnedByAddress(address: string): Promise<BnsV2NamesOwnedResponse> {
    return this.fetch<BnsV2NamesOwnedResponse>(`/names/address/${address}/valid`);
  }

  /**
   * Check if a name exists (is registered)
   */
  async nameExists(fullName: string): Promise<boolean> {
    try {
      const info = await this.getNameInfo(fullName);
      return info.status === "active" && info.data.is_valid && !info.data.revoked;
    } catch (error) {
      if (isNotFoundError(error)) return false;
      throw error;
    }
  }

}

// BNS V2 singleton
const _bnsV2Api = new Map<Network, BnsV2ApiService>();

export function getBnsV2Api(network: Network): BnsV2ApiService {
  let api = _bnsV2Api.get(network);
  if (!api) {
    api = new BnsV2ApiService(network);
    _bnsV2Api.set(network, api);
  }
  return api;
}
