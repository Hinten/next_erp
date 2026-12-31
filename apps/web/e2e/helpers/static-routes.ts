/**
 * The `(app)` routes that render without an :id, visited one by one by
 * `all-pages.smoke.spec.ts`. A plain module so `spec-conventions.test.ts` can
 * compare it with the `app/(app)` tree without loading Playwright: a new static
 * page must land here or in `SMOKE_EXCLUDED_ROUTES`, or that test fails.
 */
export const STATIC_ROUTES: string[] = [
  '/inicio',
  '/chat',
  '/chat/vinculos-whatsapp',
  '/pedidos',
  '/pedidos/novo',
  '/pedidos/entradas',
  '/pedidos/entradas/novo',
  '/despacho/checkout',
  '/operacoes',
  '/operacoes/novo',
  '/motivos-incidente',
  '/motivos-incidente/novo',
  '/bandeiras-cartao',
  '/bandeiras-cartao/novo',
  '/nfe/exportar',
  '/nfe/comunicacoes',
  '/produtos',
  '/produtos/novo',
  '/variacoes',
  '/variacoes/novo',
  '/categorias',
  '/categorias/novo',
  '/medidas',
  '/medidas/novo',
  '/listas-de-precos',
  '/listas-de-precos/novo',
  '/produtos/problemas',
  '/produtos/recalcular-precos',
  '/produtos/alterar-precos',
  '/depositos',
  '/depositos/novo',
  '/etiquetas',
  '/balanco',
  '/balanco/novo',
  '/clientes',
  '/clientes/novo',
  '/canais',
  '/canais/amazon',
  '/canais/amazon/novo',
  '/canais/balcao',
  '/canais/balcao/novo',
  '/canais/facebook',
  '/canais/loja-integrada',
  '/canais/loja-integrada/novo',
  '/canais/magalu',
  '/canais/mercado-livre',
  '/canais/mercado-livre/novo',
  '/canais/shopee',
  '/canais/shopee/novo',
  '/canais/tiktok',
  '/canais/tiktok/novo',
  '/canais/whatsapp',
  '/canais/whatsapp/novo',
  '/whatsapp',
  '/logistica/fob',
  '/logistica/fob/novo',
  '/logistica/melhor-envios',
  '/logistica/melhor-envios/novo',
  '/logistica/motoboy',
  '/logistica/motoboy/novo',
  '/logistica/retirada',
  '/logistica/retirada/novo',
  '/pagamentos',
  '/pagamentos/mercado-pago',
  '/pagamentos/mercado-pago/novo',
  '/relatorios',
  '/relatorios/vendas',
  '/relatorios/produtos',
  '/relatorios/checkouts',
  '/relatorios/mais-vendidos',
  '/relatorios/localizacao-produtos',
  '/relatorios/vendas-estampas',
  '/configuracoes',
  '/configuracoes/ia',
  '/configuracoes/filiais',
  '/configuracoes/filiais/novo',
  '/configuracoes/cargos',
  '/configuracoes/cargos/novo',
  '/configuracoes/usuarios',
  '/configuracoes/usuarios/novo',
];

/**
 * Static `(app)` routes the smoke deliberately does not visit, each with the
 * reason. Prefer `STATIC_ROUTES`: an entry here is a page with no load,
 * permission, page-error or theme check.
 */
export const SMOKE_EXCLUDED_ROUTES: Record<string, string> = {
  '/despacho/checkout/harness':
    'development-only perf harness; a production build renders only a notice',
  '/pedidos/preview-impressao':
    'development-only print preview; a production build renders only a notice',
  '/produtos/revisoes':
    'superuser-only: the run-wide user gets the "Acesso restrito" alert, which has ' +
    'no heading. Covered by produto-revisoes.emulator.e2e.spec.ts',
  '/configuracoes/ia/mcp':
    'superuser-only OAuth consent screen that also needs a server-issued ' +
    '?requestId; the run-wide user gets the "Acesso restrito" alert',
};
