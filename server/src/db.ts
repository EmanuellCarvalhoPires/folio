import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolClient } from "pg";

export interface DbExecutor {
  driver: "postgres" | "sqlite";
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<void>;
}

export interface DbClient extends DbExecutor {
  withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

function prepareSqlite(
  sql: string,
  params: unknown[]
): { sql: string; values: (string | number | null | Uint8Array)[] } {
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

const INITIAL_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    recovery_key_hash TEXT,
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
    source TEXT NOT NULL DEFAULT 'manual',
    external_id TEXT,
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
  )`,
  `CREATE TABLE IF NOT EXISTS investments (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    bank_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'cdb',
    applied_cents INTEGER NOT NULL DEFAULT 0,
    current_cents INTEGER NOT NULL DEFAULT 0,
    yield_info TEXT,
    created_at TEXT NOT NULL
  )`,
];

const INDEX_STATEMENTS = [
  "CREATE INDEX IF NOT EXISTS idx_transactions_book_date ON transactions(book_id, date)",
  "CREATE INDEX IF NOT EXISTS idx_transactions_book_ext ON transactions(book_id, external_id)",
  "CREATE INDEX IF NOT EXISTS idx_accounts_book ON accounts(book_id)",
  "CREATE INDEX IF NOT EXISTS idx_reserves_book ON reserves(book_id)",
  "CREATE INDEX IF NOT EXISTS idx_investments_book ON investments(book_id)",
  "CREATE INDEX IF NOT EXISTS idx_ai_logs_user_created ON ai_logs(user_id, created_at)",
];

async function hasColumn(db: DbExecutor, table: string, column: string): Promise<boolean> {
  if (db.driver === "sqlite") {
    const cols = await db.query<{ name: string }>(`PRAGMA table_info(${table})`);
    return cols.some((c) => c.name === column);
  }
  const row = await db.get<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
    [table, column]
  );
  return Boolean(row);
}

async function runMigrations(db: DbClient): Promise<void> {
  await db.run(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )`
  );

  const appliedRows = await db.query<{ version: number }>("SELECT version FROM schema_migrations");
  const applied = new Set(appliedRows.map((r) => Number(r.version)));

  const migrations: { version: number; name: string; up: (tx: DbExecutor) => Promise<void> }[] = [
    {
      version: 1,
      name: "001_initial_schema",
      up: async (tx) => {
        for (const stmt of INITIAL_SCHEMA_STATEMENTS) {
          await tx.run(stmt);
        }
      },
    },
    {
      version: 2,
      name: "002_source_external_id_and_recovery_key",
      up: async (tx) => {
        if (!(await hasColumn(tx, "transactions", "source"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
        }
        if (!(await hasColumn(tx, "transactions", "external_id"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN external_id TEXT");
        }
        if (!(await hasColumn(tx, "users", "recovery_key_hash"))) {
          await tx.run("ALTER TABLE users ADD COLUMN recovery_key_hash TEXT");
        }
        await tx.run("UPDATE transactions SET source = 'ai' WHERE ai_created = 1 AND source = 'manual'");
      },
    },
    {
      version: 3,
      name: "003_performance_indexes",
      up: async (tx) => {
        for (const stmt of INDEX_STATEMENTS) {
          await tx.run(stmt);
        }
      },
    },
    {
      version: 4,
      name: "004_real_banking_accounting",
      up: async (tx) => {
        if (!(await hasColumn(tx, "accounts", "initial_balance_cents"))) {
          await tx.run("ALTER TABLE accounts ADD COLUMN initial_balance_cents INTEGER");
          await tx.run("UPDATE accounts SET initial_balance_cents = balance_cents WHERE initial_balance_cents IS NULL");
        }
        if (!(await hasColumn(tx, "transactions", "status"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN status TEXT NOT NULL DEFAULT 'realized'");
        }
        if (!(await hasColumn(tx, "transactions", "status_manual"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN status_manual INTEGER NOT NULL DEFAULT 0");
        }
        if (!(await hasColumn(tx, "transactions", "refund_of_tx_id"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN refund_of_tx_id TEXT");
        }
        if (!(await hasColumn(tx, "transactions", "invoice_cycle_key"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN invoice_cycle_key TEXT");
        }
        if (!(await hasColumn(tx, "transactions", "investment_id"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN investment_id TEXT");
        }
        if (!(await hasColumn(tx, "reserves", "yield_gain_cents"))) {
          await tx.run("ALTER TABLE reserves ADD COLUMN yield_gain_cents INTEGER NOT NULL DEFAULT 0");
        }
        if (!(await hasColumn(tx, "investments", "checking_account_id"))) {
          await tx.run("ALTER TABLE investments ADD COLUMN checking_account_id TEXT");
        }
        if (!(await hasColumn(tx, "investments", "yield_gain_cents"))) {
          await tx.run("ALTER TABLE investments ADD COLUMN yield_gain_cents INTEGER NOT NULL DEFAULT 0");
        }
        await tx.run(`CREATE TABLE IF NOT EXISTS patrimony_adjustments (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          previous_cents INTEGER NOT NULL,
          new_cents INTEGER NOT NULL,
          delta_cents INTEGER NOT NULL,
          note TEXT,
          date TEXT NOT NULL,
          created_at TEXT NOT NULL
        )`);
        await tx.run("CREATE INDEX IF NOT EXISTS idx_tx_refund_of ON transactions(refund_of_tx_id)");
        await tx.run(
          "CREATE INDEX IF NOT EXISTS idx_tx_invoice_cycle ON transactions(destination_account_id, invoice_cycle_key)"
        );
        await tx.run("CREATE INDEX IF NOT EXISTS idx_patrimony_adj_book ON patrimony_adjustments(book_id, entity_id)");
      },
    },
    {
      version: 5,
      name: "005_open_finance_pluggy",
      up: async (tx) => {
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_config (
          user_id TEXT PRIMARY KEY,
          client_id TEXT NOT NULL,
          client_secret_enc TEXT NOT NULL,
          webhook_secret_enc TEXT,
          pluggy_webhook_id TEXT,
          webhook_url TEXT,
          auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
          last_sync_at TEXT,
          last_error TEXT,
          updated_at TEXT NOT NULL
        )`);
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_items (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          pluggy_item_id TEXT UNIQUE NOT NULL,
          connector_name TEXT NOT NULL,
          connector_image_url TEXT,
          status TEXT NOT NULL DEFAULT 'UPDATED',
          last_synced_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL
        )`);
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_mappings (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          pluggy_item_id TEXT NOT NULL,
          pluggy_account_id TEXT UNIQUE NOT NULL,
          pluggy_account_name TEXT NOT NULL,
          pluggy_account_type TEXT NOT NULL,
          book_id TEXT NOT NULL,
          folio_account_id TEXT NOT NULL,
          last_synced_at TEXT,
          last_balance_cents INTEGER,
          created_at TEXT NOT NULL
        )`);
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_provision_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          token_hash TEXT UNIQUE NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        )`);
        await tx.run("CREATE INDEX IF NOT EXISTS idx_of_items_user ON open_finance_items(user_id)");
        await tx.run("CREATE INDEX IF NOT EXISTS idx_of_mappings_user ON open_finance_mappings(user_id)");
        await tx.run("CREATE INDEX IF NOT EXISTS idx_of_mappings_item ON open_finance_mappings(pluggy_item_id)");
        await tx.run("CREATE INDEX IF NOT EXISTS idx_of_mappings_folio_acc ON open_finance_mappings(folio_account_id)");
      },
    },
    {
      version: 6,
      name: "006_open_finance_bills",
      up: async (tx) => {
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_bills (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          card_id TEXT NOT NULL,
          pluggy_bill_id TEXT UNIQUE NOT NULL,
          cycle_key TEXT NOT NULL,
          due_date TEXT NOT NULL,
          total_cents INTEGER NOT NULL,
          minimum_payment_cents INTEGER,
          updated_at TEXT NOT NULL
        )`);
        await tx.run("CREATE INDEX IF NOT EXISTS idx_of_bills_book_card ON open_finance_bills(book_id, card_id, cycle_key)");
      },
    },
    {
      version: 7,
      name: "007_open_finance_reserves_investments",
      up: async (tx) => {
        if (!(await hasColumn(tx, "reserves", "source"))) {
          await tx.run("ALTER TABLE reserves ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
        }
        if (!(await hasColumn(tx, "reserves", "external_id"))) {
          await tx.run("ALTER TABLE reserves ADD COLUMN external_id TEXT");
        }
        if (!(await hasColumn(tx, "investments", "source"))) {
          await tx.run("ALTER TABLE investments ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
        }
        if (!(await hasColumn(tx, "investments", "external_id"))) {
          await tx.run("ALTER TABLE investments ADD COLUMN external_id TEXT");
        }
        await tx.run("CREATE INDEX IF NOT EXISTS idx_reserves_book_ext ON reserves(book_id, external_id)");
        await tx.run("CREATE INDEX IF NOT EXISTS idx_investments_book_ext ON investments(book_id, external_id)");
      },
    },
    {
      version: 8,
      name: "008_internal_transfer_override",
      up: async (tx) => {
        if (!(await hasColumn(tx, "transactions", "internal_transfer_override"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN internal_transfer_override TEXT");
        }
      },
    },
    {
      version: 9,
      name: "009_suppressed_recurrences",
      up: async (tx) => {
        await tx.run(`CREATE TABLE IF NOT EXISTS open_finance_suppressed_recurrences (
          book_id TEXT NOT NULL,
          recurrence_group_id TEXT NOT NULL,
          suppressed_at TEXT NOT NULL,
          PRIMARY KEY (book_id, recurrence_group_id)
        )`);
      },
    },
    {
      version: 10,
      name: "010_competence_offset_and_recurring_rules",
      up: async (tx) => {
        if (!(await hasColumn(tx, "transactions", "competence_offset_months"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN competence_offset_months INTEGER");
        }
        await tx.run(`CREATE TABLE IF NOT EXISTS recurring_rules (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          account_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          description TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          day_of_month INTEGER NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT,
          category_id TEXT,
          tags_json TEXT NOT NULL DEFAULT '[]',
          is_pix INTEGER NOT NULL DEFAULT 0,
          competence_offset_months INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL
        )`);
        await tx.run("CREATE INDEX IF NOT EXISTS idx_recurring_rules_book ON recurring_rules(book_id, active)");
      },
    },
    {
      version: 11,
      name: "011_transaction_classification",
      up: async (tx) => {
        if (!(await hasColumn(tx, "transactions", "bank_description"))) {
          await tx.run("ALTER TABLE transactions ADD COLUMN bank_description TEXT");
        }
        if (!(await hasColumn(tx, "transactions", "classification_edited_by_user"))) {
          await tx.run(
            "ALTER TABLE transactions ADD COLUMN classification_edited_by_user INTEGER NOT NULL DEFAULT 0"
          );
        }
        await tx.run(
          "UPDATE transactions SET bank_description = description WHERE source = 'open_finance' AND bank_description IS NULL"
        );
      },
    },
    {
      version: 12,
      name: "012_reclassify_open_finance_card_bill_payments",
      up: async (tx) => {
        const billPayRe =
          /\b(pagamento\s+(recebido|de\s+fatura|da\s+fatura|fatura|efetuado|cartao|debito\s+automatico|em\s+conta|pix|boleto|internet)|pagto\s+(da\s+|de\s+)?fatura|pgto\s+(da\s+|de\s+)?fatura|debito\s+automatico|credit\s+card\s+payment|bill\s+payment)\b/i;
        const rows = await tx.query<{ id: string; account_id: string; desc_text: string }>(
          `SELECT t.id, t.account_id, COALESCE(t.bank_description, t.description) AS desc_text
           FROM transactions t
           INNER JOIN accounts a ON a.id = t.account_id
           WHERE t.source = 'open_finance'
             AND t.user_corrected = 0
             AND t.kind = 'income'
             AND a.type = 'card'`
        );
        for (const r of rows) {
          const norm = String(r.desc_text || "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "");
          if (!billPayRe.test(norm)) continue;
          await tx.run(
            `UPDATE transactions
             SET kind = 'transfer',
                 transfer_subtype = 'invoice_payment',
                 destination_account_id = $1,
                 refund_of_tx_id = NULL
             WHERE id = $2`,
            [String(r.account_id), String(r.id)]
          );
        }
      },
    },
  ];

  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    await db.withTransaction(async (tx) => {
      await m.up(tx);
      await tx.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES ($1, $2, $3)", [
        m.version,
        m.name,
        new Date().toISOString(),
      ]);
    });
  }
}

export async function createDb(databaseUrl?: string): Promise<DbClient> {
  const url = (databaseUrl ?? process.env.DATABASE_URL ?? "").trim();

  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    const localPg =
      url.includes("localhost") ||
      url.includes("127.0.0.1") ||
      url.includes("@postgres:") ||
      /[?&]sslmode=disable(?:&|$)/i.test(url);
    const pool = new Pool({
      connectionString: url,
      ...(localPg ? { ssl: false } : {}),
    });

    const wrapClient = (c: Pool | PoolClient): DbExecutor => ({
      driver: "postgres",
      async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
        const res = await c.query(sql, params);
        return res.rows as T[];
      },
      async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
        const res = await c.query(sql, params);
        return res.rows[0] as T | undefined;
      },
      async run(sql: string, params: unknown[] = []): Promise<void> {
        await c.query(sql, params);
      },
    });

    const db: DbClient = {
      ...wrapClient(pool),
      async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(wrapClient(client));
          await client.query("COMMIT");
          return result;
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        } finally {
          client.release();
        }
      },
      async close(): Promise<void> {
        await pool.end();
      },
    };

    await runMigrations(db);
    return db;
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
  sqlite.exec("PRAGMA busy_timeout = 5000;");
  sqlite.exec("PRAGMA synchronous = NORMAL;");
  sqlite.exec("PRAGMA foreign_keys = OFF;");

  const sqliteExec: DbExecutor = {
    driver: "sqlite",
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      return stmt.all(...p.values) as T[];
    },
    async get<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T | undefined> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      return stmt.get(...p.values) as T | undefined;
    },
    async run(sql: string, params: unknown[] = []): Promise<void> {
      const p = prepareSqlite(sql, params);
      const stmt = sqlite.prepare(p.sql);
      stmt.run(...p.values);
    },
  };

  // Mutex simples para serializar transações async na única conexão SQLite
  let txChain: Promise<unknown> = Promise.resolve();

  const db: DbClient = {
    ...sqliteExec,
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        sqlite.exec("BEGIN IMMEDIATE;");
        try {
          const result = await fn(sqliteExec);
          sqlite.exec("COMMIT;");
          return result;
        } catch (err) {
          try {
            sqlite.exec("ROLLBACK;");
          } catch {
            /* ignore rollback error if already aborted */
          }
          throw err;
        }
      };
      const next = txChain.then(run, run);
      txChain = next.catch(() => undefined);
      return next;
    },
    async close(): Promise<void> {
      sqlite.close();
    },
  };

  await runMigrations(db);
  return db;
}
