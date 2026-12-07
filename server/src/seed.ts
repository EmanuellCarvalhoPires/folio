import type { DbClient } from "./db.js";
import { hashPassword } from "./auth.js";

export const DEMO_EMAIL = "voce@folio.app";

export function demoPasswordFromEnv(): string {
  return (process.env.DEMO_PASSWORD || "").trim();
}

export async function seedDemoIfEmpty(db: DbClient, passwordOverride?: string): Promise<void> {
  const existing = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users");
  if (existing && Number(existing.c) > 0) return;

  const password = (passwordOverride ?? demoPasswordFromEnv()).trim();
  if (!password) return;

  const now = "2026-12-03T12:00:00.000Z";
  const userId = "usr_demo";

  await db.run(
    "INSERT INTO users (id, name, email, password_hash, theme, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    [userId, "Rafael", DEMO_EMAIL, hashPassword(password), "light", now]
  );

  // Livros (Pessoal + Comercial)
  await db.run(
    "INSERT INTO books (id, user_id, name, type, color, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    ["book_pessoal", userId, "Pessoal", "individual", "#0D6E6B", now]
  );
  await db.run(
    "INSERT INTO books (id, user_id, name, type, color, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    ["book_comercial", userId, "Consultoria", "comercial", "#5B4CE6", now]
  );

  // 4 Bancos principais no Livro Pessoal + 1 no Comercial
  const banks = [
    ["bnk_nubank", "book_pessoal", "Nubank", "nubank", "Nu", "#6A11B3"],
    ["bnk_itau", "book_pessoal", "Itaú", "itau", "It", "#A84400"],
    ["bnk_picpay", "book_pessoal", "PicPay", "picpay", "PP", "#0D7D47"],
    ["bnk_mp", "book_pessoal", "Mercado Pago", "mp", "MP", "#0069A8"],
    ["bnk_mp_com", "book_comercial", "Mercado Pago PJ", "mp", "MP", "#0069A8"],
  ];
  for (const b of banks) {
    await db.run(
      "INSERT INTO banks (id, book_id, name, slug, monogram, color, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [...b, now]
    );
  }

  // Contas correntes, Cartões e Carteira (PicPay com saldo negativo -R$ 120,00 conforme ADR-0003)
  // initial_balance_cents ajustado para que o saldo derivado (initial + txs seedadas) resulte exatamente no saldo esperado
  const accounts: [string, string, string | null, string, string, number, number, string | null, number | null, number | null, number | null, string | null][] = [
    ["acc_nu_cc", "book_pessoal", "bnk_nubank", "Nubank · Conta corrente", "checking", 482000, 482000, null, null, null, null, "Ag 0001 · Pix principal"],
    ["acc_nu_card", "book_pessoal", "bnk_nubank", "Nubank Ultravioleta", "card", 0, 0, "4829", 600000, 10, 17, null],
    ["acc_itau_cc", "book_pessoal", "bnk_itau", "Itaú · Conta corrente", "checking", -68920, 541080, null, null, null, null, "Ag 3410 · Salário e boletos"],
    ["acc_itau_card", "book_pessoal", "bnk_itau", "Itaú Click Platinum", "card", 0, 0, "7314", 450000, 5, 12, null],
    ["acc_pp_cc", "book_pessoal", "bnk_picpay", "PicPay · Conta corrente", "checking", -12000, -12000, null, null, null, null, "Saldo negativo após Pix"],
    ["acc_pp_card", "book_pessoal", "bnk_picpay", "PicPay Card Gold", "card", 0, 0, "2190", 250000, 18, 25, null],
    ["acc_mp_cc", "book_pessoal", "bnk_mp", "Mercado Pago · Conta corrente", "checking", 79000, 79000, null, null, null, null, "Conta digital · Pix QR"],
    ["acc_mp_card", "book_pessoal", "bnk_mp", "Mercado Pago Visa", "card", 0, 0, "8841", 300000, 22, 1, null],
    ["acc_wallet", "book_pessoal", null, "Carteira (Dinheiro vivo)", "wallet", 34000, 34000, null, null, null, null, "Sem banco · Saldo não fica negativo"],
    ["acc_com_cc", "book_comercial", "bnk_mp_com", "Mercado Pago PJ · Corrente", "checking", 610000, 1260000, null, null, null, null, "Recebimentos de projetos"],
  ];
  for (const a of accounts) {
    await db.run(
      "INSERT INTO accounts (id, book_id, bank_id, name, type, initial_balance_cents, balance_cents, last4, limit_cents, closing_day, due_day, agency_info, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
      [...a, now]
    );
  }

  // Categorias e Etiquetas
  const categories = [
    ["cat_moradia", "book_pessoal", "Moradia", "#0D6E6B", "home"],
    ["cat_alimentacao", "book_pessoal", "Alimentação", "#6A11B3", "shopping-bag"],
    ["cat_servicos", "book_pessoal", "Assinaturas & Serviços", "#0069A8", "layers"],
    ["cat_saude", "book_pessoal", "Saúde", "#0D7D47", "heart-pulse"],
    ["cat_transporte", "book_pessoal", "Transporte", "#A84400", "car"],
    ["cat_salario", "book_pessoal", "Salário & Renda", "#157347", "briefcase"],
    ["cat_compras", "book_pessoal", "Compras & Equipamentos", "#5B4CE6", "shopping-bag"],
    ["cat_com_rec", "book_comercial", "Honorários", "#157347", "briefcase"],
    ["cat_com_infra", "book_comercial", "Infraestrutura Cloud", "#0069A8", "layers"],
  ];
  for (const c of categories) {
    await db.run("INSERT INTO categories (id, book_id, name, color, icon) VALUES ($1,$2,$3,$4,$5)", c);
  }

  const tags = [
    ["tag_casa", "book_pessoal", "casa"],
    ["tag_fixo", "book_pessoal", "fixo"],
    ["tag_viagem", "book_pessoal", "viagem"],
    ["tag_reembolso", "book_pessoal", "reembolso"],
  ];
  for (const t of tags) {
    await db.run("INSERT INTO tags (id, book_id, name) VALUES ($1,$2,$3)", t);
  }

  // 4 Reservas (1 por banco principal, nunca "Caixinha"!)
  const reserves = [
    ["res_nu", "book_pessoal", "acc_nu_cc", "Reserva de Emergência", 1050000, 1500000, "2026-12-31", 12.15, "turbo"],
    ["res_itau", "book_pessoal", "acc_itau_cc", "Viagem Japão 2027", 420000, 800000, "2027-12-15", 12.15, "comum"],
    ["res_pp", "book_pessoal", "acc_pp_cc", "Notebook Novo", 245000, 400000, "2027-06-30", 12.15, "turbo"],
    ["res_mp", "book_pessoal", "acc_mp_cc", "Impostos & Licenciamento", 130000, 200000, "2027-03-31", 12.15, "comum"],
  ];
  for (const r of reserves) {
    await db.run(
      "INSERT INTO reserves (id, book_id, checking_account_id, name, balance_cents, goal_cents, goal_date, cdi_annual_pct, mode, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [...r, now]
    );
  }

  // Lançamentos realistas (Dez/2026 + Nov/2026 para ciclos de fatura)
  const txs = [
    // Receita Salário Itaú
    { id: "tx_salario", bookId: "book_pessoal", accountId: "acc_itau_cc", kind: "income", desc: "Salário Mensal · CSP Tech", amount: 845000, date: "2026-12-01", cat: "cat_salario", tags: ["fixo"], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Aluguel Pix Itaú
    { id: "tx_aluguel", bookId: "book_pessoal", accountId: "acc_itau_cc", kind: "expense", desc: "Pix Aluguel · Apartamento", amount: 185000, date: "2026-12-01", cat: "cat_moradia", tags: ["casa", "fixo"], isPix: 1, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Farmácia PicPay alterada pela IA
    { id: "tx_drogasil", bookId: "book_pessoal", accountId: "acc_pp_card", kind: "expense", desc: "Farmácia Drogasil", amount: 8430, date: "2026-12-03", cat: "cat_saude", tags: [], isPix: 0, refunded: 0, aiCreated: 1, aiMod: now, corrected: 0 },
    // Carrefour Cartão Nubank (ciclo 2026-12)
    { id: "tx_carrefour", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Supermercado Carrefour", amount: 31240, date: "2026-12-02", cat: "cat_alimentacao", tags: ["casa"], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Assinatura Grok Cloud Mercado Pago (recorrente)
    { id: "tx_grok", bookId: "book_pessoal", accountId: "acc_mp_card", kind: "expense", desc: "Assinatura Grok Pro & Cloud", amount: 10990, date: "2026-12-02", cat: "cat_servicos", tags: ["fixo"], isPix: 0, refunded: 0, recGroup: "rec_grok", recActive: 1, aiCreated: 0, aiMod: null, corrected: 0 },
    // Restaurante Nubank parcelado 2/3
    { id: "tx_rest", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Restaurante Coco Bambu", amount: 14500, date: "2026-12-01", cat: "cat_alimentacao", tags: [], isPix: 0, refunded: 0, instGroup: "inst_rest", instNum: 2, instTot: 3, aiCreated: 0, aiMod: null, corrected: 0 },
    // Gastos adicionais no ciclo Dez/2026 do Nubank (11/nov -> 10/dez) para compor R$ 1.842,50 + 1 estornado!
    { id: "tx_nu_amazon", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Amazon Brasil · Teclado Mecânico", amount: 48690, date: "2026-11-18", cat: "cat_compras", tags: [], isPix: 0, refunded: 0, instGroup: "inst_amz", instNum: 2, instTot: 6, aiCreated: 0, aiMod: null, corrected: 0 },
    { id: "tx_nu_azul", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Azul Linhas Aéreas", amount: 64900, date: "2026-11-24", cat: "cat_transporte", tags: ["viagem"], isPix: 0, refunded: 0, instGroup: "inst_azul", instNum: 1, instTot: 4, aiCreated: 0, aiMod: null, corrected: 0 },
    { id: "tx_nu_posto", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Posto Ipiranga · Gasolina", amount: 24920, date: "2026-11-28", cat: "cat_transporte", tags: [], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Lançamento ESTORNADO no Nubank (mantém na lista, tira do total e trava IA)
    { id: "tx_nu_estorno", bookId: "book_pessoal", accountId: "acc_nu_card", kind: "expense", desc: "Centauro · Tênis (Devolvido)", amount: 12990, date: "2026-11-22", cat: "cat_compras", tags: [], isPix: 0, refunded: 1, aiCreated: 1, aiMod: "2026-11-22T15:00:00.000Z", corrected: 1 },
    // Itaú Click Platinum (fatura ciclo Nov/2026 atrasada + Dez/2026)
    { id: "tx_itau_mon", bookId: "book_pessoal", accountId: "acc_itau_card", kind: "expense", desc: "Monitor 27\" 4K · Parcela", amount: 30000, date: "2026-11-04", cat: "cat_compras", tags: [], isPix: 0, refunded: 0, instGroup: "inst_mon", instNum: 2, instTot: 6, aiCreated: 0, aiMod: null, corrected: 0 },
    { id: "tx_itau_ener", bookId: "book_pessoal", accountId: "acc_itau_card", kind: "expense", desc: "Passagem & Hotel Conferência", amount: 64520, date: "2026-11-02", cat: "cat_transporte", tags: ["reembolso"], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    { id: "tx_itau_dez", bookId: "book_pessoal", accountId: "acc_itau_card", kind: "expense", desc: "Monitor 27\" 4K · Parcela", amount: 30000, date: "2026-12-03", cat: "cat_compras", tags: [], isPix: 0, refunded: 0, instGroup: "inst_mon", instNum: 3, instTot: 6, aiCreated: 0, aiMod: null, corrected: 0 },
    // PicPay Card Gold (fatura paga)
    { id: "tx_pp_uber", bookId: "book_pessoal", accountId: "acc_pp_card", kind: "expense", desc: "Uber & 99 · Corridas do mês", amount: 33460, date: "2026-11-25", cat: "cat_transporte", tags: [], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Mercado Pago Visa
    { id: "tx_mp_meli", bookId: "book_pessoal", accountId: "acc_mp_card", kind: "expense", desc: "Mercado Livre · Escritório", amount: 51010, date: "2026-11-29", cat: "cat_compras", tags: ["casa"], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Aporte manual Itaú -> Reserva Viagem
    { id: "tx_aporte", bookId: "book_pessoal", accountId: "acc_itau_cc", reserveId: "res_itau", kind: "transfer", transferSubtype: "aporte", desc: "Aporte · Viagem Japão 2027", amount: 50000, date: "2026-12-02", cat: null, tags: ["viagem"], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
    // Livro Comercial
    { id: "tx_com_1", bookId: "book_comercial", accountId: "acc_com_cc", kind: "income", desc: "Projeto Arquitetura Cloud · Cliente A", amount: 650000, date: "2026-12-02", cat: "cat_com_rec", tags: [], isPix: 0, refunded: 0, aiCreated: 0, aiMod: null, corrected: 0 },
  ];

  for (const t of txs) {
    await db.run(
      `INSERT INTO transactions (
        id, book_id, account_id, destination_account_id, linked_book_id, linked_transaction_id, reserve_id,
        kind, transfer_subtype, description, amount_cents, date, category_id, tags_json,
        is_pix, refunded, installment_group_id, installment_number, installment_total,
        recurrence_group_id, recurrence_active, ai_created, ai_modified_at, user_corrected, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
      [
        t.id, t.bookId, t.accountId, null, null, null, t.reserveId ?? null,
        t.kind, t.transferSubtype ?? null, t.desc, t.amount, t.date, t.cat, JSON.stringify(t.tags),
        t.isPix, t.refunded, t.instGroup ?? null, t.instNum ?? null, t.instTot ?? null,
        t.recGroup ?? null, t.recActive ?? 0, t.aiCreated, t.aiMod, t.corrected, now
      ]
    );
  }

  // Estados iniciais de faturas (PicPay paga, Itaú Nov atrasada, Nubank/MP em aberto)
  await db.run(
    "INSERT INTO invoice_states (card_id, cycle_key, status, updated_at) VALUES ($1,$2,$3,$4)",
    ["acc_pp_card", "2026-12", "paid", now]
  );
  await db.run(
    "INSERT INTO invoice_states (card_id, cycle_key, status, updated_at) VALUES ($1,$2,$3,$4)",
    ["acc_itau_card", "2026-11", "overdue", now]
  );

  // Logs da IA (Grok Bot) — 2 desfazíveis + 1 travado por correção/estorno humano
  await db.run(
    `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      "ailog_1", userId, "book_pessoal", "Pessoal", "criar_lancamento",
      "Criou lançamento 'Farmácia Drogasil' (- R$ 84,30) no PicPay Card Gold",
      "transaction", "tx_drogasil", JSON.stringify({ action: "delete_transaction", transactionId: "tx_drogasil" }), 0, now
    ]
  );
  await db.run(
    `INSERT INTO ai_logs (id, user_id, book_id, book_name, tool_name, summary, entity_type, entity_id, snapshot_json, undone, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      "ailog_2", userId, "book_pessoal", "Pessoal", "criar_lancamento",
      "Criou lançamento 'Centauro · Tênis (Devolvido)' (- R$ 129,90) no Nubank Ultravioleta",
      "transaction", "tx_nu_estorno", JSON.stringify({ action: "delete_transaction", transactionId: "tx_nu_estorno" }), 0, "2026-11-22T15:00:00.000Z"
    ]
  );

}
