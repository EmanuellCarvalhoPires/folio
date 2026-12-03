# Folio Android (Enxuto · Kotlin + Jetpack Compose)

Módulo nativo preparado para conectar à mesma API em nuvem do **Grok Builder** (`FolioCloudConfig.BASE_URL`).

- **Referência de layout:** `SimpleFinances` + frames `android-* · v2 · Mobile · Claro/Escuro` em `folio-v2.pen`.
- **Escopo (ADR-0004):** Entrar, Recuperar senha, Trocar livro (`Meus Livros`), Mês (pílulas Ano/Mês, Resumo Receitas/Despesas/Economia, Donut por categoria, strip rápido Nubank/Itaú/PicPay/MP + Carteira, lista de lançamentos, FAB `+`), Novo/Editar lançamento e estados (`vazio`, `carregando`, `sem-internet`, `erro-salvar`).
- **Tokens oficiais:** `FolioTheme.kt` espelha 1:1 `Design System/project/tokens.css`.
