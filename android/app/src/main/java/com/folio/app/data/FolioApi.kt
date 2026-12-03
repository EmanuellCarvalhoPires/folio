package com.folio.app.data

/**
 * Contrato da API em nuvem do Folio para o app Android enxuto (ADR-0004).
 * Aponte BASE_URL para a URL de produção gerada no Grok Builder.
 *
 * Escopo Android enxuto (Simple Finances layout):
 * - POST /api/auth/login, POST /api/auth/recover
 * - GET  /api/books
 * - GET  /api/books/{bookId}/overview?year={y}&month={m}
 * - POST /api/books/{bookId}/transactions
 * - PATCH /api/books/{bookId}/transactions/{txId}
 * - DELETE /api/books/{bookId}/transactions/{txId}
 *
 * Fora do Android de propósito: faturas, reservas, contas/bancos dedicadas,
 * categorias, log da IA, exportação, token MCP e seletor de tema.
 */
object FolioCloudConfig {
    const val BASE_URL = "https://SEU-APP-FOLIO.grokbuilder.cloud"
}
