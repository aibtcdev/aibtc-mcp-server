import { formatStx } from "../utils/formatting.js";
import { ClarityValue, bufferCV, uintCV, hexToCV, cvToJSON, principalCV, Pc } from "@stacks/transactions";
import { asciiToBytes } from "@stacks/common";
import { HiroApiService, getHiroApi, isNotFoundError } from "./hiro-api.js";
import { getBnsV2Api, BnsV2ApiService } from "./bnsv2-api.js";
import { getContracts, parseContractId, type Network } from "../config/index.js";
import { callContract, type Account, type TransferResult } from "../transactions/builder.js";
import { createStxPostCondition } from "../transactions/post-conditions.js";

// ============================================================================
// Types
// ============================================================================

export interface BnsLookupResult {
  name: string;
  address: string;
  namespace: string;
  expireBlock: number;
  zonefile?: string;
}

export interface BnsNameInfo {
  name: string;
  namespace: string;
  address: string;
  expireBlock: number;
  gracePeriod: number;
  status: string;
  zonefile?: string;
  zonefileHash?: string;
  lastTxId: string;
}

export interface BnsPrice {
  units: string;
  amount: string;
  amountStx: string;
}

// ============================================================================
// BNS Service
// ============================================================================

/**
 * A name with its namespace. A bare label is a .btc name; anything with a
 * dot already names its namespace (alice.id stays alice.id).
 */
export function bnsFullName(name: string): string {
  return name.includes(".") ? name : `${name}.btc`;
}

/** Split a full name into its label and namespace. */
function splitName(fullName: string): [string, string] {
  const dot = fullName.lastIndexOf(".");
  return [fullName.slice(0, dot), fullName.slice(dot + 1)];
}

export class BnsService {
  private hiro: HiroApiService;
  private bnsV2: BnsV2ApiService;
  private contracts: ReturnType<typeof getContracts>;

  constructor(private network: Network) {
    this.hiro = getHiroApi(network);
    this.bnsV2 = getBnsV2Api(network);
    this.contracts = getContracts(network);
  }

  /**
   * Lookup a BNS name and get the associated address
   * Resolved through the BNS V2 API, the registry for every namespace
   */
  async lookupName(name: string): Promise<BnsLookupResult | null> {
    const fullName = bnsFullName(name);

    try {
      const info = await this.bnsV2.getNameInfo(fullName);
      if (info.status === "active" && info.data.is_valid && !info.data.revoked) {
        return {
          name: fullName,
          address: info.data.owner,
          namespace: info.data.namespace_string || "btc",
          expireBlock: parseInt(info.data.renewal_height, 10),
        };
      }
      return null;
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      return null;
    }
  }

  /**
   * Reverse lookup - get BNS names for an address
   * Reads the BNS V2 API
   */
  async reverseLookup(address: string): Promise<string[]> {
    const allNames: string[] = [];

    try {
      const v2Result = await this.bnsV2.getNamesOwnedByAddress(address);
      if (v2Result.names) {
        allNames.push(...v2Result.names.map(n => n.full_name));
      }
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }

    return allNames;
  }

  /**
   * Get detailed info about a BNS name
   * Read from the BNS V2 API, the registry for every namespace
   */
  async getNameInfo(name: string): Promise<BnsNameInfo | null> {
    const fullName = bnsFullName(name);

    try {
      const info = await this.bnsV2.getNameInfo(fullName);
      if (!info.data) return null;
      return {
        name: fullName,
        namespace: info.data.namespace_string || "btc",
        address: info.data.owner,
        expireBlock: parseInt(info.data.renewal_height, 10),
        gracePeriod: 0,
        status: info.status,
        lastTxId: "",
      };
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      return null;
    }
  }

  /**
   * Check if a BNS name is available for registration
   * A name is available if BNS V2, the registrar `name-claim-fast` writes to,
   * has no active registration for it
   */
  async checkAvailability(name: string): Promise<boolean> {
    const fullName = bnsFullName(name);

    try {
      return !(await this.bnsV2.nameExists(fullName));
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      return true;
    }
  }

  /**
   * Get the price of a BNS name, from the contract the registration will
   * call: BNS V2 for name-claim-fast, else V2 for .btc and V1 for the 2-step
   * flow in other namespaces.
   */
  async getPrice(name: string, version?: 1 | 2): Promise<BnsPrice> {
    const fullName = bnsFullName(name);
    const [baseName, namespace] = splitName(fullName);
    const contract = this.getBnsContract(namespace, version);
    const contractId = `${contract.address}.${contract.name}`;

    const result = await this.hiro.callReadOnlyFunction(
      contractId,
      "get-name-price",
      [bufferCV(Buffer.from(namespace)), bufferCV(Buffer.from(baseName))],
      contract.address
    );
    if (!result.okay || !result.result) {
      throw new Error(`${contractId}.get-name-price failed for ${fullName}: ${result.cause}`);
    }

    // V1 returns (ok uint); V2 returns (ok (ok uint)), the inner err carrying
    // the namespace's error code.
    const outer = cvToJSON(hexToCV(result.result));
    const inner = contract.version === 2 ? outer.value : outer;
    if (!outer.success || !inner.success) {
      throw new Error(
        `${contractId}.get-name-price returned an error for ${fullName}: ${JSON.stringify(inner.value)}`
      );
    }
    const amountMicroStx = String(inner.value.value);
    return {
      units: "ustx",
      amount: amountMicroStx,
      amountStx: formatStx(amountMicroStx).replace(" STX", ""),
    };
  }

  /**
   * Get all domains owned by an address
   */
  async getUserDomains(address: string): Promise<string[]> {
    return this.reverseLookup(address);
  }

  /**
   * The BNS contract for a namespace: V2 for .btc (and whenever V2 is asked
   * for), V1 for the 2-step flow in other namespaces.
   */
  private getBnsContract(namespace: string, version?: 1 | 2): { address: string; name: string; version: 1 | 2 } {
    const useV2 = version === 2 || (version === undefined && namespace === "btc");
    const { address, name } = parseContractId(useV2 ? this.contracts.BNS_V2 : this.contracts.BNS);
    return { address, name, version: useV2 ? 2 : 1 };
  }

  /**
   * Create hash160 (RIPEMD160(SHA256(data))) - 20 bytes
   */
  private async hash160(data: Buffer): Promise<Buffer> {
    const crypto = await import("crypto");
    const sha256 = crypto.createHash("sha256").update(data).digest();
    const ripemd160 = crypto.createHash("ripemd160").update(sha256).digest();
    return ripemd160;
  }

  /**
   * Claim a BNS V2 name in a single transaction using name-claim-fast.
   * This is the recommended method for BNS names — no preorder/register dance needed.
   * Burns the name price in STX and mints the BNS NFT in one atomic step.
   *
   * Works for all open namespaces (BNS V2).
   */
  async claimNameFast(
    account: Account,
    name: string,
    sendTo?: string
  ): Promise<TransferResult> {
    const fullName = bnsFullName(name);
    const [baseName, namespace] = splitName(fullName);

    // name-claim-fast exists only in BNS V2, which holds every namespace.
    const { address: contractAddress, name: contractName } = this.getBnsContract(namespace, 2);

    // Get the price to burn (for post-condition)
    const price = await this.getPrice(fullName, 2);
    const stxToBurn = BigInt(price.amount);

    const recipient = sendTo || account.address;

    const functionArgs: ClarityValue[] = [
      bufferCV(asciiToBytes(baseName)),
      bufferCV(asciiToBytes(namespace)),
      principalCV(recipient),
    ];

    // Post condition: sender burns STX for the name price
    const postCondition = Pc.principal(account.address).willSendEq(stxToBurn).ustx();

    return callContract(account, {
      contractAddress,
      contractName,
      functionName: "name-claim-fast",
      functionArgs,
      postConditions: [postCondition],
    });
  }

  /**
   * Preorder a BNS name (Step 1 of 2)
   * Creates a commitment with hashed name+salt to prevent front-running
   * Auto-detects V1/V2 based on namespace (.btc uses V2, others use V1)
   *
   * NOTE: For name registration, consider using claimNameFast() instead —
   * it registers in a single transaction without the preorder/register wait.
   */
  async preorderName(
    account: Account,
    name: string,
    salt: string
  ): Promise<TransferResult> {
    const fullName = bnsFullName(name);
    const [baseName, namespace] = splitName(fullName);

    const { address: contractAddress, name: contractName, version } = this.getBnsContract(namespace);

    // Get the price to burn
    const price = await this.getPrice(fullName);
    if (!price) {
      throw new Error("Could not determine name price");
    }
    const stxToBurn = BigInt(price.amount);

    // Create hash160 of (fully-qualified-name + salt)
    // Salt must be 20 bytes max, pad or truncate
    const saltBuffer = Buffer.alloc(20);
    const saltBytes = Buffer.from(salt, "hex");
    saltBytes.copy(saltBuffer, 0, 0, Math.min(20, saltBytes.length));

    const fqnWithSalt = Buffer.concat([Buffer.from(fullName), saltBuffer]);
    const hashedSaltedFqn = await this.hash160(fqnWithSalt);

    const functionArgs: ClarityValue[] = [
      bufferCV(hashedSaltedFqn),
      uintCV(stxToBurn),
    ];

    // Add post condition: sender must burn exactly stxToBurn amount
    const postCondition = createStxPostCondition(
      account.address,
      "eq",
      stxToBurn
    );

    return callContract(account, {
      contractAddress,
      contractName,
      functionName: "name-preorder",
      functionArgs,
      postConditions: [postCondition],
    });
  }

  /**
   * Register a BNS name (Step 2 of 2)
   * Must be called after preorder is confirmed on-chain
   * Auto-detects V1/V2 based on namespace (.btc uses V2, others use V1)
   *
   * @param zonefileHash - Required for V1, ignored for V2. 20-byte hash of zonefile content.
   */
  async registerName(
    account: Account,
    name: string,
    salt: string,
    zonefileHash?: string
  ): Promise<TransferResult> {
    const fullName = bnsFullName(name);
    const [baseName, namespace] = splitName(fullName);

    const { address: contractAddress, name: contractName, version } = this.getBnsContract(namespace);

    // Salt must be 20 bytes, pad or truncate
    const saltBuffer = Buffer.alloc(20);
    const saltBytes = Buffer.from(salt, "hex");
    saltBytes.copy(saltBuffer, 0, 0, Math.min(20, saltBytes.length));

    let functionArgs: ClarityValue[];

    if (version === 2) {
      // V2: (namespace, name, salt)
      functionArgs = [
        bufferCV(Buffer.from(namespace)),
        bufferCV(Buffer.from(baseName)),
        bufferCV(saltBuffer),
      ];
    } else {
      // V1: (namespace, name, salt, zonefile-hash)
      const zonefileHashBuffer = Buffer.alloc(20);
      if (zonefileHash) {
        const hashBytes = Buffer.from(zonefileHash, "hex");
        hashBytes.copy(zonefileHashBuffer, 0, 0, Math.min(20, hashBytes.length));
      }
      functionArgs = [
        bufferCV(Buffer.from(namespace)),
        bufferCV(Buffer.from(baseName)),
        bufferCV(saltBuffer),
        bufferCV(zonefileHashBuffer),
      ];
    }

    // No post conditions needed for registration (doesn't move assets)
    return callContract(account, {
      contractAddress,
      contractName,
      functionName: "name-register",
      functionArgs,
      postConditions: [],
    });
  }

}

// ============================================================================
// Helper Functions
// ============================================================================

let _bnsServiceInstance: BnsService | null = null;

export function getBnsService(network: Network): BnsService {
  if (!_bnsServiceInstance || _bnsServiceInstance["network"] !== network) {
    _bnsServiceInstance = new BnsService(network);
  }
  return _bnsServiceInstance;
}
