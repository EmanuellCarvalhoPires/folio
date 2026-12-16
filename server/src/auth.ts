import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type { McpTokenInfo } from "@folio/shared";
import type { DbClient } from "./db.js";

export class AuthError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = "AuthError";
    this.statusCode = statusCode;
  }
}

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  theme: "light" | "dark" | "system";
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expected] = stored.split(":");
  if (!salt || !expected) return false;
  const derived = crypto.scryptSync(password, salt, 32).toString("hex");
  const derivedBuf = Buffer.from(derived, "hex");
  const expectedBuf = Buffer.from(expected, "hex");
  if (derivedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derivedBuf, expectedBuf);
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function generateMcpToken(): { raw: string; hash: string; prefix: string; last4: string } {
  const secret = crypto.randomBytes(20).toString("hex");
  const raw = `fl_live_${secret}`;
  return {
    raw,
    hash: sha256(raw),
    prefix: raw.slice(0, 12),
    last4: raw.slice(-4),
  };
}

export function generateRecoveryKey(): { raw: string; hash: string } {
  const secret = crypto.randomBytes(24).toString("hex");
  const raw = `fl_rec_${secret}`;
  return {
    raw,
    hash: sha256(raw),
  };
}

export function verifyRecoveryKey(raw: string, storedHash: string | null | undefined): boolean {
  if (!raw || !storedHash) return false;
  const candidate = Buffer.from(sha256(raw.trim()), "hex");
  const expected = Buffer.from(storedHash.trim(), "hex");
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export interface JwtPayload {
  sub: string;
  email: string;
  exp: number;
}

export interface AuthService {
  signSessionToken(userId: string, email: string): string;
  verifySessionToken(token: string): JwtPayload | null;
}

export function createAuth(jwtSecret: string, nowMs: () => number = () => Date.now()): AuthService {
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error("createAuth exige jwtSecret válido.");
  }

  return {
    signSessionToken(userId: string, email: string): string {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const payload: JwtPayload = {
        sub: userId,
        email,
        exp: Math.floor(nowMs() / 1000) + 60 * 60 * 24 * 30,
      };
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const sig = crypto.createHmac("sha256", jwtSecret).update(`${header}.${body}`).digest("base64url");
      return `${header}.${body}.${sig}`;
    },

    verifySessionToken(token: string): JwtPayload | null {
      try {
        const [header, body, sig] = token.split(".");
        if (!header || !body || !sig) return null;
        const expected = crypto.createHmac("sha256", jwtSecret).update(`${header}.${body}`).digest("base64url");
        const sigBuf = Buffer.from(sig);
        const expectedBuf = Buffer.from(expected);
        if (sigBuf.length !== expectedBuf.length) return null;
        if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
        const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as JwtPayload;
        if (payload.exp < Math.floor(nowMs() / 1000)) return null;
        return payload;
      } catch {
        return null;
      }
    },
  };
}

function mapUserRow(row: Record<string, unknown>): AuthenticatedUser {
  const rawTheme = String(row.theme || "light");
  const theme: AuthenticatedUser["theme"] =
    rawTheme === "dark" || rawTheme === "system" ? rawTheme : "light";
  return {
    id: String(row.id),
    name: String(row.name),
    email: String(row.email),
    theme,
  };
}

/**
 * Module profundo de Identidade e Acesso: detém as tabelas `users` e `mcp_tokens`,
 * sessões JWT e chaves de recuperação — eliminando SQL direto em api.ts e mcp.ts.
 */
export function createIdentity(
  db: DbClient,
  jwtSecret: string,
  opts?: { now?: () => Date }
) {
  const now = opts?.now ?? (() => new Date());
  const jwt = createAuth(jwtSecret, () => now().getTime());

  return {
    signSessionToken: jwt.signSessionToken,
    verifySessionToken: jwt.verifySessionToken,

    async authenticateSession(rawToken: string): Promise<AuthenticatedUser | null> {
      if (!rawToken) return null;
      const payload = jwt.verifySessionToken(rawToken);
      if (!payload) return null;
      const row = await db.get<Record<string, unknown>>(
        "SELECT id, name, email, theme FROM users WHERE id = $1",
        [payload.sub]
      );
      return row ? mapUserRow(row) : null;
    },

    async login(email: string, password: string): Promise<{ token: string; user: AuthenticatedUser }> {
      const row = await db.get<Record<string, unknown>>(
        "SELECT * FROM users WHERE lower(email) = lower($1)",
        [email]
      );
      if (!row || !verifyPassword(password, String(row.password_hash))) {
        throw new AuthError("E-mail ou senha incorretos.", 401);
      }
      const user = mapUserRow(row);
      const token = jwt.signSessionToken(user.id, user.email);
      return { token, user };
    },

    async register(input: {
      name: string;
      email: string;
      password: string;
    }): Promise<{ token: string; user: AuthenticatedUser; recoveryKey: string }> {
      const exists = await db.get("SELECT id FROM users WHERE lower(email) = lower($1)", [input.email]);
      if (exists) {
        throw new AuthError("Já existe uma conta com este e-mail.", 409);
      }
      const id = newId("usr");
      const createdAt = now().toISOString();
      const recovery = generateRecoveryKey();
      const normalizedEmail = input.email.toLowerCase();
      await db.run(
        "INSERT INTO users (id, name, email, password_hash, recovery_key_hash, theme, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [id, input.name, normalizedEmail, hashPassword(input.password), recovery.hash, "light", createdAt]
      );
      const user: AuthenticatedUser = { id, name: input.name, email: normalizedEmail, theme: "light" };
      const token = jwt.signSessionToken(id, normalizedEmail);
      return { token, user, recoveryKey: recovery.raw };
    },

    async resetPasswordWithKey(input: {
      email: string;
      recoveryKey: string;
      newPassword: string;
    }): Promise<{ newRecoveryKey: string }> {
      const row = await db.get<Record<string, unknown>>(
        "SELECT id, email, recovery_key_hash FROM users WHERE lower(email) = lower($1)",
        [input.email]
      );
      if (!row || !verifyRecoveryKey(input.recoveryKey, row.recovery_key_hash as string | null)) {
        throw new AuthError("E-mail ou chave de recuperação inválidos.", 401);
      }
      const nextRecovery = generateRecoveryKey();
      await db.run("UPDATE users SET password_hash = $1, recovery_key_hash = $2 WHERE id = $3", [
        hashPassword(input.newPassword),
        nextRecovery.hash,
        String(row.id),
      ]);
      return { newRecoveryKey: nextRecovery.raw };
    },

    async rotateRecoveryKey(userId: string): Promise<{ recoveryKey: string }> {
      const nextRecovery = generateRecoveryKey();
      await db.run("UPDATE users SET recovery_key_hash = $1 WHERE id = $2", [nextRecovery.hash, userId]);
      return { recoveryKey: nextRecovery.raw };
    },

    async updatePreferences(
      userId: string,
      input: { theme?: "light" | "dark" | "system"; name?: string; newPassword?: string }
    ): Promise<AuthenticatedUser> {
      await db.withTransaction(async (tx) => {
        if (input.theme) await tx.run("UPDATE users SET theme = $1 WHERE id = $2", [input.theme, userId]);
        if (input.name) await tx.run("UPDATE users SET name = $1 WHERE id = $2", [input.name, userId]);
        if (input.newPassword) {
          await tx.run("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(input.newPassword), userId]);
        }
      });
      const updated = await db.get<Record<string, unknown>>(
        "SELECT id, name, email, theme FROM users WHERE id = $1",
        [userId]
      );
      if (!updated) throw new AuthError("Usuário não encontrado.", 404);
      return mapUserRow(updated);
    },

    async listMcpTokens(userId: string): Promise<McpTokenInfo[]> {
      const rows = await db.query<Record<string, unknown>>(
        "SELECT id, label, prefix, last4, created_at, last_used_at FROM mcp_tokens WHERE user_id = $1 ORDER BY created_at DESC",
        [userId]
      );
      return rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
        prefix: String(r.prefix),
        last4: String(r.last4),
        createdAt: String(r.created_at),
        lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      }));
    },

    async createMcpToken(userId: string, label: string): Promise<{ token: McpTokenInfo; rawToken: string }> {
      const generated = generateMcpToken();
      const id = newId("tok");
      const createdAt = now().toISOString();
      await db.run(
        "INSERT INTO mcp_tokens (id, user_id, label, token_hash, prefix, last4, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [id, userId, label, generated.hash, generated.prefix, generated.last4, createdAt]
      );
      return {
        token: {
          id,
          label,
          prefix: generated.prefix,
          last4: generated.last4,
          createdAt,
          lastUsedAt: null,
        },
        rawToken: generated.raw,
      };
    },

    async deleteMcpToken(userId: string, tokenId: string): Promise<void> {
      await db.run("DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2", [tokenId, userId]);
    },

    async authenticateMcpToken(rawToken: string): Promise<{ userId: string } | null> {
      if (!rawToken) return null;
      const tokenRow = await db.get<{ id: string; user_id: string }>(
        "SELECT id, user_id FROM mcp_tokens WHERE token_hash = $1",
        [sha256(rawToken)]
      );
      if (!tokenRow) return null;
      await db.run("UPDATE mcp_tokens SET last_used_at = $1 WHERE id = $2", [now().toISOString(), tokenRow.id]);
      return { userId: tokenRow.user_id };
    },
  };
}

export type IdentityModule = ReturnType<typeof createIdentity>;

export interface AiEvent {
  type: "ai_transaction_changed" | "ai_undo" | "open_finance_synced";
  userId: string;
  bookId: string;
  transactionId?: string;
  monthKey?: string;
  summary: string;
  at: string;
}

export interface AiEventBus {
  emit(ev: AiEvent): void;
  on(listener: (ev: AiEvent) => void): void;
  off(listener: (ev: AiEvent) => void): void;
}

export function createAiEventBus(): AiEventBus {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(100);
  return {
    emit(ev: AiEvent) {
      emitter.emit("ai", ev);
    },
    on(listener: (ev: AiEvent) => void) {
      emitter.on("ai", listener);
    },
    off(listener: (ev: AiEvent) => void) {
      emitter.off("ai", listener);
    },
  };
}
