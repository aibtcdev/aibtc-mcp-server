import {
  ClarityValue,
  stringAsciiCV,
  stringUtf8CV,
  intCV,
  uintCV,
  boolCV,
  principalCV,
  bufferCV,
  listCV,
  tupleCV,
  noneCV,
  someCV,
  cvToString,
  cvToJSON,
  deserializeCV,
  serializeCV,
} from "@stacks/transactions";
import { isStacksPrincipal } from "../utils/stacks-address.js";

/**
 * A JSON number past 2^53 was already rounded when it was parsed, so the value
 * signed would differ from the one written: such amounts must be strings.
 */
function safeInteger(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `${value} is beyond the exact range of a JSON number (±${Number.MAX_SAFE_INTEGER}); ` +
        `pass it as a decimal string, e.g. {"type":"uint","value":"<digits>"}.`
    );
  }
  return value;
}

/**
 * Parse a uint/int type-hint value. Accepts an integer number or a non-empty
 * decimal string; BigInt() alone would turn true into 1n and "" into 0n.
 */
export function parseIntegerHint(value: unknown, typeName: string): bigint {
  if (typeof value === "number" && Number.isInteger(value)) {
    return BigInt(safeInteger(value));
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return BigInt(value);
  }
  throw new Error(`${typeName} type requires an integer number or decimal string`);
}

/**
 * Parse a JSON argument into a ClarityValue
 * Supports: string, number, boolean, principal, buffer, list, tuple, optional
 */
export function parseArgToClarityValue(arg: unknown): ClarityValue {
  if (arg === null || arg === undefined) {
    return noneCV();
  }

  if (typeof arg === "boolean") {
    return boolCV(arg);
  }

  if (typeof arg === "number") {
    if (Number.isInteger(arg)) {
      safeInteger(arg);
      return arg >= 0 ? uintCV(arg) : intCV(arg);
    }
    throw new Error("Floating point numbers not supported in Clarity");
  }

  if (typeof arg === "string") {
    // A valid address or contract principal is passed as a principal.
    if (isStacksPrincipal(arg)) {
      return principalCV(arg);
    }
    // Default to string-utf8
    return stringUtf8CV(arg);
  }

  if (Buffer.isBuffer(arg) || arg instanceof Uint8Array) {
    return bufferCV(arg as Uint8Array);
  }

  if (Array.isArray(arg)) {
    return listCV(arg.map(parseArgToClarityValue));
  }

  if (typeof arg === "object") {
    const obj = arg as Record<string, unknown>;

    // {"type":"none"} carries no value
    if (obj.type === "none" && Object.keys(obj).length === 1) {
      return noneCV();
    }

    // Check for typed values with explicit type field
    if ("type" in obj && "value" in obj) {
      const typedArg = obj as { type: string; value: unknown };
      switch (typedArg.type) {
        case "uint":
          return uintCV(parseIntegerHint(typedArg.value, "uint"));
        case "int":
          return intCV(parseIntegerHint(typedArg.value, "int"));
        case "string-ascii":
          return stringAsciiCV(typedArg.value as string);
        case "string-utf8":
          return stringUtf8CV(typedArg.value as string);
        case "bool":
          // boolCV() is truthy-based, so check the type here: otherwise
          // {"type":"bool","value":"false"} would be sent on-chain as true.
          if (typeof typedArg.value !== "boolean") {
            throw new Error("bool type requires a boolean value");
          }
          return boolCV(typedArg.value);
        case "principal":
          return principalCV(typedArg.value as string);
        case "buff":
        case "buffer": {
          // Strip optional 0x/0X prefix — without this, Buffer.from("0x...", "hex")
          // silently produces an empty buffer (aibtcdev/landing-page#1012 Finding 2)
          const hexStr = (typedArg.value as string).replace(/^0x/i, "");
          // Buffer.from also stops at the first non-hex character or odd nibble
          if (!/^([0-9a-f]{2})*$/i.test(hexStr)) {
            throw new Error(`Invalid hex for buffer argument: "${typedArg.value}"`);
          }
          return bufferCV(Buffer.from(hexStr, "hex"));
        }
        case "none":
          return noneCV();
        case "some":
          return someCV(parseArgToClarityValue(typedArg.value));
        case "list":
          return listCV(
            (typedArg.value as unknown[]).map(parseArgToClarityValue)
          );
        case "tuple": {
          const tupleData: Record<string, ClarityValue> = {};
          for (const [key, val] of Object.entries(
            typedArg.value as Record<string, unknown>
          )) {
            tupleData[key] = parseArgToClarityValue(val);
          }
          return tupleCV(tupleData);
        }
        default:
          throw new Error(`Unknown type: ${typedArg.type}`);
      }
    }

    // Treat as tuple
    const tupleData: Record<string, ClarityValue> = {};
    for (const [key, val] of Object.entries(obj)) {
      tupleData[key] = parseArgToClarityValue(val);
    }
    return tupleCV(tupleData);
  }

  throw new Error(
    `Cannot convert argument to ClarityValue: ${JSON.stringify(arg)}`
  );
}

/**
 * Convert a ClarityValue to a human-readable string
 */
export function clarityToString(cv: ClarityValue): string {
  return cvToString(cv);
}

/**
 * Convert a ClarityValue to JSON
 */
export function clarityToJSON(cv: ClarityValue): unknown {
  return cvToJSON(cv);
}

/**
 * Serialize a ClarityValue to hex string
 */
export function serializeClarityValue(cv: ClarityValue): string {
  return Buffer.from(serializeCV(cv)).toString("hex");
}

/**
 * Deserialize a hex string to ClarityValue
 */
export function deserializeClarityValue(hex: string): ClarityValue {
  return deserializeCV(Buffer.from(hex, "hex"));
}

/**
 * Create a uint ClarityValue from a number or string
 */
export function createUint(value: number | string | bigint): ClarityValue {
  return uintCV(BigInt(value));
}

/**
 * Create an int ClarityValue from a number or string
 */
export function createInt(value: number | string | bigint): ClarityValue {
  return intCV(BigInt(value));
}

/**
 * Create a principal ClarityValue
 */
export function createPrincipal(address: string): ClarityValue {
  return principalCV(address);
}

/**
 * Create a string-ascii ClarityValue
 */
export function createStringAscii(str: string): ClarityValue {
  return stringAsciiCV(str);
}

/**
 * Create a string-utf8 ClarityValue
 */
export function createStringUtf8(str: string): ClarityValue {
  return stringUtf8CV(str);
}

/**
 * Create a bool ClarityValue
 */
export function createBool(value: boolean): ClarityValue {
  return boolCV(value);
}

/**
 * Create a buffer ClarityValue from hex string
 */
export function createBuffer(hex: string): ClarityValue {
  return bufferCV(Buffer.from(hex, "hex"));
}

/**
 * Create a list ClarityValue
 */
export function createList(items: ClarityValue[]): ClarityValue {
  return listCV(items);
}

/**
 * Create a tuple ClarityValue
 */
export function createTuple(data: Record<string, ClarityValue>): ClarityValue {
  return tupleCV(data);
}

/**
 * Create a none ClarityValue
 */
export function createNone(): ClarityValue {
  return noneCV();
}

/**
 * Create a some ClarityValue
 */
export function createSome(value: ClarityValue): ClarityValue {
  return someCV(value);
}
