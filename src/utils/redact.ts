/**
 * Redact sensitive values from strings before logging
 */

/** Field names whose value is a secret, matched case-insensitively. */
const SENSITIVE_KEYS =
  "password|oldPassword|newPassword|mnemonic|secret|privateKey|apiKey|api_key|x-api-key|authorization|seed|wif";

const DOUBLE_QUOTED = new RegExp(`"([\\w-]*(?:${SENSITIVE_KEYS})[\\w-]*)"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "gi");
const SINGLE_QUOTED = new RegExp(`'([\\w-]*(?:${SENSITIVE_KEYS})[\\w-]*)'\\s*:\\s*'([^']*)'`, "gi");
const BARE_DOUBLE = new RegExp(`(${SENSITIVE_KEYS})\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`, "gi");
const BARE_SINGLE = new RegExp(`(${SENSITIVE_KEYS})\\s*:\\s*'([^']*)'`, "gi");
/** A string value that is nothing but 12-24 lowercase words: a BIP-39 phrase under any field name. */
const SEED_PHRASE_VALUE = /"[a-z]{3,8}(?: [a-z]{3,8}){11,23}"/g;

/**
 * Redacts sensitive values from JSON-like strings
 * Matches patterns like "password":"value", "mnemonic":"value", "secret":"value"
 * and replaces the value portion with [REDACTED]. A quoted value shaped like a
 * seed phrase is redacted under any field name.
 */
export function redactSensitive(input: string): string {
  return input
    .replace(DOUBLE_QUOTED, '"$1":"[REDACTED]"')
    .replace(SINGLE_QUOTED, "'$1':'[REDACTED]'")
    .replace(BARE_DOUBLE, '$1:"[REDACTED]"')
    .replace(BARE_SINGLE, "$1:'[REDACTED]'")
    .replace(SEED_PHRASE_VALUE, '"[REDACTED]"');
}
