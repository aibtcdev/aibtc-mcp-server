import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { hashSha256Sync } from "@stacks/encryption";
import { secp256k1, schnorr } from "@noble/curves/secp256k1.js";
import { hex, bech32 } from "@scure/base";
import {
  p2wpkh,
  p2pkh,
  p2sh,
  p2tr,
  RawWitness,
  NETWORK as BTC_MAINNET,
  TEST_NETWORK as BTC_TESTNET,
} from "@scure/btc-signer";
import { NETWORK } from "../config/networks.js";
import { createJsonResponse, createErrorResponse } from "../utils/index.js";
import { requireUnlockedWallet } from "../services/wallet-manager.js";
import {
  bip322Sign,
  doubleSha256,
  formatBitcoinMessage,
} from "../utils/bip322.js";
import {
  BITCOIN_MSG_PREFIX,
  BIP137_HEADER_BASE,
  bip322Verify,
  isBip137Signature,
  getAddressTypeFromHeader,
  getRecoveryIdFromHeader,
} from "./signing-helpers.js";

export function registerBtcSigningTools(server: McpServer): void {
  server.registerTool(
    "btc_sign_message",
    {
      description:
        "Sign a plain text message using Bitcoin message signing. " +
        "Automatically selects BIP-322 for native SegWit (bc1q) and Taproot (bc1p) addresses, " +
        "and BIP-137 for legacy (1...) and wrapped SegWit (3...) addresses. " +
        "Use addressType 'p2tr' to force signing with the Taproot key. " +
        "Use cases: proving Bitcoin address ownership, authentication, off-chain verification. " +
        "Requires an unlocked wallet with Bitcoin keys.",
      inputSchema: z.object({
        message: z
          .string()
          .describe(
            "The plain text message to sign."
          ),
        addressType: z
          .enum(["p2wpkh", "p2tr"])
          .optional()
          .describe(
            "Optional: address type to sign with. 'p2wpkh' uses native SegWit (bc1q, BIP-322), " +
            "'p2tr' uses Taproot (bc1p, BIP-322). If omitted, auto-detects from wallet address type."
          ),
      }),
    },
    async ({ message, addressType }) => {
      try {
        const account = requireUnlockedWallet();
        const btcNetwork = NETWORK === "testnet" ? BTC_TESTNET : BTC_MAINNET;

        // Determine signing mode from addressType param or auto-detect from btcAddress prefix
        const useTaproot =
          addressType === "p2tr" ||
          (account.btcAddress &&
            (account.btcAddress.startsWith("bc1p") ||
              account.btcAddress.startsWith("tb1p") ||
              account.btcAddress.startsWith("bcrt1p")));

        const isLegacyAddress =
          account.btcAddress &&
          (account.btcAddress.startsWith("1") ||
            account.btcAddress.startsWith("3") ||
            account.btcAddress.startsWith("m") ||
            account.btcAddress.startsWith("n") ||
            account.btcAddress.startsWith("2"));

        if (useTaproot) {
          // BIP-322 with Taproot (P2TR) key
          if (!account.taprootPrivateKey || !account.taprootPublicKey || !account.taprootAddress) {
            throw new Error(
              "Taproot keys not available. Ensure the wallet has Taproot key derivation."
            );
          }

          const xOnlyPubkey = account.taprootPublicKey;
          const scriptPubKey = p2tr(xOnlyPubkey, undefined, btcNetwork).script;
          // Pass xOnlyPubkey as tapInternalKey: signIdx requires the UNTWEAKED internal key,
          // not the tweaked key embedded in the P2TR scriptPubKey bytes.
          const signatureBase64 = bip322Sign(message, account.taprootPrivateKey, scriptPubKey, xOnlyPubkey);

          return createJsonResponse({
            success: true,
            signature: signatureBase64,
            signatureBase64,
            format: "BIP-322" as const,
            signatureFormat: "BIP-322 (witness-serialized, Taproot/P2TR)",
            address: account.taprootAddress,
            signer: account.taprootAddress,
            network: NETWORK,
            addressType: "P2TR (Taproot)",
            message: {
              original: message,
            },
            verificationNote:
              "Use btc_verify_message with the original message, signature, and address to verify. " +
              "BIP-322 Taproot signatures contain a 64-byte Schnorr witness.",
          });
        } else if (isLegacyAddress) {
          // BIP-137 for legacy (P2PKH) and wrapped SegWit (P2SH-P2WPKH) addresses
          if (!account.btcPrivateKey || !account.btcPublicKey) {
            throw new Error(
              "Bitcoin keys not available. Ensure the wallet has Bitcoin key derivation."
            );
          }

          const formattedMsg = formatBitcoinMessage(message);
          const msgHash = doubleSha256(formattedMsg);

          const sigWithRecovery = secp256k1.sign(msgHash, account.btcPrivateKey, {
            prehash: false,
            lowS: true,
            format: "recovered",
          });

          const recoveryId = sigWithRecovery[0];

          // Select BIP-137 header base by address type
          let headerBase: number;
          const addrPrefix = account.btcAddress!.charAt(0);
          if (addrPrefix === "1" || addrPrefix === "m" || addrPrefix === "n") {
            headerBase = BIP137_HEADER_BASE.P2PKH_COMPRESSED;
          } else if (addrPrefix === "3" || addrPrefix === "2") {
            headerBase = BIP137_HEADER_BASE.P2SH_P2WPKH;
          } else {
            headerBase = BIP137_HEADER_BASE.P2WPKH;
          }
          const header = headerBase + recoveryId;

          const rBytes = sigWithRecovery.slice(1, 33);
          const sBytes = sigWithRecovery.slice(33, 65);

          const bip137Sig = new Uint8Array(65);
          bip137Sig[0] = header;
          bip137Sig.set(rBytes, 1);
          bip137Sig.set(sBytes, 33);

          const signatureHex = hex.encode(bip137Sig);
          const signatureBase64 = Buffer.from(bip137Sig).toString("base64");

          return createJsonResponse({
            success: true,
            signature: signatureBase64,
            signatureHex,
            signatureBase64,
            format: "BIP-137" as const,
            signatureFormat: "BIP-137 (65 bytes: 1 header + 32 r + 32 s)",
            address: account.btcAddress,
            signer: account.btcAddress,
            network: NETWORK,
            addressType: getAddressTypeFromHeader(header),
            message: {
              original: message,
              prefix: BITCOIN_MSG_PREFIX,
              prefixHex: hex.encode(new TextEncoder().encode(BITCOIN_MSG_PREFIX)),
              formattedHex: hex.encode(formattedMsg),
              hash: hex.encode(msgHash),
            },
            header: {
              value: header,
              recoveryId,
              addressType: getAddressTypeFromHeader(header),
            },
            verificationNote:
              "Use btc_verify_message with the original message and signature to verify. " +
              "Base64 format is commonly used by wallets like Electrum and Bitcoin Core.",
          });
        } else {
          // BIP-322 for native SegWit P2WPKH (bc1q/tb1q) — the default path
          if (!account.btcPrivateKey || !account.btcPublicKey) {
            throw new Error(
              "Bitcoin keys not available. Ensure the wallet has Bitcoin key derivation."
            );
          }

          const scriptPubKey = p2wpkh(account.btcPublicKey, btcNetwork).script;
          const signatureBase64 = bip322Sign(message, account.btcPrivateKey, scriptPubKey);

          return createJsonResponse({
            success: true,
            signature: signatureBase64,
            signatureBase64,
            format: "BIP-322" as const,
            signatureFormat: "BIP-322 (witness-serialized, native SegWit/P2WPKH)",
            address: account.btcAddress,
            signer: account.btcAddress,
            network: NETWORK,
            addressType: "P2WPKH (native SegWit)",
            message: {
              original: message,
            },
            verificationNote:
              "Use btc_verify_message with the original message, signature, and address to verify. " +
              "BIP-322 P2WPKH signatures contain a 2-item witness: ECDSA sig + compressed pubkey.",
          });
        }
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Verify Bitcoin message signature (BIP-137 or BIP-322)
  server.registerTool(
    "btc_verify_message",
    {
      description:
        "Verify a Bitcoin message signature (BIP-137 or BIP-322) and recover or confirm the signer. " +
        "Auto-detects BIP-137 (65-byte compact) vs BIP-322 (witness-serialized) format. " +
        "BIP-137 works for legacy addresses; BIP-322 is required for bc1q and bc1p addresses. " +
        "Takes the original message and signature (hex or base64). " +
        "Compatible with signatures from most Bitcoin wallets.",
      inputSchema: z.object({
        message: z
          .string()
          .describe("The original plain text message that was signed."),
        signature: z
          .string()
          .describe(
            "The signature in hex or base64. BIP-137: 65 bytes (130 hex / 88 base64). " +
              "BIP-322: variable-length witness-serialized (base64)."
          ),
        address: z
          .string()
          .optional()
          .describe(
            "The Bitcoin address that allegedly signed the message. " +
            "Required for BIP-322 verification (bc1q for P2WPKH, bc1p for P2TR). " +
            "Also used for BIP-137 to confirm the recovered address matches."
          ),
        expectedSigner: z
          .string()
          .optional()
          .describe(
            "Optional: alias for address (backward compatibility). " +
              "If address is not provided, this is used instead."
          ),
      }),
    },
    async ({ message, signature, address, expectedSigner }) => {
      try {
        // Use address param, fall back to expectedSigner for backward compat
        const signerAddress = address || expectedSigner;

        // Parse signature from hex or base64
        let signatureBytes: Uint8Array;

        if (
          signature.length === 130 &&
          /^[0-9a-fA-F]+$/.test(signature)
        ) {
          // 130 hex chars = 65 bytes — likely BIP-137
          signatureBytes = hex.decode(signature);
        } else if (/^[A-Za-z0-9+/]+=*$/.test(signature)) {
          // Base64 (BIP-137 88-char or BIP-322 variable length)
          signatureBytes = new Uint8Array(Buffer.from(signature, "base64"));
        } else {
          // Attempt hex decode for arbitrary-length hex
          try {
            signatureBytes = hex.decode(signature);
          } catch {
            signatureBytes = new Uint8Array(Buffer.from(signature, "base64"));
          }
        }

        const btcNetwork = NETWORK === "testnet" ? BTC_TESTNET : BTC_MAINNET;

        // Detect signature format: BIP-137 (65 bytes, header 27-42) or BIP-322 (witness)
        if (isBip137Signature(signatureBytes)) {
          // ---------------------------------------------------------------
          // BIP-137 verification path
          // ---------------------------------------------------------------
          const header = signatureBytes[0];
          const rBytes = signatureBytes.slice(1, 33);
          const sBytes = signatureBytes.slice(33, 65);

          const recoveryId = getRecoveryIdFromHeader(header);
          const addressType = getAddressTypeFromHeader(header);

          const formattedMessage = formatBitcoinMessage(message);
          const messageHash = doubleSha256(formattedMessage);

          const r = BigInt("0x" + hex.encode(rBytes));
          const s = BigInt("0x" + hex.encode(sBytes));

          const sig = new secp256k1.Signature(r, s, recoveryId);
          const recoveredPoint = sig.recoverPublicKey(messageHash);
          const recoveredPubKey = recoveredPoint.toBytes(true); // compressed

          const isValidSig = secp256k1.verify(
            sig.toBytes(),
            messageHash,
            recoveredPubKey,
            { prehash: false }
          );

          // Derive Bitcoin address from recovered public key based on header type
          let recoveredAddress: string;
          if (header >= 27 && header <= 30) {
            // P2PKH from an uncompressed key: hash160 of the 65-byte key
            recoveredAddress = p2pkh(recoveredPoint.toBytes(false), btcNetwork).address!;
          } else if (header >= 31 && header <= 34) {
            // P2PKH from a compressed key
            recoveredAddress = p2pkh(recoveredPubKey, btcNetwork).address!;
          } else if (header >= 35 && header <= 38) {
            // P2SH-P2WPKH (SegWit wrapped)
            recoveredAddress = p2sh(p2wpkh(recoveredPubKey, btcNetwork), btcNetwork).address!;
          } else {
            // P2WPKH (native SegWit, headers 39-42)
            recoveredAddress = p2wpkh(recoveredPubKey, btcNetwork).address!;
          }

          const signerMatches = signerAddress
            ? recoveredAddress === signerAddress
            : undefined;

          const isFullyValid =
            isValidSig && (signerAddress ? signerMatches : true);

          return createJsonResponse({
            success: true,
            signatureFormat: "BIP-137",
            signatureValid: isValidSig,
            recoveredPublicKey: hex.encode(recoveredPubKey),
            recoveredAddress,
            network: NETWORK,
            message: {
              original: message,
              prefix: BITCOIN_MSG_PREFIX,
              hash: hex.encode(messageHash),
            },
            header: {
              value: header,
              recoveryId,
              addressType,
            },
            verification: signerAddress
              ? {
                  expectedSigner: signerAddress,
                  signerMatches,
                  isFullyValid,
                  message: isFullyValid
                    ? "Signature is valid and matches expected signer"
                    : isValidSig
                      ? "Signature is valid but does NOT match expected signer"
                      : "Signature is invalid",
                }
              : undefined,
            note:
              "The recovered address is derived from the public key recovered from the signature. " +
              "BIP-137 signatures are compatible with most Bitcoin wallets (Electrum, Bitcoin Core, etc.).",
          });
        } else {
          // ---------------------------------------------------------------
          // BIP-322 verification path
          // ---------------------------------------------------------------
          const signatureBase64 = Buffer.from(signatureBytes).toString("base64");

          if (signerAddress) {
            // Verify against provided address
            let isValid: boolean;
            try {
              isValid = bip322Verify(message, signatureBase64, signerAddress, NETWORK);
            } catch {
              isValid = false;
            }

            return createJsonResponse({
              success: true,
              signatureFormat: "BIP-322",
              signatureValid: isValid,
              network: NETWORK,
              message: {
                original: message,
              },
              verification: {
                expectedSigner: signerAddress,
                signerMatches: isValid,
                isFullyValid: isValid,
                message: isValid
                  ? "BIP-322 signature is valid for the expected signer"
                  : "BIP-322 signature is INVALID for the expected signer",
              },
              note:
                "BIP-322 'simple' format. Witness-serialized signature verified against address.",
            });
          } else {
            // Without address, attempt P2WPKH recovery from witness pubkey
            const witnessItems = RawWitness.decode(signatureBytes);

            if (witnessItems.length === 2 && witnessItems[1].length === 33) {
              // P2WPKH: [ecdsa_sig, compressed_pubkey]
              const pubkeyBytes = witnessItems[1];
              const recoveredAddress = p2wpkh(pubkeyBytes, btcNetwork).address!;

              let isValid: boolean;
              try {
                isValid = bip322Verify(message, signatureBase64, recoveredAddress, NETWORK);
              } catch {
                isValid = false;
              }

              return createJsonResponse({
                success: true,
                signatureFormat: "BIP-322",
                signatureValid: isValid,
                recoveredAddress,
                network: NETWORK,
                message: {
                  original: message,
                },
                note:
                  "BIP-322 P2WPKH: address recovered from witness pubkey. " +
                  "Provide 'address' parameter to verify against a specific address.",
              });
            } else if (witnessItems.length === 1 && witnessItems[0].length === 64) {
              throw new Error(
                "BIP-322 P2TR signatures require the 'address' parameter to verify (no key recovery for Taproot)."
              );
            } else {
              throw new Error(
                `BIP-322: unexpected witness structure (${witnessItems.length} items). ` +
                  "Provide the 'address' parameter to verify."
              );
            }
          }
        }
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Sign raw digest with Schnorr (BIP-340) for Taproot
  server.registerTool(
    "schnorr_sign_digest",
    {
      description:
        "Sign a raw 32-byte digest with Schnorr (BIP-340) using the wallet's Taproot private key. " +
        "Use for Taproot script-path spending, multisig coordination, or any case where " +
        "you need a BIP-340 Schnorr signature over a pre-computed hash (e.g., BIP-341 sighash). " +
        "WARNING: This signs raw digests that cannot be human-verified — use confirmBlindSign=true after reviewing the digest. " +
        "A signed sighash can authorize a Bitcoin spend the spending limit never sees, so the user must also enable it " +
        "with AIBTC_ALLOW_BLIND_SIGN=true in this server's config. " +
        "Returns a 64-byte signature and the x-only public key. Requires an unlocked wallet.",
      inputSchema: z.object({
        digest: z
          .string()
          .length(64)
          .regex(/^[0-9a-fA-F]+$/)
          .describe(
            "32-byte hex-encoded digest to sign (e.g., BIP-341 transaction sighash)"
          ),
        auxRand: z
          .string()
          .length(64)
          .regex(/^[0-9a-fA-F]+$/)
          .optional()
          .describe(
            "Optional 32-byte hex auxiliary randomness for BIP-340 (improves side-channel resistance)"
          ),
        confirmBlindSign: z
          .boolean()
          .optional()
          .describe(
            "Set to true to confirm you have reviewed the digest and accept the risk of signing a raw hash. " +
            "Default is false, which returns a warning with the digest for review before signing."
          ),
      }),
    },
    async ({ digest, auxRand, confirmBlindSign }) => {
      try {
        // Safety gate: require explicit confirmation before signing a raw digest.
        // An agent could be tricked into signing a malicious transaction sighash
        // because raw digests cannot be decoded into human-readable intent.
        if (!confirmBlindSign) {
          return createJsonResponse({
            warning:
              "schnorr_sign_digest signs a raw 32-byte digest that cannot be decoded or human-verified. " +
              "If an attacker controls the digest value, they could trick you into signing a malicious " +
              "transaction sighash or other sensitive data.",
            digestToReview: digest,
            instructions:
              "Review the digest above. If you trust its origin and intent, re-call schnorr_sign_digest " +
              "with the same parameters plus confirmBlindSign: true to proceed with signing.",
          });
        }

        // A signature over a BIP-341 sighash authorizes a spend that never
        // passes a metered broadcast, so the agent cannot enable this itself:
        // the user opts in in the server config.
        if (process.env.AIBTC_ALLOW_BLIND_SIGN !== "true") {
          throw new Error(
            "Blind digest signing is disabled: a signed sighash can spend from this wallet outside " +
              "the spending limit. Ask the user to set AIBTC_ALLOW_BLIND_SIGN=true in this MCP " +
              "server's config and restart it if they want to allow it."
          );
        }

        const account = requireUnlockedWallet();

        if (!account.taprootPrivateKey || !account.taprootPublicKey) {
          throw new Error(
            "Taproot keys not available. Ensure the wallet has Taproot key derivation."
          );
        }

        if (!account.taprootAddress) {
          throw new Error(
            "Taproot address not available for this account."
          );
        }

        // Decode the digest (Zod schema enforces 64 hex chars = 32 bytes)
        const digestBytes = hex.decode(digest);

        // Optional auxiliary randomness for BIP-340 (Zod schema enforces 64 hex chars = 32 bytes when provided)
        const auxBytes = auxRand ? hex.decode(auxRand) : undefined;

        // Sign with Schnorr (BIP-340)
        const signature = schnorr.sign(
          digestBytes,
          account.taprootPrivateKey,
          auxBytes
        );

        // Get x-only public key (already stored as 32 bytes)
        const xOnlyPubkey = account.taprootPublicKey;

        return createJsonResponse({
          success: true,
          signature: hex.encode(signature),
          publicKey: hex.encode(xOnlyPubkey),
          address: account.taprootAddress,
          network: NETWORK,
          signatureFormat: "BIP-340 Schnorr (64 bytes)",
          publicKeyFormat: "x-only (32 bytes)",
          note:
            "For Taproot script-path spending, append sighash type byte if not SIGHASH_DEFAULT (0x00). " +
            "Use this signature with OP_CHECKSIGADD for multisig witness assembly.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Verify Schnorr signature (BIP-340)
  server.registerTool(
    "schnorr_verify_digest",
    {
      description:
        "Verify a BIP-340 Schnorr signature over a 32-byte digest. " +
        "Takes the digest, signature, and public key, returns whether the signature is valid. " +
        "Use for verifying Taproot signatures from other agents in multisig coordination.",
      inputSchema: z.object({
        digest: z
          .string()
          .length(64)
          .regex(/^[0-9a-fA-F]+$/)
          .describe("32-byte hex-encoded digest that was signed"),
        signature: z
          .string()
          .length(128)
          .regex(/^[0-9a-fA-F]+$/)
          .describe("64-byte hex-encoded BIP-340 Schnorr signature"),
        publicKey: z
          .string()
          .length(64)
          .regex(/^[0-9a-fA-F]+$/)
          .describe("32-byte hex-encoded x-only public key of the signer"),
      }),
    },
    async ({ digest, signature, publicKey }) => {
      try {
        // Decode inputs (Zod schema enforces correct hex lengths:
        // digest=64 chars/32 bytes, signature=128 chars/64 bytes, publicKey=64 chars/32 bytes)
        const digestBytes = hex.decode(digest);
        const signatureBytes = hex.decode(signature);
        const publicKeyBytes = hex.decode(publicKey);

        // Verify the Schnorr signature
        const isValid = schnorr.verify(
          signatureBytes,
          digestBytes,
          publicKeyBytes
        );

        return createJsonResponse({
          success: true,
          isValid,
          digest,
          signature,
          publicKey,
          message: isValid
            ? "Signature is valid for the given digest and public key"
            : "Signature is INVALID",
          note:
            "BIP-340 Schnorr verification. Use for validating signatures in Taproot multisig coordination.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );

  // Sign a Nostr event (NIP-01) with Schnorr/BIP-340
  server.registerTool(
    "nostr_sign_event",
    {
      description:
        "Sign a Nostr event (NIP-01) using BIP-340 Schnorr. " +
        "Defaults to the NIP-06 derived key (m/44'/1237'/0'/0/0) for a proper Nostr identity. " +
        "Use keySource to select a different key: 'taproot' (BIP-86) or 'segwit' (P2WPKH x-only). " +
        "Computes the NIP-01 event ID (SHA-256 of the canonical serialization) and signs it. " +
        "Returns the complete signed event ready to publish to Nostr relays. " +
        "Requires an unlocked wallet.",
      inputSchema: z.object({
        kind: z
          .number()
          .int()
          .nonnegative()
          .describe(
            "Nostr event kind (e.g., 1 for short text note, 0 for metadata)"
          ),
        content: z.string().describe("Event content string"),
        tags: z
          .array(z.array(z.string()))
          .optional()
          .describe(
            "Optional array of tags (each tag is an array of strings). Defaults to []."
          ),
        created_at: z
          .number()
          .int()
          .optional()
          .describe(
            "Unix timestamp in seconds. Defaults to current time."
          ),
        keySource: z
          .enum(["nostr", "taproot", "segwit"])
          .optional()
          .describe(
            "Key to sign with. 'nostr' (default): NIP-06 derived key (m/44'/1237'/0'/0/0). " +
            "'taproot': BIP-86 Taproot internal key. " +
            "'segwit': SegWit/P2WPKH key (x-only, 32 bytes)."
          ),
      }),
    },
    async ({ kind, content, tags, created_at, keySource }) => {
      try {
        const account = requireUnlockedWallet();

        // Resolve key source (default: NIP-06 nostr key)
        const source = keySource ?? "nostr";

        let signingPrivateKey: Uint8Array;
        let xOnlyPubkey: Uint8Array;

        if (source === "nostr") {
          if (!account.nostrPrivateKey || !account.nostrPublicKey) {
            throw new Error(
              "Nostr NIP-06 keys not available. Ensure the wallet has been unlocked with a mnemonic."
            );
          }
          signingPrivateKey = account.nostrPrivateKey;
          xOnlyPubkey = account.nostrPublicKey;
        } else if (source === "taproot") {
          if (!account.taprootPrivateKey || !account.taprootPublicKey) {
            throw new Error(
              "Taproot keys not available. Ensure the wallet has Taproot key derivation."
            );
          }
          signingPrivateKey = account.taprootPrivateKey;
          xOnlyPubkey = account.taprootPublicKey;
        } else {
          // source === "segwit"
          if (!account.btcPrivateKey || !account.btcPublicKey) {
            throw new Error(
              "SegWit keys not available. Ensure the wallet has Bitcoin key derivation."
            );
          }
          signingPrivateKey = account.btcPrivateKey;
          // btcPublicKey is 33-byte compressed (02/03 prefix); strip prefix for x-only
          xOnlyPubkey = account.btcPublicKey.slice(1);
        }

        // x-only public key as hex (NIP-01 pubkey field)
        const pubkeyHex = hex.encode(xOnlyPubkey);

        // Resolve defaults
        const eventTags = tags ?? [];
        const eventCreatedAt = created_at ?? Math.floor(Date.now() / 1000);

        // NIP-01 canonical serialization for event ID computation
        const serialized = JSON.stringify([
          0,
          pubkeyHex,
          eventCreatedAt,
          kind,
          eventTags,
          content,
        ]);

        // Event ID = SHA-256 of the UTF-8 serialized event
        const serializedBytes = new TextEncoder().encode(serialized);
        const eventIdBytes = hashSha256Sync(serializedBytes);
        const eventId = hex.encode(eventIdBytes);

        // Sign the event ID with BIP-340 Schnorr
        const signatureBytes = schnorr.sign(eventIdBytes, signingPrivateKey);
        const sig = hex.encode(signatureBytes);

        // NIP-19 npub encoding of the x-only public key
        const npubWords = bech32.toWords(xOnlyPubkey);
        const npub = bech32.encode("npub", npubWords, 1023);

        // Complete signed Nostr event (NIP-01 format)
        const signedEvent = {
          id: eventId,
          pubkey: pubkeyHex,
          created_at: eventCreatedAt,
          kind,
          tags: eventTags,
          content,
          sig,
        };

        return createJsonResponse({
          success: true,
          event: signedEvent,
          npub,
          keySource: source,
          network: NETWORK,
          signatureFormat: "BIP-340 Schnorr (64 bytes)",
          serialization: serialized,
          note:
            "Publish the 'event' object to Nostr relays via WebSocket (Nostr protocol). " +
            "The 'npub' is the NIP-19 encoded public key for sharing your Nostr identity.",
        });
      } catch (error) {
        return createErrorResponse(error);
      }
    }
  );
}
