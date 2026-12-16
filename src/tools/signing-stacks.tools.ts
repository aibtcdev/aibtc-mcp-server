import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  signStructuredData,
  hashStructuredData,
  encodeStructuredDataBytes,
  publicKeyFromSignatureRsv,
  getAddressFromPublicKey,
  signMessageHashRsv,
} from "@stacks/transactions";
import { hashMessage, verifyMessageSignatureRsv, hashSha256Sync } from "@stacks/encryption";
import { bytesToHex } from "@stacks/common";
import { NETWORK } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { requireUnlockedWallet } from "../services/wallet-manager.js";
import {
  CHAIN_IDS,
  SIP018_MSG_PREFIX,
  STACKS_MSG_PREFIX,
  jsonToClarityValue,
  buildDomainCV,
} from "./signing-helpers.js";

export function registerStacksSigningTools(server: McpServer): void {
  // Sign structured data (SIP-018)
  server.registerTool(
    "sip018_sign",
    {
      description:
        "Sign structured Clarity data using SIP-018 standard. " +
        "Creates a signature that can be verified both off-chain and on-chain by smart contracts. " +
        "Use cases: meta-transactions, off-chain voting, permits, proving address control. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        message: z
          .record(z.string(), z.unknown())
          .describe(
            "The structured data to sign as a JSON object. " +
              "Use type hints for explicit types: {type: 'uint', value: 100}, " +
              "{type: 'principal', value: 'SP...'}, etc. " +
              "Implicit conversion: strings->utf8, numbers->int, booleans->bool."
          ),
        domain: z
          .object({
            name: z.string().describe("Application name (e.g., 'My App')"),
            version: z.string().describe("Application version (e.g., '1.0.0')"),
          })
          .describe(
            "Domain binding for the signature. Prevents cross-app and cross-version replay."
          ),
      }),
    },
    async ({ message, domain }) => {
      try {
        const account = requireUnlockedWallet();

        // Build domain CV with chain-id
        const chainId = CHAIN_IDS[NETWORK];
        const domainCV = buildDomainCV(domain.name, domain.version, chainId);

        // Convert message to ClarityValue
        const messageCV = jsonToClarityValue(message);

        // Sign the structured data
        const signature = signStructuredData({
          message: messageCV,
          domain: domainCV,
          privateKey: account.privateKey,
        });

        // Compute hashes for reference and verification
        const messageHash = hashStructuredData(messageCV);
        const domainHash = hashStructuredData(domainCV);

        // Compute the full encoded bytes and its sha256 hash (used for signing/verification)
        const encodedBytes = encodeStructuredDataBytes({
          message: messageCV,
          domain: domainCV,
        });
        const encodedHex = bytesToHex(encodedBytes);
        const verificationHash = bytesToHex(hashSha256Sync(encodedBytes));

        return createJsonResponse({
          success: true,
          signature,
          signatureFormat: "RSV (65 bytes hex)",
          signer: account.address,
          network: NETWORK,
          chainId,
          hashes: {
            message: messageHash,
            domain: domainHash,
            encoded: encodedHex,
            verification: verificationHash,
            prefix: SIP018_MSG_PREFIX,
          },
          domain: {
            name: domain.name,
            version: domain.version,
            chainId,
          },
          verificationNote:
            "Use sip018_verify with the 'verification' hash and signature to recover the signer. " +
            "For on-chain verification, use secp256k1-recover? with sha256 of the 'encoded' hash.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Verify SIP-018 signature
  server.registerTool(
    "sip018_verify",
    {
      description:
        "Verify a SIP-018 signature and recover the signer's address. " +
        "Takes the verification hash (from sip018_sign or sip018_hash 'verification' field) and the signature, " +
        "then recovers the public key and derives the signer's Stacks address.",
      inputSchema: z.object({
        messageHash: z
          .string()
          .describe(
            "The SIP-018 verification hash (from sip018_sign/sip018_hash 'verification' field). " +
              "This is sha256(prefix || domainHash || messageHash)."
          ),
        signature: z
          .string()
          .describe("The signature in RSV format (65 bytes hex from sip018_sign)"),
        expectedSigner: z
          .string()
          .optional()
          .describe(
            "Optional: expected signer address to verify against. " +
              "If provided, returns whether the signature is valid for this signer."
          ),
      }),
    },
    async ({ messageHash, signature, expectedSigner }) => {
      try {
        // Recover public key from signature
        // The signature is in RSV format, messageHash should be the full encoded hash
        const recoveredPubKey = publicKeyFromSignatureRsv(messageHash, signature);

        // Derive address from public key for current network
        const recoveredAddress = getAddressFromPublicKey(recoveredPubKey, NETWORK);

        // Check against expected signer if provided
        const isValid = expectedSigner
          ? recoveredAddress === expectedSigner
          : undefined;

        return createJsonResponse({
          success: true,
          recoveredPublicKey: recoveredPubKey,
          recoveredAddress,
          network: NETWORK,
          verification: expectedSigner
            ? {
                expectedSigner,
                isValid,
                message: isValid
                  ? "Signature is valid for the expected signer"
                  : "Signature does NOT match expected signer",
              }
            : undefined,
          note:
            "The recovered address is derived from the public key recovered from the signature. " +
            "For on-chain verification, use secp256k1-recover? and principal-of?.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Hash structured data (SIP-018) without signing
  server.registerTool(
    "sip018_hash",
    {
      description:
        "Compute the SIP-018 message hash without signing. " +
        "Returns the full encoded hash, domain hash, and message hash. " +
        "Useful for preparing data for on-chain verification or multi-sig coordination. " +
        "Does not require an unlocked wallet.",
      inputSchema: z.object({
        message: z
          .record(z.string(), z.unknown())
          .describe(
            "The structured data as a JSON object. " +
              "Use type hints for explicit types: {type: 'uint', value: 100}, " +
              "{type: 'principal', value: 'SP...'}, etc."
          ),
        domain: z
          .object({
            name: z.string().describe("Application name"),
            version: z.string().describe("Application version"),
            chainId: z
              .number()
              .optional()
              .describe(
                "Optional chain ID. Defaults to current network (1 for mainnet, 2147483648 for testnet)"
              ),
          })
          .describe("Domain binding for the hash"),
      }),
    },
    async ({ message, domain }) => {
      try {
        // Use provided chainId or default to current network
        const chainId = domain.chainId ?? CHAIN_IDS[NETWORK];
        const domainCV = buildDomainCV(domain.name, domain.version, chainId);

        // Convert message to ClarityValue
        const messageCV = jsonToClarityValue(message);

        // Compute hashes
        const messageHash = hashStructuredData(messageCV);
        const domainHash = hashStructuredData(domainCV);

        // Compute the full encoded bytes and its sha256 hash
        const encodedBytes = encodeStructuredDataBytes({
          message: messageCV,
          domain: domainCV,
        });
        const encodedHex = bytesToHex(encodedBytes);
        const verificationHash = bytesToHex(hashSha256Sync(encodedBytes));

        return createJsonResponse({
          success: true,
          hashes: {
            message: messageHash,
            domain: domainHash,
            encoded: encodedHex,
            verification: verificationHash,
          },
          hashConstruction: {
            prefix: SIP018_MSG_PREFIX,
            formula: "verification = sha256(prefix || domainHash || messageHash)",
            note: "Use 'verification' hash with sip018_verify. Use 'encoded' with secp256k1-recover? on-chain.",
          },
          domain: {
            name: domain.name,
            version: domain.version,
            chainId,
          },
          network: NETWORK,
          clarityVerification: {
            note: "For on-chain verification, use sha256 of 'encoded' with secp256k1-recover?",
            example:
              "(secp256k1-recover? (sha256 encoded-data) signature)",
          },
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Sign plain text message (SIWS-compatible)
  server.registerTool(
    "stacks_sign_message",
    {
      description:
        "Sign a plain text message using the Stacks message signing format. " +
        "The message is prefixed with '\\x17Stacks Signed Message:\\n' before hashing (SIWS-compatible). " +
        "Use cases: proving address ownership, authentication, sign-in flows. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        message: z
          .string()
          .describe(
            "The plain text message to sign. Will be prefixed with Stacks message prefix before signing."
          ),
      }),
    },
    async ({ message }) => {
      try {
        const account = requireUnlockedWallet();

        // Hash the message with the Stacks prefix
        const msgHash = hashMessage(message);
        const msgHashHex = bytesToHex(msgHash);

        // Sign the message hash
        const signature = signMessageHashRsv({
          messageHash: msgHashHex,
          privateKey: account.privateKey,
        });

        return createJsonResponse({
          success: true,
          signature: "0x" + signature,
          signatureFormat: "RSV (65 bytes hex)",
          address: account.address,
          signer: account.address,
          network: NETWORK,
          message: {
            original: message,
            prefix: STACKS_MSG_PREFIX,
            prefixHex: bytesToHex(new TextEncoder().encode(STACKS_MSG_PREFIX)),
            hash: msgHashHex,
          },
          verificationNote:
            "Use stacks_verify_message with the original message and signature (without 0x prefix) to verify. " +
            "Compatible with SIWS (Sign In With Stacks) authentication flows.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Verify plain text message signature (SIWS-compatible)
  server.registerTool(
    "stacks_verify_message",
    {
      description:
        "Verify a Stacks message signature and recover the signer's address. " +
        "Takes the original message and signature, applies the Stacks prefix, and verifies. " +
        "Compatible with SIWS (Sign In With Stacks) authentication flows.",
      inputSchema: z.object({
        message: z
          .string()
          .describe(
            "The original plain text message that was signed."
          ),
        signature: z
          .string()
          .describe(
            "The signature in RSV format (65 bytes hex from stacks_sign_message or wallet signature). " +
            "Accepts both '0x'-prefixed and bare hex formats."
          ),
        expectedSigner: z
          .string()
          .optional()
          .describe(
            "Optional: expected signer address to verify against. " +
              "If provided, returns whether the signature is valid for this signer."
          ),
      }),
    },
    async ({ message, signature, expectedSigner }) => {
      try {
        // Hash the message with the Stacks prefix
        const messageHash = hashMessage(message);
        const messageHashHex = bytesToHex(messageHash);

        // Strip 0x prefix if present (stacks_sign_message returns 0x-prefixed signature)
        const normalizedSignature = signature.startsWith("0x") ? signature.slice(2) : signature;

        // Recover public key from signature
        const recoveredPubKey = publicKeyFromSignatureRsv(messageHashHex, normalizedSignature);

        // Derive address from public key for current network
        const recoveredAddress = getAddressFromPublicKey(recoveredPubKey, NETWORK);

        // Recovery succeeds for any well-formed signature over any message, so on its
        // own it only shows the signature is consistent with *some* key.
        const recoversConsistently = verifyMessageSignatureRsv({
          signature: normalizedSignature,
          message,
          publicKey: recoveredPubKey,
        });

        // Check against expected signer if provided
        const signerMatches = expectedSigner
          ? recoveredAddress === expectedSigner
          : undefined;

        const isFullyValid = recoversConsistently && (expectedSigner ? signerMatches === true : true);
        // With an expected signer, "valid" means signed by that signer over this message.
        const signatureValid = expectedSigner ? isFullyValid : recoversConsistently;

        return createJsonResponse({
          success: true,
          signatureValid,
          recoveredPublicKey: recoveredPubKey,
          recoveredAddress,
          network: NETWORK,
          message: {
            original: message,
            prefix: STACKS_MSG_PREFIX,
            hash: messageHashHex,
          },
          verification: expectedSigner
            ? {
                expectedSigner,
                signerMatches,
                isFullyValid,
                message: isFullyValid
                  ? "Signature is valid and matches expected signer"
                  : recoversConsistently
                    ? `Not signed by ${expectedSigner} over this message: it recovers to ${recoveredAddress}, so the message or the signer differs`
                    : "Signature is invalid",
              }
            : undefined,
          note: expectedSigner
            ? "The recovered address is derived from the public key recovered from the signature. " +
              "Compatible with SIWS (Sign In With Stacks) authentication flows."
            : "No expectedSigner given: any well-formed signature recovers to some address, so this does not show " +
              "who signed. Compare recoveredAddress with the signer you expect, or pass expectedSigner.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Sign Bitcoin message (BIP-137 for legacy, BIP-322 for native SegWit and Taproot)
}
