import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

export interface DbClient {
  driver: "postgres" | "sqlite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<void>;
  close(): Promise<void>;
}

function prepareSqlite(sql: string, params: unknown[]): { sql: string; values: (string | number | null | Uint8Array)[] } {
  const values: (string | number | null | Uint8Array)[] = [];
  const converted = sql.replace(/\$(\d+)/g, (_match, numStr) => {
    const idx = Number(numStr) - 1;
    values.push(normalizeParam(params[idx]));
    return "?";
  });
  return { sql: converted, values };
}

function normalizeParam(v: unknown): string | number | null | Uint8Array {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number" || typeof v === "string" || v instanceof Uint8Array) return v;
  return JSON.stringify(v);
}

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    theme TEXT NOT NULL DEFAULT 'light',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'individual',
    color TEXT NOT NULL DEFAULT '#0D6E6B',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS banks (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    name TEXT NOT NULL,
    slug TEXT NOT NULL DEFAULT 'custom',
    monogram TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    bank_id TEXT,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    balance_cents INTEGER NOT NULL DEFAULT 0,
    last4 TEXT,
    limit_cents INTEGER,
    closing_day INTEGER,
    due_day INTEGER,
    agency_info TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    icon TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    name TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    account_id TEXT NOT NULL,
    destination_account_id TEXT,
    linked_book_id TEXT,
    linked_transaction_id TEXT,
    reserve_id TEXT,
    kind TEXT NOT NULL,
    transfer_subtype TEXT,
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    date TEXT NOT NULL,
    category_id TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    is_pix INTEGER NOT NULL DEFAULT 0,
    refunded INTEGER NOT NULL DEFAULT 0,
    installment_group_id TEXT,
    installment_number INTEGER,
    installment_total INTEGER,
    recurrence_group_id TEXT,
    recurrence_active INTEGER NOT NULL DEFAULT 0,
    ai_created INTEGER NOT NULL DEFAULT 0,
    ai_modified_at TEXT,
    user_corrected INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS invoice_states (
    card_id TEXT NOT NULL,
    cycle_key TEXT NOT NULL,
    status TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (card_id, cycle_key)
  )`,
  `CREATE TABLE IF NOT EXISTS reserves (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    checking_account_id TEXT NOT NULL,
    name TEXT NOT NULL,
    balance_cents INTEGER NOT NULL DEFAULT 0,
    goal_cents INTEGER NOT NULL DEFAULT 0,
    goal_date TEXT,
    cdi_annual_pct REAL NOT NULL DEFAULT 12.15,
    mode TEXT NOT NULL DEFAULT 'comum',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    book_id TEXT NOT NULL,
    book_name TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    summary TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    snapshot_json TEXT,
    undone INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    label TEXT NOT NULL,
    token_hash TEXT UNIQUE NOT NULL,
    prefix TEXT NOT NULL,
    last4 TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  )`
];

export async function createDb(databaseUrl?: string): Promise<DbClient> {
  const url = (databaseUrl ?? process.env.DATABASE_URL ?? "").trim();

  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    const localPg = url.includes("localhost") || url.includes("127.0.0.1") || url.includes("@postgres:") || /[?&]sslmode=disable(?:&|$)/i.test(url);
    const pool = new Pool({
      connectionString: url,
      ...(localPg ? { ssl: false } : {}),
    });

    for (const stmt of SCHEMA_STATEMENTS) {
      await pool.query(stmt);
    }

    return {
      driver: "postgres",
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
        const res = await pool.query(sql, params);
        return res.rows as T[];
      },
      async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
        const res = await pool.query(sql, params);
        return res.rows[0] as T | undefined;
      },
      async run(sql: string, params: unknown[] = []): Promise<void> {
        await pool.query(sql, params);
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };
  }

  const sqlitePath = url.startsWith("sqlite:")
    ? url.replace(/^sqlite:/, "")
    : path.resolve(process.cwd(), "data", "folio.sqlite");

  if (sqlitePath !== ":memory:") {
    fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  }

  const { DatabaseSync } = await import("node:sqlite");
  const sqlite = new DatabaseSync(sqlitePath);
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = OFF;");
  for (const stmt of SCHEMA_STATEMENTS) {
    sqlite.exec(stmt);
  }

  return {
    driver: "sqlite",
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      const rows = stmt.all(...p.values);
      return rows as T[];
    },
    async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      const row = stmt.get(...p.values);
      return row as T | undefined;
    },
    async run(sql: string, params: unknown[] = []): Promise<void> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      stmt.run(...p.values);
    },
    async close(): Promise<void> {
      sqlite.close();
    },
  };
}
