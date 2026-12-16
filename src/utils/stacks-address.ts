import { z } from "zod";
import { validateStacksAddress } from "@stacks/transactions";

/**
 * A deployed contract name: a letter, then letters, digits, "-" or "_", at most
 * 128 characters. Narrower than @stacks/transactions isClarityName (which also
 * allows "/", "?", "<", "*"), so a principal is always one URL path segment.
 */
function isContractName(name: string): boolean {
  if (name.length === 0 || name.length > 128) return false;
  const isLetter = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
  if (!isLetter(name[0])) return false;
  for (const c of name) {
    if (!isLetter(c) && !(c >= "0" && c <= "9") && c !== "-" && c !== "_") return false;
  }
  return true;
}

/** A standard Stacks address, checksum included (SP/SM mainnet, ST/SN testnet). */
export function isStacksAddress(value: string): boolean {
  return validateStacksAddress(value);
}

/** A standard address or a contract principal (`<address>.<contract-name>`). */
export function isStacksPrincipal(value: string): boolean {
  const dot = value.indexOf(".");
  if (dot === -1) return isStacksAddress(value);
  return isStacksAddress(value.slice(0, dot)) && isContractName(value.slice(dot + 1));
}

/** A contract principal (`<address>.<contract-name>`). */
export function isContractPrincipal(value: string): boolean {
  return value.includes(".") && isStacksPrincipal(value);
}

const ADDRESS_HINT = "SP…/SM… mainnet, ST…/SN… testnet";

/** A standard Stacks address (single-sig or multisig, mainnet or testnet). */
export const stacksAddressSchema = z
  .string()
  .refine(isStacksAddress, `Expected a valid Stacks address (${ADDRESS_HINT})`);

/** A standard address or a contract principal (`<address>.<contract-name>`). */
export const stacksPrincipalSchema = z
  .string()
  .refine(
    isStacksPrincipal,
    `Expected a valid Stacks address (${ADDRESS_HINT}) or contract principal (<address>.<contract-name>)`
  );

/**
 * Encode a principal for use as ONE URL path segment. Validates again so a caller
 * that skips the input schema still cannot reach another route ("..", "/", "?", "#").
 */
export function principalPathSegment(principal: string): string {
  if (!isStacksPrincipal(principal)) {
    throw new Error(`Invalid Stacks principal: ${JSON.stringify(principal.slice(0, 80))}`);
  }
  return encodeURIComponent(principal);
}
