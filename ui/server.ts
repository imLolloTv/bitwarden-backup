import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  buildLogoutCookie,
  buildSessionCookie,
  createAuthConfig,
  createSessionToken,
  getCookieValue,
  verifyCredentials,
  verifySessionToken,
} from "./lib/auth";
import {
  decryptBackupFile,
  deleteBackupFile,
  isValidBackupFilename,
  listBackups,
  parseBitwardenVaultJson,
  resolveBackupPath,
  verifyBackupChecksum,
} from "./lib/backups";

const PORT = Number(process.env.PORT || 3000);
const BACKUPS_DIR = resolve(process.env.BACKUPS_DIR || "/backups");
const PUBLIC_DIR = resolve(import.meta.dir, "public");
const DEFAULT_ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || "";
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB

const authConfig = createAuthConfig(process.env);

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function isRequestAuthenticated(req: Request): { valid: boolean; username?: string } {
  const token = getCookieValue(req.headers.get("cookie"));
  return verifySessionToken(authConfig, token);
}

function getContentType(filePath: string): string {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".svg")) return "image/svg+xml";
  if (filePath.endsWith(".json")) return "application/json; charset=utf-8";
  return "application/octet-stream";
}

async function handleApi(req: Request, url: URL): Promise<Response> {
  const { pathname } = url;
  const method = req.method;

  // Healthcheck pubblico per Docker HEALTHCHECK
  if (pathname === "/api/health" && method === "GET") {
    return jsonResponse({ status: "ok", backupsDir: BACKUPS_DIR });
  }

  // Stato autenticazione
  if (pathname === "/api/auth/status" && method === "GET") {
    const session = isRequestAuthenticated(req);
    return jsonResponse({
      authEnabled: authConfig.enabled,
      authenticated: session.valid,
      username: session.valid ? session.username : null,
      hasDefaultEncryptionKey: DEFAULT_ENCRYPTION_KEY.length > 0,
    });
  }

  // Login
  if (pathname === "/api/auth/login" && method === "POST") {
    if (!authConfig.enabled) {
      return jsonResponse({ authenticated: true, username: authConfig.username });
    }
    let body: { username?: string; password?: string };
    try {
      body = (await req.json()) as { username?: string; password?: string };
    } catch {
      return jsonResponse({ error: "Richiesta JSON non valida" }, 400);
    }

    const username = String(body.username ?? "");
    const password = String(body.password ?? "");
    if (!verifyCredentials(authConfig, username, password)) {
      return jsonResponse({ error: "Credenziali non valide" }, 401);
    }

    const token = createSessionToken(authConfig, authConfig.username);
    const isHttps = req.headers.get("x-forwarded-proto") === "https" || url.protocol === "https:";
    return jsonResponse(
      { authenticated: true, username: authConfig.username },
      200,
      { "Set-Cookie": buildSessionCookie(token, isHttps) },
    );
  }

  // Logout
  if (pathname === "/api/auth/logout" && method === "POST") {
    return jsonResponse({ authenticated: false }, 200, {
      "Set-Cookie": buildLogoutCookie(),
    });
  }

  // Tutte le altre API richiedono autenticazione se abilitata
  const session = isRequestAuthenticated(req);
  if (!session.valid) {
    return jsonResponse({ error: "Autenticazione richiesta" }, 401);
  }

  // GET /api/backups
  if (pathname === "/api/backups" && method === "GET") {
    const data = await listBackups(BACKUPS_DIR);
    return jsonResponse({
      ...data,
      hasDefaultEncryptionKey: DEFAULT_ENCRYPTION_KEY.length > 0,
    });
  }

  // POST /api/backups/verify
  if (pathname === "/api/backups/verify" && method === "POST") {
    let body: { filename?: string } = {};
    try {
      const text = await req.text();
      if (text.trim()) body = JSON.parse(text) as { filename?: string };
    } catch {
      return jsonResponse({ error: "Richiesta JSON non valida" }, 400);
    }

    if (body.filename) {
      if (!isValidBackupFilename(body.filename)) {
        return jsonResponse({ error: "Nome file non valido" }, 400);
      }
      const result = await verifyBackupChecksum(BACKUPS_DIR, body.filename);
      return jsonResponse({ results: [result] });
    }

    const { backups } = await listBackups(BACKUPS_DIR);
    const targets = backups.filter((b) => b.encrypted);
    const results = await Promise.all(targets.map((b) => verifyBackupChecksum(BACKUPS_DIR, b.filename)));
    return jsonResponse({ results });
  }

  // POST /api/backups/upload
  if (pathname === "/api/backups/upload" && method === "POST") {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return jsonResponse({ error: "Formato multipart/form-data non valido" }, 400);
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      return jsonResponse({ error: "Nessun file selezionato" }, 400);
    }
    if (file.size === 0) {
      return jsonResponse({ error: "Il file è vuoto" }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return jsonResponse({ error: "Il file supera il limite massimo di 100 MB" }, 413);
    }

    const rawName = basename(file.name).replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!isValidBackupFilename(rawName)) {
      return jsonResponse({ error: "Sono ammessi solo file con estensione .json o .json.enc" }, 400);
    }

    await mkdir(BACKUPS_DIR, { recursive: true });
    const destPath = resolveBackupPath(BACKUPS_DIR, rawName);

    const overwrite = formData.get("overwrite") === "true";
    if (!overwrite && (await Bun.file(destPath).exists())) {
      return jsonResponse({ error: `Esiste già un backup chiamato "${rawName}"` }, 409);
    }

    await Bun.write(destPath, file);

    // Optional sidecar .sha256
    const checksumEntry = formData.get("checksum");
    if (checksumEntry instanceof File && checksumEntry.size > 0 && rawName.endsWith(".json.enc")) {
      await Bun.write(`${destPath}.sha256`, checksumEntry);
    }

    return jsonResponse({ uploaded: rawName, size: file.size }, 201);
  }

  // Route parametriche /api/backups/:filename/...
  const match = pathname.match(/^\/api\/backups\/([^/]+)(?:\/(download|inspect|decrypt|checksum))?$/);
  if (match) {
    const filename = decodeURIComponent(match[1] ?? "");
    const action = match[2];

    if (!isValidBackupFilename(filename)) {
      return jsonResponse({ error: "Nome file backup non valido" }, 400);
    }

    // GET /api/backups/:filename/download
    if (action === "download" && method === "GET") {
      const filePath = resolveBackupPath(BACKUPS_DIR, filename);
      const file = Bun.file(filePath);
      if (!(await file.exists())) {
        return jsonResponse({ error: "Backup non trovato" }, 404);
      }
      return new Response(file, {
        headers: {
          "Content-Type": filename.endsWith(".json") ? "application/json; charset=utf-8" : "application/octet-stream",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
          ...SECURITY_HEADERS,
        },
      });
    }

    // GET /api/backups/:filename/checksum
    if (action === "checksum" && method === "GET") {
      const filePath = resolveBackupPath(BACKUPS_DIR, filename);
      const checksumFile = Bun.file(`${filePath}.sha256`);
      if (!(await checksumFile.exists())) {
        return jsonResponse({ error: "File .sha256 non trovato" }, 404);
      }
      return new Response(checksumFile, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}.sha256"`,
          "Cache-Control": "no-store",
          ...SECURITY_HEADERS,
        },
      });
    }

    // GET /api/backups/:filename/inspect (solo .json in chiaro)
    if (action === "inspect" && method === "GET") {
      if (filename.endsWith(".json.enc")) {
        return jsonResponse({ error: "Il backup è crittografato: usa /decrypt con la chiave di crittografia" }, 400);
      }
      const filePath = resolveBackupPath(BACKUPS_DIR, filename);
      const file = Bun.file(filePath);
      if (!(await file.exists())) {
        return jsonResponse({ error: "Backup non trovato" }, 404);
      }
      try {
        const content = await file.text();
        const inspection = parseBitwardenVaultJson(content);
        return jsonResponse({ filename, inspection });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Impossibile leggere il backup" },
          422,
        );
      }
    }

    // POST /api/backups/:filename/decrypt
    if (action === "decrypt" && method === "POST") {
      let body: { key?: string; useDefaultKey?: boolean; mode?: "inspect" | "download" } = {};
      try {
        body = (await req.json()) as { key?: string; useDefaultKey?: boolean; mode?: "inspect" | "download" };
      } catch {
        return jsonResponse({ error: "Richiesta JSON non valida" }, 400);
      }

      const key = body.useDefaultKey ? DEFAULT_ENCRYPTION_KEY : String(body.key ?? "");
      if (!key) {
        return jsonResponse(
          { error: "Inserisci la chiave di crittografia per decrittografare questo backup" },
          400,
        );
      }

      try {
        const decryptedJson = await decryptBackupFile(BACKUPS_DIR, filename, key);
        if (body.mode === "download") {
          const outName = filename.replace(/\.enc$/, "");
          return new Response(decryptedJson, {
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="${outName}"`,
              "Cache-Control": "no-store",
              ...SECURITY_HEADERS,
            },
          });
        }

        const inspection = parseBitwardenVaultJson(decryptedJson);
        return jsonResponse({ filename, inspection });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Decrittografia fallita" },
          400,
        );
      }
    }

    // DELETE /api/backups/:filename
    if (!action && method === "DELETE") {
      try {
        const result = await deleteBackupFile(BACKUPS_DIR, filename);
        return jsonResponse(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Eliminazione fallita";
        const status = message.includes("non trovato") ? 404 : 400;
        return jsonResponse({ error: message }, status);
      }
    }
  }

  return jsonResponse({ error: "Endpoint non trovato" }, 404);
}

async function serveStatic(url: URL): Promise<Response> {
  const reqPath = url.pathname === "/" ? "/index.html" : url.pathname;
  const normalized = resolve(PUBLIC_DIR, `.${reqPath}`);
  if (!normalized.startsWith(PUBLIC_DIR)) {
    return new Response("Forbidden", { status: 403, headers: SECURITY_HEADERS });
  }

  const file = Bun.file(normalized);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": getContentType(normalized),
        ...SECURITY_HEADERS,
      },
    });
  }

  // Fallback SPA verso index.html
  const indexFile = Bun.file(join(PUBLIC_DIR, "index.html"));
  return new Response(indexFile, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...SECURITY_HEADERS,
    },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, url);
      } catch (err) {
        console.error("[API error]", err);
        return jsonResponse({ error: "Errore interno del server" }, 500);
      }
    }
    return serveStatic(url);
  },
});

console.log(`Bitwarden Backup UI attiva su http://0.0.0.0:${server.port} (cartella backup: ${BACKUPS_DIR})`);
console.log(`Autenticazione UI: ${authConfig.enabled ? `attiva (utente: ${authConfig.username})` : "disattivata"}`);
