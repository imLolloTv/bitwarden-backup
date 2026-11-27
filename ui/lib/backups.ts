import { createHash } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export interface BackupEntry {
  filename: string;
  size: number;
  mtime: string;
  createdAt: string;
  encrypted: boolean;
  hasChecksum: boolean;
  checksumFilename: string | null;
}

export interface BackupSummary {
  totalCount: number;
  encryptedCount: number;
  plaintextCount: number;
  totalSize: number;
  latestBackupAt: string | null;
  latestBackupFilename: string | null;
  retentionLimit: number;
}

export interface ChecksumResult {
  filename: string;
  status: "valid" | "mismatch" | "missing" | "error";
  expected: string | null;
  actual: string | null;
  message: string;
}

export interface VaultItemPreview {
  id: string;
  name: string;
  type: number;
  typeLabel: string;
  folderId: string | null;
  folderName: string | null;
  favorite: boolean;
  username: string | null;
  password: string | null;
  totp: boolean;
  uris: string[];
  notes: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
}

export interface VaultInspection {
  encryptedExport: boolean;
  folderCount: number;
  itemCount: number;
  countsByType: {
    login: number;
    note: number;
    card: number;
    identity: number;
    other: number;
  };
  folders: Array<{ id: string; name: string }>;
  items: VaultItemPreview[];
}

const VALID_BACKUP_PATTERN = /^[a-zA-Z0-9._-]+\.(json|json\.enc)$/;
const FILENAME_DATE_PATTERN = /(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})/;

export function isValidBackupFilename(filename: string): boolean {
  if (!filename || filename !== basename(filename)) return false;
  if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) return false;
  return VALID_BACKUP_PATTERN.test(filename);
}

export function resolveBackupPath(backupsDir: string, filename: string): string {
  if (!isValidBackupFilename(filename)) {
    throw new Error("Nome file backup non valido");
  }
  const baseDir = resolve(backupsDir);
  const fullPath = resolve(baseDir, filename);
  if (!fullPath.startsWith(baseDir + "/") && fullPath !== baseDir) {
    throw new Error("Percorso file non consentito");
  }
  return fullPath;
}

export function parseDateFromFilename(filename: string, fallbackIso: string): string {
  const match = filename.match(FILENAME_DATE_PATTERN);
  if (!match) return fallbackIso;
  const [, year, month, day, hour, minute] = match;
  const parsed = new Date(`${year}-${month}-${day}T${hour}:${minute}:00Z`);
  if (Number.isNaN(parsed.getTime())) return fallbackIso;
  return parsed.toISOString();
}

export async function listBackups(backupsDir: string): Promise<{ backups: BackupEntry[]; summary: BackupSummary }> {
  let dirEntries: string[];
  try {
    dirEntries = await readdir(backupsDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        backups: [],
        summary: {
          totalCount: 0,
          encryptedCount: 0,
          plaintextCount: 0,
          totalSize: 0,
          latestBackupAt: null,
          latestBackupFilename: null,
          retentionLimit: 30,
        },
      };
    }
    throw err;
  }

  const fileSet = new Set(dirEntries);
  const backups: BackupEntry[] = [];

  for (const name of dirEntries) {
    if (!isValidBackupFilename(name)) continue;
    const fullPath = join(backupsDir, name);
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) continue;

      const encrypted = name.endsWith(".json.enc");
      const checksumFilename = `${name}.sha256`;
      const hasChecksum = encrypted && fileSet.has(checksumFilename);
      const mtimeIso = info.mtime.toISOString();

      backups.push({
        filename: name,
        size: info.size,
        mtime: mtimeIso,
        createdAt: parseDateFromFilename(name, mtimeIso),
        encrypted,
        hasChecksum,
        checksumFilename: hasChecksum ? checksumFilename : null,
      });
    } catch {
      // Ignora file rimossi durante la scansione
    }
  }

  backups.sort((a, b) => new Date(b.mtime).getTime() - new Date(a.mtime).getTime());

  let encryptedCount = 0;
  let plaintextCount = 0;
  let totalSize = 0;

  for (const item of backups) {
    totalSize += item.size;
    if (item.encrypted) encryptedCount++;
    else plaintextCount++;
  }

  const latest = backups[0] ?? null;

  return {
    backups,
    summary: {
      totalCount: backups.length,
      encryptedCount,
      plaintextCount,
      totalSize,
      latestBackupAt: latest ? latest.mtime : null,
      latestBackupFilename: latest ? latest.filename : null,
      retentionLimit: 30,
    },
  };
}

/**
 * Estrae l'hash SHA-256 sia dal formato `openssl dgst -sha256`
 * (`SHA2-256(file)= <64-hex>`) sia dal formato `sha256sum` (`<64-hex>  file`).
 */
export function parseSha256FileContent(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed) return null;

  const opensslMatch = trimmed.match(/=\s*([a-fA-F0-9]{64})\b/);
  if (opensslMatch?.[1]) return opensslMatch[1].toLowerCase();

  const shaSumMatch = trimmed.match(/^([a-fA-F0-9]{64})\b/);
  if (shaSumMatch?.[1]) return shaSumMatch[1].toLowerCase();

  return null;
}

export async function computeFileSha256(filePath: string): Promise<string> {
  const file = Bun.file(filePath);
  const buffer = await file.arrayBuffer();
  return createHash("sha256").update(new Uint8Array(buffer)).digest("hex");
}

export async function verifyBackupChecksum(backupsDir: string, filename: string): Promise<ChecksumResult> {
  const filePath = resolveBackupPath(backupsDir, filename);
  const checksumPath = `${filePath}.sha256`;

  const checksumFile = Bun.file(checksumPath);
  if (!(await checksumFile.exists())) {
    return {
      filename,
      status: "missing",
      expected: null,
      actual: null,
      message: "File .sha256 non presente",
    };
  }

  try {
    const rawChecksum = await checksumFile.text();
    const expected = parseSha256FileContent(rawChecksum);
    if (!expected) {
      return {
        filename,
        status: "error",
        expected: null,
        actual: null,
        message: "Formato file .sha256 non riconosciuto",
      };
    }

    const actual = await computeFileSha256(filePath);
    if (actual === expected) {
      return {
        filename,
        status: "valid",
        expected,
        actual,
        message: "Integrità verificata",
      };
    }

    return {
      filename,
      status: "mismatch",
      expected,
      actual,
      message: "Hash non corrispondente: il file potrebbe essere corrotto",
    };
  } catch (err) {
    return {
      filename,
      status: "error",
      expected: null,
      actual: null,
      message: err instanceof Error ? err.message : "Errore durante la verifica",
    };
  }
}

/**
 * Decrittografa un backup `.json.enc` generato da `backup.sh`:
 * KEY_HASH=$(printf '%s' "$ENCRYPTION_KEY" | sha256sum | cut -d' ' -f1)
 * openssl enc -d -aes-256-cbc -pbkdf2 -in <file> -pass stdin
 */
export async function decryptBackupFile(backupsDir: string, filename: string, encryptionKey: string): Promise<string> {
  if (!filename.endsWith(".json.enc")) {
    throw new Error("Il file selezionato non è crittografato (.json.enc)");
  }
  if (!encryptionKey) {
    throw new Error("Chiave di decrittografia mancante");
  }

  const filePath = resolveBackupPath(backupsDir, filename);
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error("File di backup non trovato");
  }

  const keyHash = createHash("sha256").update(encryptionKey, "utf8").digest("hex");

  const proc = Bun.spawn(
    ["openssl", "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-in", filePath, "-pass", "stdin"],
    {
      stdin: new Response(`${keyHash}\n`),
      stdout: "pipe",
      stderr: "pipe",
    },
  );

  const [stdoutText, stderrText, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    const detail = stderrText.trim();
    throw new Error(
      detail.includes("bad decrypt") || detail.includes("wrong final block length")
        ? "Chiave di crittografia errata o file danneggiato"
        : `Decrittografia fallita (${detail || `exit ${exitCode}`})`,
    );
  }

  return stdoutText;
}

const ITEM_TYPE_LABELS: Record<number, string> = {
  1: "Login",
  2: "Nota sicura",
  3: "Carta",
  4: "Identità",
};

export function parseBitwardenVaultJson(rawJson: string): VaultInspection {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(rawJson) as Record<string, unknown>;
  } catch {
    throw new Error("Il contenuto del backup non è un JSON valido");
  }

  const encryptedExport = Boolean(data.encrypted);
  const rawFolders = Array.isArray(data.folders) ? data.folders : [];
  const rawItems = Array.isArray(data.items) ? data.items : [];

  const folders: Array<{ id: string; name: string }> = rawFolders
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
    .map((f) => ({
      id: String(f.id ?? ""),
      name: String(f.name ?? "Senza nome"),
    }));

  const folderMap = new Map(folders.map((f) => [f.id, f.name]));

  const countsByType = {
    login: 0,
    note: 0,
    card: 0,
    identity: 0,
    other: 0,
  };

  const items: VaultItemPreview[] = rawItems
    .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
    .map((it) => {
      const type = Number(it.type ?? 0);
      if (type === 1) countsByType.login++;
      else if (type === 2) countsByType.note++;
      else if (type === 3) countsByType.card++;
      else if (type === 4) countsByType.identity++;
      else countsByType.other++;

      const login = (it.login && typeof it.login === "object" ? it.login : null) as Record<string, unknown> | null;
      const card = (it.card && typeof it.card === "object" ? it.card : null) as Record<string, unknown> | null;

      const rawUris = login && Array.isArray(login.uris) ? login.uris : [];
      const uris = rawUris
        .map((u) => (u && typeof u === "object" ? String((u as Record<string, unknown>).uri ?? "") : ""))
        .filter(Boolean);

      const cardNumber = card?.number ? String(card.number) : "";
      const folderId = it.folderId ? String(it.folderId) : null;

      return {
        id: String(it.id ?? ""),
        name: String(it.name ?? "Elemento senza nome"),
        type,
        typeLabel: ITEM_TYPE_LABELS[type] ?? "Altro",
        folderId,
        folderName: folderId ? (folderMap.get(folderId) ?? null) : null,
        favorite: Boolean(it.favorite),
        username: login?.username ? String(login.username) : null,
        password: login?.password ? String(login.password) : null,
        totp: Boolean(login?.totp),
        uris,
        notes: it.notes ? String(it.notes) : null,
        cardBrand: card?.brand ? String(card.brand) : null,
        cardLast4: cardNumber.length >= 4 ? cardNumber.slice(-4) : null,
      };
    });

  return {
    encryptedExport,
    folderCount: folders.length,
    itemCount: items.length,
    countsByType,
    folders,
    items,
  };
}

export async function deleteBackupFile(backupsDir: string, filename: string): Promise<{ deleted: string[] }> {
  const filePath = resolveBackupPath(backupsDir, filename);
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error("File di backup non trovato");
  }

  const deleted: string[] = [filename];
  await unlink(filePath);

  const checksumPath = `${filePath}.sha256`;
  if (await Bun.file(checksumPath).exists()) {
    await unlink(checksumPath);
    deleted.push(`${filename}.sha256`);
  }

  return { deleted };
}
