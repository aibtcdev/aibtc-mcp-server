/**
 * Credential store service for aibtc-mcp-server.
 *
 * Compatible implementation of Arc's credential store (AES-256-GCM + scrypt KDF,
 * the same file format as the wallet keystores: utils/encryption.ts).
 * Storage: ~/.aibtc/credentials.enc
 * Password: ARC_CREDS_PASSWORD env var
 */

import fs from "fs/promises";
import path from "path";
import os from "os";
import { decrypt, encrypt, type EncryptedData } from "../utils/encryption.js";

function getStoreDir(): string {
  return process.env.ARC_CREDS_DIR ?? path.join(os.homedir(), ".aibtc");
}

function getStoreFile(): string {
  return path.join(getStoreDir(), "credentials.enc");
}

const VERSION = 1;

interface Credential {
  service: string;
  key: string;
  value: string;
  updatedAt: string;
}

interface CredentialStore {
  version: number;
  credentials: Credential[];
  createdAt: string;
  updatedAt: string;
}

interface EncryptedFile {
  version: number;
  encrypted: EncryptedData;
}

let _store: CredentialStore | null = null;
let _password: string | null = null;

function requireStore(): CredentialStore {
  if (!_store) throw new Error("Credential store not unlocked. Set ARC_CREDS_PASSWORD env var.");
  return _store;
}

function emptyStore(): CredentialStore {
  const now = new Date().toISOString();
  return { version: VERSION, credentials: [], createdAt: now, updatedAt: now };
}

async function save(): Promise<void> {
  if (!_store || !_password) throw new Error("Store not unlocked");
  await fs.mkdir(getStoreDir(), { recursive: true, mode: 0o700 });
  const file: EncryptedFile = {
    version: VERSION,
    encrypted: await encrypt(JSON.stringify(_store), _password),
  };
  // Owner-only perms + atomic rename, same pattern as the wallet keystores
  const tempFile = getStoreFile() + ".tmp";
  await fs.writeFile(tempFile, JSON.stringify(file, null, 2), { mode: 0o600 });
  await fs.rename(tempFile, getStoreFile());
}

async function load(password: string): Promise<CredentialStore> {
  const raw = await fs.readFile(getStoreFile(), "utf-8");
  const file: EncryptedFile = JSON.parse(raw) as EncryptedFile;
  return JSON.parse(await decrypt(file.encrypted, password)) as CredentialStore;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function unlock(password?: string): Promise<void> {
  if (_store) return;
  const pw = password ?? process.env.ARC_CREDS_PASSWORD;
  if (!pw) throw new Error("Credential store is locked: set ARC_CREDS_PASSWORD in the MCP server's environment (the credentials_* tools take no password argument).");

  if (await fileExists(getStoreFile())) {
    _store = await load(pw);
    _password = pw;
  } else {
    _password = pw;
    _store = emptyStore();
    await save();
  }
}

export function lock(): void {
  _store = null;
  _password = null;
}

export function isUnlocked(): boolean {
  return _store !== null;
}

export function get(service: string, key: string): string | null {
  const store = requireStore();
  return store.credentials.find((c) => c.service === service && c.key === key)?.value ?? null;
}

export async function set(service: string, key: string, value: string): Promise<void> {
  const store = requireStore();
  const now = new Date().toISOString();
  const idx = store.credentials.findIndex((c) => c.service === service && c.key === key);
  if (idx >= 0) {
    store.credentials[idx] = { ...store.credentials[idx], value, updatedAt: now };
  } else {
    store.credentials.push({ service, key, value, updatedAt: now });
  }
  store.updatedAt = now;
  await save();
}

export async function del(service: string, key: string): Promise<boolean> {
  const store = requireStore();
  const idx = store.credentials.findIndex((c) => c.service === service && c.key === key);
  if (idx < 0) return false;
  store.credentials.splice(idx, 1);
  store.updatedAt = new Date().toISOString();
  await save();
  return true;
}

export function list(): Array<{ service: string; key: string; updatedAt: string }> {
  const store = requireStore();
  return store.credentials.map((c) => ({
    service: c.service,
    key: c.key,
    updatedAt: c.updatedAt,
  }));
}

export function storePath(): string {
  return getStoreFile();
}

export const credentials = {
  unlock,
  lock,
  isUnlocked,
  get,
  set,
  del,
  list,
  storePath,
};

export default credentials;
