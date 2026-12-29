import type { PERM } from '@delfrance/auth';

type PermissionCatalog = typeof PERM;

/** Legacy grants can carry write or update, so mapped domains must expose a write bit. */
export type PermDomain = {
  [Domain in keyof PermissionCatalog]: PermissionCatalog[Domain] extends { write: bigint }
    ? Domain
    : never;
}[keyof PermissionCatalog];

/**
 * One legacy permission code (the `<code>` in a `'<code>__<verb>'` grant) and
 * the `PERM` domain it becomes (#173).
 *
 * `legacyPath` is the collection the legacy ruleset gated with that code
 * (`perm(request, "<code>", …)` in `.old/firestore.rules`), with every wildcard
 * written `*`. `registeredPath` is set when this repo still registers a
 * collection at that path (`ALL_DOMAINS`): the row's `domain` is then exactly
 * the domain the generated ruleset gates that collection with, and
 * `tabelaLegado.test.ts` fails if the two drift apart. Rows without it are
 * judgment calls, each with a `nota` saying why.
 *
 * `domain: null` = the collection has no counterpart here. Such a grant
 * translates to NOTHING, and `migrate.ts` logs every one
 * (`codigo-sem-dominio`) rather than dropping it silently.
 *
 * ⚠️ `p3`/`p4` (incident reasons / incidents) map to `pedido`, never to
 * `incidenteResolucao`: who may refund through Mercado Livre is #1234's
 * decision, not a translation.
 *
 * ⚠️ The translation WIDENS by construction: 70 legacy codes fold into 22
 * domains, so a cargo that held `p9__write` (order-state history) gets
 * `pedido.write`. That is exactly the bit the generated ruleset demands for
 * that collection, which is the point — but the dry-run log is where a
 * reviewer sees it happen.
 */
export interface LegacyPermCode {
  readonly code: string;
  readonly legacyPath: string;
  readonly domain: PermDomain | null;
  readonly registeredPath?: string;
  readonly nota?: string;
}

export const LEGACY_PERM_CODES: readonly LegacyPermCode[] = [
  { code: '10', legacyPath: 'listaDePrecos', domain: 'produto', registeredPath: 'listaDePrecos' },
  {
    code: '12',
    legacyPath: 'produtos/*/historicoDeCusto',
    domain: 'produto',
    nota: 'schema retired in #649; the history now lives in `produtos/{id}/historicoDeModificacoes`, gated by the produto domain',
  },
  { code: '13', legacyPath: 'categorias', domain: 'categoria', registeredPath: 'categorias' },
  { code: '14', legacyPath: 'produtos', domain: 'produto', registeredPath: 'produtos' },
  {
    code: '15',
    legacyPath: 'produtos/*/fotos',
    domain: 'arquivo',
    nota: 'product photos now live in `arquivos` (the arquivo domain), not a subcollection',
  },
  { code: '17', legacyPath: 'depositos', domain: 'estoque', registeredPath: 'depositos' },
  {
    code: '18',
    legacyPath: 'produtos/*/estoques',
    domain: 'estoque',
    registeredPath: 'produtos/{produtoId}/estoques',
  },
  {
    code: '1h',
    legacyPath: 'produtos/*/estoques/*/historicoEstoque',
    domain: 'estoque',
    registeredPath: 'produtos/{produtoId}/estoques/{estoqueId}/historicoEstoque',
  },
  {
    code: '1hp',
    legacyPath: 'produtos/*/historicoDePrecos',
    domain: 'produto',
    nota: 'schema retired in #649; the history now lives in `produtos/{id}/historicoDeModificacoes`, gated by the produto domain',
  },
  {
    code: '1p',
    legacyPath: 'produtos/*/imposto',
    domain: 'impostoProduto',
    registeredPath: 'produtos/{produtoId}/imposto',
  },
  {
    code: '1pc',
    legacyPath: 'categorias/*/imposto',
    domain: 'impostoCategoria',
    registeredPath: 'categorias/{categoriaId}/imposto',
  },
  {
    code: '20',
    legacyPath: 'grupoDeVariacoes',
    domain: 'produto',
    registeredPath: 'grupoDeVariacoes',
  },
  { code: '21', legacyPath: 'tabMedi', domain: 'produto', registeredPath: 'tabMedi' },
  {
    code: 'a1',
    legacyPath: 'chat/*/mensagem',
    domain: 'mensagem',
    registeredPath: 'chat/{conversaId}/mensagem',
  },
  { code: 'a2', legacyPath: 'chat', domain: 'chat', registeredPath: 'chat' },
  {
    code: 'ar',
    legacyPath: 'chat/*/resumo',
    domain: 'chat',
    nota: 'conversation summaries; not registered here, so they follow their parent `chat`',
  },
  { code: 'be22', legacyPath: 'balanco', domain: 'estoque', registeredPath: 'balanco' },
  {
    code: 'be23',
    legacyPath: 'balanco/*/movimento',
    domain: 'estoque',
    nota: 'renamed `balanco/{id}/movimentos` here, which the estoque domain gates',
  },
  {
    code: 'be25',
    legacyPath: 'balanco/*/relatorio',
    domain: 'estoque',
    nota: 'renamed `balanco/{id}/relatorios` here, which the estoque domain gates',
  },
  { code: 'c0', legacyPath: 'clientes', domain: 'cliente', registeredPath: 'clientes' },
  {
    code: 'c1',
    legacyPath: 'clientes/*/enderecos',
    domain: 'endereco',
    registeredPath: 'clientes/{clienteId}/enderecos',
  },
  { code: 'c2', legacyPath: 'CMUN', domain: 'cmun', registeredPath: 'CMUN' },
  {
    code: 'can',
    legacyPath: 'pedidos/*/nfev4/*/cancelamento',
    domain: 'nfe',
    nota: 'cancellation events of a note; not registered here, so they follow their parent `nfev4`',
  },
  {
    code: 'cce',
    legacyPath: 'pedidos/*/nfev4/*/cce',
    domain: 'fiscal',
    nota: 'renamed `pedidos/{id}/nfev4/{id}/cartacorrecao` here, which the fiscal domain gates',
  },
  {
    code: 'cer',
    legacyPath: 'filiais/*/certificados',
    domain: 'fiscal',
    nota: 'the filial A1 certificate; not a collection here, and fiscal gates the filial NF-e config',
  },
  {
    code: 'ep1',
    legacyPath: 'filiais/*/enviNfe/*/epec',
    domain: 'fiscal',
    nota: 'EPEC events; not registered here, so they follow their parent `enviNfe` (fiscal)',
  },
  {
    code: 'et0',
    legacyPath: 'etiquetas',
    domain: null,
    nota: 'no `etiquetas` collection here; labels print from the pedido row',
  },
  {
    code: 'fbt',
    legacyPath: 'integracao/*/token',
    domain: 'integracao',
    nota: 'a channel token; not registered here, so it follows its parent `integracao`',
  },
  {
    code: 'g0',
    legacyPath: 'grupoeconomico',
    domain: null,
    nota: 'the legacy multi-database grouping; this app has one database',
  },
  { code: 'g1', legacyPath: 'filiais', domain: 'configuracoes', registeredPath: 'filiais' },
  {
    code: 'g2',
    legacyPath: 'grupoeconomico/*/grupPriv',
    domain: null,
    nota: 'the legacy multi-database grouping; this app has one database',
  },
  { code: 'i0', legacyPath: 'integracao', domain: 'integracao', registeredPath: 'integracao' },
  {
    code: 'i3',
    legacyPath: 'produtos/*/produtoMagalu2',
    domain: 'produto',
    registeredPath: 'produtos/{produtoId}/produtoMagalu2',
  },
  {
    code: 'inu',
    legacyPath: 'filiais/*/inutilizacao',
    domain: 'fiscal',
    registeredPath: 'filiais/{filialId}/inutilizacao',
  },
  {
    code: 'l2',
    legacyPath: 'categorias/*/categorialojaintegrada',
    domain: 'categoria',
    nota: 'a categoria channel link; not registered here, so it follows its parent `categorias`',
  },
  {
    code: 'l3',
    legacyPath: 'produtos/*/produtolojaintegrada',
    domain: 'produto',
    registeredPath: 'produtos/{produtoId}/produtolojaintegrada',
  },
  {
    code: 'lm',
    legacyPath: 'integracao/*/pedManager',
    domain: 'integracao',
    nota: 'not registered here, so it follows its parent `integracao`',
  },
  {
    code: 'm1',
    legacyPath: 'integracao/*/token6h',
    domain: 'integracao',
    nota: 'a server-only token store; not registered here (no client access), so the code follows its parent `integracao`',
  },
  {
    code: 'm2',
    legacyPath: 'integracao/*/tokenDuravel',
    domain: 'integracao',
    nota: 'a server-only token store; not registered here (no client access), so the code follows its parent `integracao`',
  },
  {
    code: 'm4',
    legacyPath: 'notificacoesMercadoLivre',
    domain: 'integracao',
    nota: 'a server-only webhook log; not registered here (no client access), so the code folds into `integracao`, the domain of the accounts it belongs to',
  },
  {
    code: 'm6',
    legacyPath: 'produtos/*/produtoMercadoLivre',
    domain: 'produto',
    registeredPath: 'produtos/{produtoId}/produtoMercadoLivre',
  },
  {
    code: 'm7',
    legacyPath: 'produtos/*/variacaoMercadoLivre',
    domain: 'produto',
    registeredPath: 'produtos/{produtoId}/variacaoMercadoLivre',
  },
  {
    code: 'ma',
    legacyPath: 'pedidos/*/orderML',
    domain: 'pedido',
    registeredPath: 'pedidos/{pedidoId}/orderML',
  },
  {
    code: 'mb',
    legacyPath: 'questionsML',
    domain: 'integracao',
    nota: 'a server-only legacy queue; not registered here (no client access), so the code folds into `integracao`, like `notificacoesMercadoLivre`',
  },
  {
    code: 'mp',
    legacyPath: 'notificacoesMercadoPago',
    domain: 'integracao',
    nota: 'not registered here; follows its Mercado Livre twin `notificacoesMercadoLivre`',
  },
  {
    code: 'mx',
    legacyPath: 'pedidos/*/linkPgtoMercadoPago',
    domain: 'pagamento',
    registeredPath: 'pedidos/{pedidoId}/linkPgtoMercadoPago',
  },
  {
    code: 'nf0',
    legacyPath: 'filiais/*/nfe',
    domain: 'fiscal',
    nota: 'per-filial NF-e state; not registered here, and fiscal gates the filial NF-e config',
  },
  {
    code: 'nf1',
    legacyPath: 'filiais/*/enviNfe',
    domain: 'fiscal',
    registeredPath: 'filiais/{filialId}/enviNfe',
  },
  {
    code: 'p0',
    legacyPath: 'metodo_pgto',
    domain: 'metodoPagamento',
    registeredPath: 'metodo_pgto',
  },
  {
    code: 'p3',
    legacyPath: 'motivosincidentes',
    domain: 'pedido',
    registeredPath: 'motivosincidentes',
  },
  {
    code: 'p4',
    legacyPath: 'pedidos/*/incidentes',
    domain: 'pedido',
    registeredPath: 'pedidos/{pedidoId}/incidentes',
  },
  { code: 'p6', legacyPath: 'operacao', domain: 'fiscal', registeredPath: 'operacao' },
  {
    code: 'p7',
    legacyPath: 'pedidos/*/pagamentos',
    domain: 'pagamento',
    registeredPath: 'pedidos/{pedidoId}/pagamentos',
  },
  { code: 'p8', legacyPath: 'pedidos', domain: 'pedido', registeredPath: 'pedidos' },
  {
    code: 'p9',
    legacyPath: 'pedidos/*/historicoEstadoPedido',
    domain: 'pedido',
    registeredPath: 'pedidos/{pedidoId}/historicoEstadoPedido',
  },
  {
    code: 'pb',
    legacyPath: 'bandeirasCartao',
    domain: 'pagamento',
    registeredPath: 'bandeirasCartao',
  },
  {
    code: 'pc',
    legacyPath: 'pedidos/*/checkout',
    domain: 'pedido',
    registeredPath: 'pedidos/{pedidoId}/checkout',
  },
  {
    code: 'pf',
    legacyPath: 'pedidos/*/historicoFtIni',
    domain: 'pedido',
    registeredPath: 'pedidos/{pedidoId}/historicoFtIni',
  },
  {
    code: 'ph',
    legacyPath: 'pedidos/*/pagamentos/*/histpgto',
    domain: 'pagamento',
    nota: 'payment history; not registered here, so it follows its parent `pagamentos`',
  },
  {
    code: 'pi',
    legacyPath: 'pedidos/*/checkin',
    domain: 'pedido',
    nota: 'not registered here; follows its sibling `checkout` and parent `pedidos`',
  },
  {
    code: 'pn',
    legacyPath: 'metodo_pgto/*/token6hmp',
    domain: 'metodoPagamento',
    nota: 'a Mercado Pago token; not registered here, so it follows its parent `metodo_pgto`',
  },
  {
    code: 'pn0',
    legacyPath: 'pedidos/*/nfev4',
    domain: 'nfe',
    registeredPath: 'pedidos/{pedidoId}/nfev4',
  },
  {
    code: 'po',
    legacyPath: 'metodo_pgto/*/tokenDuravelmp',
    domain: 'metodoPagamento',
    nota: 'a Mercado Pago token; not registered here, so it follows its parent `metodo_pgto`',
  },
  { code: 'q1', legacyPath: 'arquivos', domain: 'arquivo', registeredPath: 'arquivos' },
  {
    code: 'u1',
    legacyPath: 'cargo',
    domain: 'configuracoes',
    nota: 'renamed `cargos` here, which the configuracoes domain gates',
  },
  {
    code: 'u2',
    legacyPath: 'user',
    domain: 'configuracoes',
    nota: 'renamed `usuarios` here, which the configuracoes domain gates',
  },
  {
    code: 'w1',
    legacyPath: 'webchat',
    domain: null,
    nota: 'the webchat widget was dropped on 2026-09-07 (#153, #558)',
  },
  {
    code: 'wa2',
    legacyPath: 'integracao/*/pagina',
    domain: 'integracao',
    nota: 'not registered here, so it follows its parent `integracao`',
  },
  {
    code: 'wa4',
    legacyPath: 'publicacao',
    domain: null,
    nota: 'social-media posts; no counterpart here',
  },
  {
    code: 'wa5',
    legacyPath: 'publicacao/*/comentarios',
    domain: null,
    nota: 'social-media post comments; no counterpart here',
  },
];

const POR_CODIGO = new Map(LEGACY_PERM_CODES.map((row) => [row.code, row]));

/** The row for a legacy code, or `undefined` for a code the legacy ruleset never used. */
export function legacyCode(code: string): LegacyPermCode | undefined {
  return POR_CODIGO.get(code);
}
