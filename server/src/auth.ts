import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const JWT_SECRET = process.env.JWT_SECRET || "folio-dev-secret-change-in-production-32chars";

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
  return crypto.timingSafeEqual(Buffer.from(derived, "hex"), Buffer.from(expected, "hex"));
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

interface JwtPayload {
  sub: string;
  email: string;
  exp: number;
}

export function signSessionToken(userId: string, email: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload: JwtPayload = {
    sub: userId,
    email,
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${sig}`;
}

export function verifySessionToken(token: string): JwtPayload | null {
  try {
    const [header, body, sig] = token.split(".");
    if (!header || !body || !sig) return null;
    const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as JwtPayload;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export interface AiEvent {
  type: "ai_transaction_changed" | "ai_undo";
  userId: string;
  bookId: string;
  transactionId?: string;
  monthKey?: string;
  summary: string;
  at: string;
}

export const aiEventBus = new EventEmitter();
aiEventBus.setMaxListeners(100);

export function emitAiEvent(ev: AiEvent): void {
  aiEventBus.emit("ai", ev);
}
