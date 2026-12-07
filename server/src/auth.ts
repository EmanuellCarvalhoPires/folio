import crypto from "node:crypto";
import { EventEmitter } from "node:events";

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

export function createAuth(jwtSecret: string): AuthService {
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error("createAuth exige jwtSecret válido.");
  }

  return {
    signSessionToken(userId: string, email: string): string {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const payload: JwtPayload = {
        sub: userId,
        email,
        exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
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
        if (payload.exp < Math.floor(Date.now() / 1000)) return null;
        return payload;
      } catch {
        return null;
      }
    },
  };
}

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
