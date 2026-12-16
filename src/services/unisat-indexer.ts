/**
 * Unisat Indexer Service
 *
 * Provides rune and inscription indexing via Unisat Open API:
 * - Mainnet: https://open-api.unisat.io
 * - Testnet: https://open-api-testnet.unisat.io
 *
 * Auth: Authorization: Bearer ${UNISAT_API_KEY}
 */

import type { Network } from "../config/networks.js";
import type { UTXO } from "./mempool-api.js";
import { MempoolApi } from "./mempool-api.js";

// ---------------------------------------------------------------------------
// Unisat API types
// ---------------------------------------------------------------------------

/** One entry of Unisat `/v1/indexer/address/{address}/inscription-data` (fields this server reads). */
export interface UnisatInscription {
  inscriptionId: string;
  inscriptionNumber: number;
  address: string;
  /** The UTXO that currently holds the inscription. */
  utxo: { txid: string; vout: number; satoshi: number };
  contentType: string;
  contentLength: number;
  offset: number;
  /** Block height of the inscribing transaction (Unisat reports 4194303 while unconfirmed). */
  height: number;
  /** Seconds since epoch; 0 while unconfirmed. */
  timestamp: number;
}

/**
 * The outpoint holding an inscription. Throws when Unisat sends none: a UTXO
 * that cannot be matched must not be classified as safe to spend.
 */
export function inscriptionOutpoint(ins: UnisatInscription): string {
  if (!ins.utxo || typeof ins.utxo.txid !== "string" || typeof ins.utxo.vout !== "number") {
    throw new Error(
      `Unisat returned inscription ${ins.inscriptionId} without its UTXO (utxo.txid/utxo.vout); cannot tell which outputs are safe to spend.`
    );
  }
  return `${ins.utxo.txid}:${ins.utxo.vout}`;
}

interface UnisatInscriptionDataResponse {
  code: number;
  msg: string;
  data: {
    cursor: number;
    total: number;
    totalConfirmed: number;
    totalUnconfirmed: number;
    totalUnconfirmedSpend: number;
    inscription: UnisatInscription[];
  };
}

export interface UnisatRuneBalance {
  rune: string;
  runeid: string;
  spacedRune: string;
  amount: string;
  symbol: string;
  divisibility: number;
}

interface UnisatRuneBalanceResponse {
  code: number;
  msg: string;
  data: {
    start: number;
    total: number;
    detail: UnisatRuneBalance[];
  };
}

export interface UnisatRuneUtxo {
  txid: string;
  vout: number;
  satoshi: number;
  scriptType: string;
  scriptPk: string;
  codeType: number;
  address: string;
  height: number;
  idx: number;
  isOpInRBF: boolean;
  isSpent: boolean;
  runes: {
    rune: string;
    runeid: string;
    spacedRune: string;
    amount: string;
    symbol: string;
    divisibility: number;
  }[];
}

interface UnisatRuneUtxoResponse {
  code: number;
  msg: string;
  data: {
    start: number;
    total: number;
    utxo: UnisatRuneUtxo[];
  };
}

export interface ClassifiedUtxos {
  /** Cardinal UTXOs — safe to spend (no inscriptions or runes) */
  cardinal: UTXO[];
  /** Inscription UTXOs — contain ordinal inscriptions */
  inscription: UTXO[];
  /** Rune UTXOs — contain rune balances */
  rune: UTXO[];
}

export class UnisatApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "UnisatApiError";
  }
}

const UNISAT_TIMEOUT_MS = 15_000;

/**
 * Append actionable UNISAT_API_KEY setup guidance when Unisat rejects a request
 * with 401/403/429 (or rate-limit/auth messages).
 */
function formatUnisatHttpError(status: number, statusText: string, body: string): string {
  const base = `Unisat API error: ${status} ${statusText} - ${body}`;
  const hasKey = Boolean(process.env.UNISAT_API_KEY?.trim());
  if (status === 401 || status === 403 || status === 429) {
    return hasKey
      ? `${base}. Check that UNISAT_API_KEY (MCP client env) is valid and within its rate limit (https://developer.unisat.io).`
      : `${base}. Set UNISAT_API_KEY in the MCP client's env (get a key at https://developer.unisat.io) for authenticated access and higher rate limits.`;
  }
  return base;
}

// ---------------------------------------------------------------------------
// UnisatIndexer
// ---------------------------------------------------------------------------

export class UnisatIndexer {
  private readonly network: Network;
  private readonly mempoolApi: MempoolApi;
  private readonly apiBase: string;

  constructor(network: Network) {
    this.network = network;
    this.mempoolApi = new MempoolApi(network);
    this.apiBase =
      network === "mainnet"
        ? "https://open-api.unisat.io"
        : "https://open-api-testnet.unisat.io";
  }

  private headers(): HeadersInit {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (process.env.UNISAT_API_KEY) {
      headers["Authorization"] = `Bearer ${process.env.UNISAT_API_KEY}`;
    }
    return headers;
  }

  // -------------------------------------------------------------------------
  // Runes
  // -------------------------------------------------------------------------

  /**
   * Get rune balances for a Bitcoin address.
   */
  async getRuneBalances(address: string): Promise<UnisatRuneBalance[]> {
    const all: UnisatRuneBalance[] = [];
    let start = 0;
    const limit = 100;

    while (true) {
      const url = `${this.apiBase}/v1/indexer/address/${address}/runes/balance-list?start=${start}&limit=${limit}`;
      const response = await fetch(url, {
        headers: this.headers(),
        signal: AbortSignal.timeout(UNISAT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "Unknown error");
        throw new UnisatApiError(
          formatUnisatHttpError(response.status, response.statusText, errorText),
          response.status
        );
      }

      const json = (await response.json()) as UnisatRuneBalanceResponse;

      if (json.code !== 0) {
        throw new UnisatApiError(`Unisat API error: ${json.msg}`, json.code);
      }

      if (json.data.detail.length === 0 && all.length < json.data.total) {
        throw new UnisatApiError(
          `Unisat reported ${json.data.total} results but returned an empty page after ${all.length}`,
          0
        );
      }
      all.push(...json.data.detail);

      if (all.length >= json.data.total) {
        break;
      }

      // Advance by what came back: Unisat may return fewer than `limit`.
      start += json.data.detail.length;
    }

    return all;
  }

  /**
   * Get rune-bearing UTXOs for a specific rune on a Bitcoin address.
   */
  async getRuneUtxos(address: string, runeid: string): Promise<UnisatRuneUtxo[]> {
    const all: UnisatRuneUtxo[] = [];
    let start = 0;
    const limit = 100;

    while (true) {
      const url = `${this.apiBase}/v1/indexer/address/${address}/runes/${runeid}/utxo?start=${start}&limit=${limit}`;
      const response = await fetch(url, {
        headers: this.headers(),
        signal: AbortSignal.timeout(UNISAT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "Unknown error");
        throw new UnisatApiError(
          formatUnisatHttpError(response.status, response.statusText, errorText),
          response.status
        );
      }

      const json = (await response.json()) as UnisatRuneUtxoResponse;

      if (json.code !== 0) {
        throw new UnisatApiError(`Unisat API error: ${json.msg}`, json.code);
      }

      if (json.data.utxo.length === 0 && all.length < json.data.total) {
        throw new UnisatApiError(
          `Unisat reported ${json.data.total} results but returned an empty page after ${all.length}`,
          0
        );
      }
      all.push(...json.data.utxo);

      if (all.length >= json.data.total) {
        break;
      }

      // Advance by what came back: Unisat may return fewer than `limit`.
      start += json.data.utxo.length;
    }

    return all;
  }

  /**
   * Get all rune-bearing UTXOs for all runes on a Bitcoin address.
   */
  async getAllRuneUtxos(address: string): Promise<UnisatRuneUtxo[]> {
    const balances = await this.getRuneBalances(address);
    const allUtxos: UnisatRuneUtxo[] = [];

    for (const balance of balances) {
      const utxos = await this.getRuneUtxos(address, balance.runeid);
      allUtxos.push(...utxos);
    }

    return allUtxos;
  }

  // -------------------------------------------------------------------------
  // Inscriptions
  // -------------------------------------------------------------------------

  /**
   * Get all inscriptions for a Bitcoin address via Unisat API.
   */
  async getInscriptionsForAddress(address: string): Promise<UnisatInscription[]> {
    const all: UnisatInscription[] = [];
    let cursor = 0;
    const size = 100;

    while (true) {
      const url = `${this.apiBase}/v1/indexer/address/${address}/inscription-data?cursor=${cursor}&size=${size}`;
      const response = await fetch(url, {
        headers: this.headers(),
        signal: AbortSignal.timeout(UNISAT_TIMEOUT_MS),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "Unknown error");
        throw new UnisatApiError(
          formatUnisatHttpError(response.status, response.statusText, errorText),
          response.status
        );
      }

      const json = (await response.json()) as UnisatInscriptionDataResponse;

      if (json.code !== 0) {
        throw new UnisatApiError(`Unisat API error: ${json.msg}`, json.code);
      }

      if (json.data.inscription.length === 0 && all.length < json.data.total) {
        throw new UnisatApiError(
          `Unisat reported ${json.data.total} results but returned an empty page after ${all.length}`,
          0
        );
      }
      all.push(...json.data.inscription);

      if (all.length >= json.data.total) {
        break;
      }

      // Advance by what came back: Unisat may return fewer than `size`.
      cursor += json.data.inscription.length;
    }

    return all;
  }

  /**
   * One inscription's info (content type, length, height, timestamp...).
   */
  async getInscriptionInfo(inscriptionId: string): Promise<UnisatInscription> {
    const url = `${this.apiBase}/v1/indexer/inscription/info/${encodeURIComponent(inscriptionId)}`;
    const response = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(UNISAT_TIMEOUT_MS),
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      throw new UnisatApiError(
        formatUnisatHttpError(response.status, response.statusText, errorText),
        response.status
      );
    }
    const json = (await response.json()) as { code: number; msg: string; data: UnisatInscription | null };
    if (json.code !== 0 || !json.data) {
      throw new UnisatApiError(`Unisat API error: ${json.msg}`, json.code);
    }
    return json.data;
  }

  /**
   * An inscription's raw content as text. Unisat answers an unknown or invalid
   * id with HTTP 200 and a JSON error body ({code:-1, msg, data:null}), so that
   * shape is reported as the error it is.
   */
  async getInscriptionContent(inscriptionId: string): Promise<string> {
    const url = `${this.apiBase}/v1/indexer/inscription/content/${encodeURIComponent(inscriptionId)}`;
    const response = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(UNISAT_TIMEOUT_MS),
    });
    const body = await response.text();
    if (!response.ok) {
      throw new UnisatApiError(
        formatUnisatHttpError(response.status, response.statusText, body),
        response.status
      );
    }
    if ((response.headers.get("content-type") ?? "").startsWith("application/json")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return body;
      }
      // Inscription content can be any JSON, including null or a number.
      if (parsed === null || typeof parsed !== "object") return body;
      const err = parsed as { code?: unknown; msg?: unknown; data?: unknown };
      if (typeof err.code === "number" && err.code !== 0 && typeof err.msg === "string" && err.data === null) {
        throw new UnisatApiError(`Unisat API error: ${err.msg}`, err.code);
      }
    }
    return body;
  }

  // -------------------------------------------------------------------------
  // UTXO Classification
  // -------------------------------------------------------------------------

  /**
   * Classify UTXOs into cardinal, inscription, and rune categories.
   */
  async classifyUtxos(address: string): Promise<ClassifiedUtxos> {
    const [utxos, inscriptions, runeUtxos] = await Promise.all([
      this.mempoolApi.getUtxos(address),
      this.getInscriptionsForAddress(address),
      this.getAllRuneUtxos(address),
    ]);

    const inscriptionOutputs = new Set<string>(
      inscriptions.map(inscriptionOutpoint)
    );
    const runeOutputs = new Set<string>(
      runeUtxos.map((u) => `${u.txid}:${u.vout}`)
    );

    const cardinal: UTXO[] = [];
    const inscription: UTXO[] = [];
    const rune: UTXO[] = [];

    for (const utxo of utxos) {
      const outputRef = `${utxo.txid}:${utxo.vout}`;
      if (inscriptionOutputs.has(outputRef)) {
        inscription.push(utxo);
      } else if (runeOutputs.has(outputRef)) {
        rune.push(utxo);
      } else {
        cardinal.push(utxo);
      }
    }

    return { cardinal, inscription, rune };
  }

  /**
   * Classify a pre-fetched UTXO list without re-fetching from mempool.space.
   * Use when the caller already holds the full UTXO set (e.g. after a Styx
   * prepareTransaction call) — saves one network round-trip.
   */
  async classifyUtxosFromList(
    address: string,
    utxos: UTXO[]
  ): Promise<ClassifiedUtxos> {
    const [inscriptions, runeUtxos] = await Promise.all([
      this.getInscriptionsForAddress(address),
      this.getAllRuneUtxos(address),
    ]);

    const inscriptionOutputs = new Set<string>(
      inscriptions.map(inscriptionOutpoint)
    );
    const runeOutputs = new Set<string>(
      runeUtxos.map((u) => `${u.txid}:${u.vout}`)
    );

    const cardinal: UTXO[] = [];
    const inscription: UTXO[] = [];
    const rune: UTXO[] = [];

    for (const utxo of utxos) {
      const outputRef = `${utxo.txid}:${utxo.vout}`;
      if (inscriptionOutputs.has(outputRef)) {
        inscription.push(utxo);
      } else if (runeOutputs.has(outputRef)) {
        rune.push(utxo);
      } else {
        cardinal.push(utxo);
      }
    }

    return { cardinal, inscription, rune };
  }

  /**
   * Get cardinal UTXOs (safe to spend — no inscriptions or runes).
   */
  async getCardinalUtxos(address: string): Promise<UTXO[]> {
    const classified = await this.classifyUtxos(address);
    return classified.cardinal;
  }

  /**
   * Get UTXOs that contain inscriptions or runes (do not spend).
   * Returned in a stable order: inscription UTXOs first, then rune UTXOs.
   */
  async getOrdinalUtxos(address: string): Promise<UTXO[]> {
    const classified = await this.classifyUtxos(address);
    return [...classified.inscription, ...classified.rune];
  }
}
