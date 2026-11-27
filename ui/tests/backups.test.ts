import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuthConfig, createSessionToken, verifyCredentials, verifySessionToken } from "../lib/auth";
import {
  decryptBackupFile,
  deleteBackupFile,
  isValidBackupFilename,
  listBackups,
  parseBitwardenVaultJson,
  parseSha256FileContent,
  verifyBackupChecksum,
} from "../lib/backups";

let tempDir: string;

const SAMPLE_VAULT = {
  encrypted: false,
  folders: [{ id: "f1", name: "Lavoro" }],
  items: [
    {
      id: "i1",
      type: 1,
      folderId: "f1",
      name: "GitHub",
      favorite: true,
      login: {
        username: "mario@example.com",
        password: "super-secret-password",
        totp: "JBSWY3DPEHPK3PXP",
        uris: [{ uri: "https://github.com" }],
      },
    },
    {
      id: "i2",
      type: 2,
      folderId: null,
      name: "Codici di recupero",
      notes: "1234-5678",
    },
  ],
};

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "bw-backup-ui-test-"));
});

afterAll(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

describe("Validazione nomi file", () => {
  test("accetta .json e .json.enc validi", () => {
    expect(isValidBackupFilename("bitwarden_2026-11-27_08-30.json")).toBe(true);
    expect(isValidBackupFilename("bitwarden_2026-11-27_08-30.json.enc")).toBe(true);
  });

  test("blocca path traversal ed estensioni non consentite", () => {
    expect(isValidBackupFilename("../etc/passwd")).toBe(false);
    expect(isValidBackupFilename("sub/backup.json")).toBe(false);
    expect(isValidBackupFilename("backup.json.enc.sha256")).toBe(false);
    expect(isValidBackupFilename("backup.txt")).toBe(false);
  });
});

describe("Parsing SHA-256", () => {
  const hash = "a".repeat(64);

  test("supporta formato openssl dgst -sha256", () => {
    expect(parseSha256FileContent(`SHA2-256(/backups/bitwarden.json.enc)= ${hash}\n`)).toBe(hash);
    expect(parseSha256FileContent(`SHA256(/backups/bitwarden.json.enc)= ${hash}`)).toBe(hash);
  });

  test("supporta formato sha256sum", () => {
    expect(parseSha256FileContent(`${hash}  bitwarden.json.enc\n`)).toBe(hash);
  });
});

describe("Crittografia, verifica SHA-256 e ispezione vault", () => {
  test("roundtrip compatibile con backup.sh (openssl AES-256-CBC PBKDF2)", async () => {
    const plainPath = join(tempDir, "bitwarden_2026-11-27_09-00.json");
    const encName = "bitwarden_2026-11-27_09-00.json.enc";
    const encPath = join(tempDir, encName);
    const key = "chiave-di-test-molto-lunga-2026!";

    await Bun.write(plainPath, JSON.stringify(SAMPLE_VAULT));

    // Replica esatta di backup.sh
    const keyHash = createHash("sha256").update(key, "utf8").digest("hex");
    const encProc = Bun.spawn(
      ["openssl", "enc", "-aes-256-cbc", "-salt", "-pbkdf2", "-in", plainPath, "-out", encPath, "-pass", `pass:${keyHash}`],
      { stderr: "pipe" },
    );
    expect(await encProc.exited).toBe(0);

    const dgstProc = Bun.spawn(["openssl", "dgst", "-sha256", encPath], { stdout: "pipe" });
    const dgstOut = await new Response(dgstProc.stdout).text();
    expect(await dgstProc.exited).toBe(0);
    await Bun.write(`${encPath}.sha256`, dgstOut);

    // Listing
    const listed = await listBackups(tempDir);
    expect(listed.summary.totalCount).toBe(2);
    expect(listed.summary.encryptedCount).toBe(1);
    expect(listed.summary.plaintextCount).toBe(1);

    // Verifica checksum
    const check = await verifyBackupChecksum(tempDir, encName);
    expect(check.status).toBe("valid");

    // Decrittografia con chiave corretta
    const decrypted = await decryptBackupFile(tempDir, encName, key);
    const inspection = parseBitwardenVaultJson(decrypted);
    expect(inspection.itemCount).toBe(2);
    expect(inspection.countsByType.login).toBe(1);
    expect(inspection.countsByType.note).toBe(1);
    expect(inspection.items[0]?.folderName).toBe("Lavoro");
    expect(inspection.items[0]?.totp).toBe(true);

    // Decrittografia con chiave errata
    await expect(decryptBackupFile(tempDir, encName, "chiave-sbagliata")).rejects.toThrow();

    // Eliminazione rimuove anche il .sha256
    const del = await deleteBackupFile(tempDir, encName);
    expect(del.deleted).toEqual([encName, `${encName}.sha256`]);
  });
});

describe("Autenticazione e sessioni", () => {
  test("verifica credenziali e token firmati", () => {
    const cfg = createAuthConfig({ UI_USERNAME: "admin", UI_PASSWORD: "secret-password" });
    expect(cfg.enabled).toBe(true);
    expect(verifyCredentials(cfg, "admin", "secret-password")).toBe(true);
    expect(verifyCredentials(cfg, "admin", "wrong")).toBe(false);

    const token = createSessionToken(cfg, "admin");
    expect(verifySessionToken(cfg, token)).toEqual({ valid: true, username: "admin" });
    expect(verifySessionToken(cfg, `${token}tampered`).valid).toBe(false);
  });
});
