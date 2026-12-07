import { createDb } from "./db.js";
import { generateRecoveryKey, hashPassword, newId } from "./auth.js";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string | boolean> } {
  const command = argv[0] || "";
  const flags: Record<string, string | boolean> = {};
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return { command, flags };
}

const DEFAULT_CATEGORIES: [string, string, string][] = [
  ["Moradia", "#0D6E6B", "home"],
  ["Alimentação", "#6A11B3", "shopping-bag"],
  ["Transporte", "#A84400", "car"],
  ["Saúde", "#0D7D47", "heart-pulse"],
  ["Assinaturas & Serviços", "#0069A8", "layers"],
  ["Salário & Renda", "#157347", "briefcase"],
  ["Geral", "#526275", "tags"],
];

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const databaseUrl = typeof flags.db === "string" ? flags.db : process.env.DATABASE_URL;
  const db = await createDb(databaseUrl);

  try {
    if (command === "create-user") {
      const name = String(flags.name || "").trim();
      const email = String(flags.email || "").trim().toLowerCase();
      const password = String(flags.password || "");
      const bookName = String(flags.book || "Pessoal").trim();
      const upsert = Boolean(flags.upsert);

      if (!name || !email || password.length < 6) {
        console.error("Uso: cli-admin create-user --name <nome> --email <email> --password <min6> [--book Pessoal] [--upsert]");
        process.exit(1);
      }

      const recovery = generateRecoveryKey();
      const now = new Date().toISOString();

      const result = await db.withTransaction(async (tx) => {
        const existing = await tx.get<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
        let userId: string;
        let createdUser = false;

        if (existing) {
          if (!upsert) {
            throw new Error(`Usuário ${email} já existe. Use --upsert para atualizar senha e chave de recuperação.`);
          }
          userId = existing.id;
          await tx.run(
            "UPDATE users SET name = $1, password_hash = $2, recovery_key_hash = $3 WHERE id = $4",
            [name, hashPassword(password), recovery.hash, userId]
          );
        } else {
          userId = newId("usr");
          createdUser = true;
          await tx.run(
            "INSERT INTO users (id, name, email, password_hash, recovery_key_hash, theme, created_at) VALUES ($1,$2,$3,$4,$5,'light',$6)",
            [userId, name, email, hashPassword(password), recovery.hash, now]
          );
        }

        const existingBook = await tx.get<{ id: string }>("SELECT id FROM books WHERE user_id = $1 LIMIT 1", [userId]);
        let bookId = existingBook?.id ?? null;
        if (!bookId && bookName) {
          bookId = newId("book");
          await tx.run(
            "INSERT INTO books (id, user_id, name, type, color, created_at) VALUES ($1,$2,$3,'individual','#0D6E6B',$4)",
            [bookId, userId, bookName, now]
          );
          await tx.run(
            "INSERT INTO accounts (id, book_id, bank_id, name, type, balance_cents, agency_info, created_at) VALUES ($1,$2,NULL,$3,'wallet',0,$4,$5)",
            [newId("acc"), bookId, "Carteira (Dinheiro vivo)", "Sem banco · Saldo não fica negativo", now]
          );
          for (const [catName, color, icon] of DEFAULT_CATEGORIES) {
            await tx.run(
              "INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)",
              [newId("cat"), bookId, catName, color, icon]
            );
          }
        }

        return { userId, email, name, createdUser, bookId, recoveryKey: recovery.raw };
      });

      console.log(JSON.stringify({ ok: true, ...result }, null, 2));
      return;
    }

    if (command === "reset-password") {
      const email = String(flags.email || "").trim().toLowerCase();
      const password = String(flags.password || "");
      const rotate = Boolean(flags["rotate-recovery-key"]);
      if (!email || password.length < 6) {
        console.error("Uso: cli-admin reset-password --email <email> --password <min6> [--rotate-recovery-key]");
        process.exit(1);
      }

      const existing = await db.get<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
      if (!existing) {
        throw new Error(`Usuário ${email} não encontrado.`);
      }

      let newRecoveryKey: string | undefined;
      if (rotate) {
        const rec = generateRecoveryKey();
        newRecoveryKey = rec.raw;
        await db.run("UPDATE users SET password_hash = $1, recovery_key_hash = $2 WHERE id = $3", [
          hashPassword(password),
          rec.hash,
          existing.id,
        ]);
      } else {
        await db.run("UPDATE users SET password_hash = $1 WHERE id = $2", [hashPassword(password), existing.id]);
      }

      console.log(JSON.stringify({ ok: true, email, ...(newRecoveryKey ? { recoveryKey: newRecoveryKey } : {}) }, null, 2));
      return;
    }

    if (command === "rotate-recovery-key") {
      const email = String(flags.email || "").trim().toLowerCase();
      if (!email) {
        console.error("Uso: cli-admin rotate-recovery-key --email <email>");
        process.exit(1);
      }
      const existing = await db.get<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
      if (!existing) throw new Error(`Usuário ${email} não encontrado.`);
      const rec = generateRecoveryKey();
      await db.run("UPDATE users SET recovery_key_hash = $1 WHERE id = $2", [rec.hash, existing.id]);
      console.log(JSON.stringify({ ok: true, email, recoveryKey: rec.raw }, null, 2));
      return;
    }

    if (command === "recalculate-balances") {
      const email = String(flags.email || "").trim().toLowerCase();
      const bookName = typeof flags.book === "string" ? flags.book.trim() : "";
      const asOf = typeof flags["as-of"] === "string" ? flags["as-of"].trim() : new Date().toISOString().slice(0, 10);
      if (!email) {
        console.error("Uso: cli-admin recalculate-balances --email <email> [--book Pessoal] [--as-of YYYY-MM-DD]");
        process.exit(1);
      }
      const user = await db.get<{ id: string }>("SELECT id FROM users WHERE lower(email) = lower($1)", [email]);
      if (!user) throw new Error(`Usuário ${email} não encontrado.`);

      const books = bookName
        ? await db.query<{ id: string; name: string }>(
            "SELECT id, name FROM books WHERE user_id = $1 AND lower(name) = lower($2)",
            [user.id, bookName]
          )
        : await db.query<{ id: string; name: string }>("SELECT id, name FROM books WHERE user_id = $1", [user.id]);

      const report: Record<string, { name: string; balanceBRL: number }[]> = {};
      await db.withTransaction(async (tx) => {
        for (const b of books) {
          const accounts = await tx.query<{ id: string; bank_id: string | null; name: string; type: string }>(
            "SELECT id, bank_id, name, type FROM accounts WHERE book_id = $1 ORDER BY created_at ASC",
            [b.id]
          );
          const checkingByBank = new Map<string, string>();
          const totals = new Map<string, number>();
          for (const a of accounts) {
            if (a.type === "checking" || a.type === "wallet") {
              totals.set(a.id, 0);
              if (a.type === "checking" && a.bank_id && !checkingByBank.has(a.bank_id)) {
                checkingByBank.set(a.bank_id, a.id);
              }
            }
          }
          const accById = new Map(accounts.map((a) => [a.id, a]));
          const txs = await tx.query<{ account_id: string; kind: string; amount_cents: number; date: string; refunded: number }>(
            "SELECT account_id, kind, amount_cents, date, refunded FROM transactions WHERE book_id = $1 AND kind IN ('income', 'expense') AND refunded = 0 AND date <= $2",
            [b.id, asOf]
          );
          for (const t of txs) {
            const acc = accById.get(t.account_id);
            if (!acc) continue;
            const targetId = acc.type === "card" ? (acc.bank_id ? checkingByBank.get(acc.bank_id) : undefined) : acc.id;
            if (!targetId || !totals.has(targetId)) continue;
            const delta = t.kind === "income" ? Number(t.amount_cents) : -Number(t.amount_cents);
            totals.set(targetId, (totals.get(targetId) ?? 0) + delta);
          }
          report[b.name] = [];
          for (const [accId, cents] of totals.entries()) {
            const acc = accById.get(accId)!;
            const safeCents = acc.type === "wallet" ? Math.max(0, cents) : cents;
            await tx.run("UPDATE accounts SET balance_cents = $1 WHERE id = $2", [safeCents, accId]);
            report[b.name].push({ name: acc.name, balanceBRL: Number((safeCents / 100).toFixed(2)) });
          }
        }
      });

      console.log(JSON.stringify({ ok: true, asOf, balances: report }, null, 2));
      return;
    }

    console.error("Comandos disponíveis: create-user | reset-password | rotate-recovery-key | recalculate-balances");
    process.exit(1);
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exit(1);
});
