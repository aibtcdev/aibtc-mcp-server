import { afterEach, beforeEach, describe, expect, it } from "vitest";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { credentials } from "../../src/services/credentials.js";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "creds-"));
  process.env.ARC_CREDS_DIR = dir;
  credentials.lock();
});

afterEach(() => {
  credentials.lock();
  delete process.env.ARC_CREDS_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("credential store", () => {
  it("round-trips a value through the encrypted file", async () => {
    await credentials.unlock("pw");
    await credentials.set("svc", "key", "secret-value");
    expect(fs.readFileSync(credentials.storePath(), "utf8")).not.toContain("secret-value");

    credentials.lock();
    await credentials.unlock("pw");
    expect(credentials.get("svc", "key")).toBe("secret-value");
  });

  it("rejects a wrong password and stays locked", async () => {
    await credentials.unlock("pw");
    credentials.lock();
    await expect(credentials.unlock("other")).rejects.toThrow(/Decryption failed/);
    expect(credentials.isUnlocked()).toBe(false);
  });

  it("decrypts with the scrypt parameters stored in the file, not the defaults", async () => {
    // A store written with a different cost than this server's default
    // (N=2^14). The old private copy of the crypto ignored the stored
    // parameters and failed on it.
    const params = { N: 8192, r: 8, p: 1, keyLen: 32 };
    const salt = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const key = crypto.scryptSync("pw", salt, params.keyLen, params);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const now = new Date().toISOString();
    const store = {
      version: 1,
      credentials: [{ service: "svc", key: "key", value: "v", updatedAt: now }],
      createdAt: now,
      updatedAt: now,
    };
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(store), "utf8"), cipher.final()]);
    fs.writeFileSync(
      credentials.storePath(),
      JSON.stringify({
        version: 1,
        encrypted: {
          ciphertext: ciphertext.toString("base64"),
          iv: iv.toString("base64"),
          authTag: cipher.getAuthTag().toString("base64"),
          salt: salt.toString("base64"),
          scryptParams: params,
          version: 1,
        },
      })
    );

    await credentials.unlock("pw");
    expect(credentials.get("svc", "key")).toBe("v");
  });
});
