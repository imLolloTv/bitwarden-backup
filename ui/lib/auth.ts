import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const COOKIE_NAME = "bw_backup_ui_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 ore

export interface AuthConfig {
  enabled: boolean;
  username: string;
  password: string;
  secret: string;
}

export function createAuthConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const password = (env.UI_PASSWORD ?? "").trim();
  const username = (env.UI_USERNAME ?? "admin").trim() || "admin";
  const secret = (env.UI_SESSION_SECRET ?? "").trim() || randomBytes(32).toString("hex");
  return {
    enabled: password.length > 0,
    username,
    password,
    secret,
  };
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    // Confronto a tempo costante anche con lunghezze diverse
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function verifyCredentials(config: AuthConfig, username: string, password: string): boolean {
  if (!config.enabled) return true;
  const userOk = safeEqual(username, config.username);
  const passOk = safeEqual(password, config.password);
  return userOk && passOk;
}

export function createSessionToken(config: AuthConfig, username: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      u: username,
      exp: Date.now() + SESSION_TTL_MS,
    }),
    "utf8",
  ).toString("base64url");
  const sig = createHmac("sha256", config.secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(config: AuthConfig, token: string | undefined): { valid: boolean; username?: string } {
  if (!config.enabled) return { valid: true, username: config.username };
  if (!token) return { valid: false };

  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };
  const [payload, sig] = parts;
  if (!payload || !sig) return { valid: false };

  const expectedSig = createHmac("sha256", config.secret).update(payload).digest("base64url");
  if (!safeEqual(sig, expectedSig)) return { valid: false };

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      u?: string;
      exp?: number;
    };
    if (!parsed.exp || parsed.exp < Date.now()) return { valid: false };
    return { valid: true, username: parsed.u ?? config.username };
  } catch {
    return { valid: false };
  }
}

export function getCookieValue(cookieHeader: string | null, name = COOKIE_NAME): string | undefined {
  if (!cookieHeader) return undefined;
  const cookies = cookieHeader.split(";");
  for (const raw of cookies) {
    const idx = raw.indexOf("=");
    if (idx === -1) continue;
    const key = raw.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(raw.slice(idx + 1).trim());
    }
  }
  return undefined;
}

export function buildSessionCookie(token: string, secure = false): string {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function buildLogoutCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
