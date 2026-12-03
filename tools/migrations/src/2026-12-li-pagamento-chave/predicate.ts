import { sha256Hex } from '@delfrance/data/admin';
import {
  ESTADO_PEDIDO,
  INTEGRACAO_TIPO,
  contaIdDoPedidoLi,
  preimagemPagamentoLi,
  preimagemPagamentoSemIdLegadoLi,
  preimagemPedidoLi,
} from '@delfrance/schemas';

/**
 * Pure classification for the #1996 check 3(d) census: which Loja Integrada pedidos hold a
 * pagamento the order importer cannot REACH, so that a re-import would add a second pagamento
 * beside it and the paid sum would be counted twice?
 *
 * No Firestore here — `audit.ts` owns the two walks. Every key is built through the SHARED
 * preimages (`@delfrance/schemas`) and hashed through the shared `sha256Hex`, the importer's own
 * pieces, so this census cannot disagree with `idPedidoLi` / `idPagamentoLi`
 * (`apps/loja-integrada/lib/lojaIntegrada/pedidos/orderIdsLi.ts`) on which document is which.
 *
 * ## Why a document can be unreachable
 *
 * The importer reads exactly one key per platform payment:
 * `pedidos/{p}/pagamentos/{sha256("integracao/<conta>-<id>")}`. It never queries the
 * subcollection, and it never looks at the stored `id` FIELD to find a document. So a document
 * at any other key is invisible to it. Two legacy populations store `id: null`:
 *
 * - the legacy IMPORTER's id-less payment, keyed `sha256("integracao/<conta>-null")` (Dart's
 *   `null.toString()`), at most one per pedido — {@link CLASSE_PAGAMENTO_LI}`.chaveNulaLegada`;
 * - every OPERATOR-added payment (the legacy pedido form saved it with an auto id, 64 hex like a
 *   digest, and no `id` field) — {@link CLASSE_PAGAMENTO_LI}`.semId`.
 *
 * The first is recognised by its key, the only discriminator. The second is not a duplicate by
 * itself: it becomes one only if the platform's own payment is added beside it.
 */

/**
 * The ONLY pedido fields this census reads — the projection `audit.ts` hands to `select(...)` on
 * the pedidos key walk, so a pedido's `itens` / `freteInicial` maps are never transferred.
 *
 * ⚠️ It must list every field {@link identidadePedidoLi} and {@link montarLinhaPedidoLi} read. A
 * field missing here reads `undefined` on the projected snapshot, SILENTLY: a missing `numero`
 * makes no pedido an imported one. `predicate.test.ts` pins the set both ways.
 */
export const CAMPOS_DO_PEDIDO = [
  'integracaoPedidoOuterRef',
  'numero',
  'estado',
  'valorCobrado',
] as const;

/**
 * The ONLY pagamento fields this census reads — the projection of the `pagamentos` group walk.
 * Same rule as {@link CAMPOS_DO_PEDIDO}, pinned against {@link resumirPagamentoLi}.
 */
export const CAMPOS_DO_PAGAMENTO = [
  'id',
  'valor',
  'status_pagamento',
  'forma_de_pagamento',
  'metodoPagamentoOuterRef',
] as const;

/** Is this `integracao` doc a Loja Integrada conta? Exact `tipo`, as stored. */
export function ehContaLi(integracao: Record<string, unknown>): boolean {
  return integracao.tipo === INTEGRACAO_TIPO.lojaIntegrada;
}

/**
 * How a pedido relates to the Loja Integrada importer:
 *
 * - `importado` — its id IS `sha256(preimagemPedidoLi(conta, numero))` under a Loja Integrada
 *   conta: the importer lands on it, so its pagamentos are in scope;
 * - `fora-do-importador` — its ref names a Loja Integrada conta, but its id is not that digest
 *   (a manual pedido, a duplicate, a devolução): the importer never reaches it. Counted only;
 * - `null` — not a Loja Integrada pedido at all.
 */
export type IdentidadePedidoLi =
  | { readonly tipo: 'importado'; readonly contaId: string }
  | { readonly tipo: 'fora-do-importador'; readonly contaId: string }
  | null;

/**
 * The same three checks the paid re-check route runs (`conferenciaPagamento.ts`): the conta from
 * the ref (`contaIdDoPedidoLi`, both stored forms), that conta is a Loja Integrada one, and the
 * pedido id is the digest of the shared preimage.
 */
export function identidadePedidoLi(
  pedidoId: string,
  dados: Record<string, unknown>,
  contasLi: ReadonlySet<string>,
): IdentidadePedidoLi {
  const contaId = contaIdDoPedidoLi(dados.integracaoPedidoOuterRef);
  if (contaId === null || !contasLi.has(contaId)) return null;
  const preimagem = preimagemPedidoLi(contaId, dados.numero);
  if (preimagem === null || sha256Hex(preimagem) !== pedidoId) {
    return { tipo: 'fora-do-importador', contaId };
  }
  return { tipo: 'importado', contaId };
}

/** Where one stored pagamento sits relative to the key the importer reads. */
export const CLASSE_PAGAMENTO_LI = {
  /** At `sha256(preimagemPagamentoLi(conta, id))` of its own stored id: the importer finds it. */
  canonico: 'canonico',
  /** No stored id, at the legacy importer's `…-null` key: an id-less platform payment. */
  chaveNulaLegada: 'chave-nula-legada',
  /** No stored id, at any other key: an operator-added payment. */
  semId: 'sem-id',
  /** A usable stored id, at another key (a Mercado Pago link payment, a hand-made copy). */
  idForaDaChave: 'id-fora-da-chave',
  /** A stored id no imported payment can carry (`'0'`, `'0123'`, a blank or an object). */
  idInvalido: 'id-invalido',
} as const;

export type ClassePagamentoLi = (typeof CLASSE_PAGAMENTO_LI)[keyof typeof CLASSE_PAGAMENTO_LI];

/** The stored `id` the importer would fill: absent, `null` or `''` — its `vazioArmazenadoLi`. */
function idVazio(id: unknown): boolean {
  return id === null || id === undefined || id === '';
}

/**
 * The document id the importer reads for a payment of this stored `id` —
 * `sha256(preimagemPagamentoLi(contaId, id))` — or `null` when the id is empty or no imported
 * payment can carry it (`'0'`, `'0123'`, the string `'null'`).
 */
function chaveDoIdLi(id: unknown, contaId: string): string | null {
  if (idVazio(id)) return null;
  const preimagem = preimagemPagamentoLi(contaId, id);
  return preimagem === null ? null : sha256Hex(preimagem);
}

/**
 * The class of one stored pagamento of an imported pedido of conta `contaId`.
 *
 * Decided by the KEY, as the importer decides: a stored id whose canonical key IS the document
 * id is `canonico` whatever its type (`123` and `'123'` give the same key), while `'0123'` is
 * `id-invalido` even beside the key of `123` — it is never folded into another id.
 */
export function classificarPagamentoLi(
  docId: string,
  dados: Record<string, unknown>,
  contaId: string,
): ClassePagamentoLi {
  const id = dados.id;
  if (idVazio(id)) {
    const legado = preimagemPagamentoSemIdLegadoLi(contaId);
    return legado !== null && sha256Hex(legado) === docId
      ? CLASSE_PAGAMENTO_LI.chaveNulaLegada
      : CLASSE_PAGAMENTO_LI.semId;
  }
  const chave = chaveDoIdLi(id, contaId);
  if (chave === null) return CLASSE_PAGAMENTO_LI.idInvalido;
  return chave === docId ? CLASSE_PAGAMENTO_LI.canonico : CLASSE_PAGAMENTO_LI.idForaDaChave;
}

/** One stored pagamento as the report shows it: ids, amounts and codes only, no personal data. */
export interface ResumoPagamentoLi {
  readonly docId: string;
  readonly classe: ClassePagamentoLi;
  /**
   * The key the importer reads for THIS document's stored id ({@link chaveDoIdLi}), or `null`
   * when the id is empty or unusable. Equal to `docId` exactly for a `canonico` document.
   */
  readonly chaveDoId: string | null;
  /** The stored `id` field, verbatim (`null` when absent). */
  readonly idArmazenado: unknown;
  readonly valor: unknown;
  readonly status_pagamento: unknown;
  readonly forma_de_pagamento: unknown;
  /** Whether a `metodo_pgto` account is named (a Mercado Pago link payment carries one). */
  readonly temMetodoPagamento: boolean;
}

export function resumirPagamentoLi(
  docId: string,
  dados: Record<string, unknown>,
  contaId: string,
): ResumoPagamentoLi {
  return {
    docId,
    classe: classificarPagamentoLi(docId, dados, contaId),
    chaveDoId: chaveDoIdLi(dados.id, contaId),
    idArmazenado: dados.id ?? null,
    valor: dados.valor ?? null,
    status_pagamento: dados.status_pagamento ?? null,
    forma_de_pagamento: dados.forma_de_pagamento ?? null,
    temMetodoPagamento: !idVazio(dados.metodoPagamentoOuterRef),
  };
}

/** What a pedido's pagamentos mean for its first re-import — each verdict names its action. */
export const VEREDITO_PEDIDO_LI = {
  /**
   * The re-import would add a twin: a `chave-nula-legada`; an `id-fora-da-chave` whose OWN id's
   * key holds no document (the importer reads that key for that payment, whatever else the
   * pedido holds); or non-canonical documents with NO canonical one beside them (the platform's
   * payment will be created next to them). This is the count #1996 check 3(d) asks for. Action:
   * the dedupe write is designed and run BEFORE the first re-import (step 6).
   */
  riscoDuplicacao: 'risco-duplicacao',
  /**
   * Side by side in the legacy data, and no twin the census can PROVE the re-import adds: a
   * canonical document beside a `sem-id` or `id-invalido` one (a legacy double, or a genuine
   * extra payment), or an `id-fora-da-chave` whose own id's key is already taken. Action: a
   * reviewed list for the operator.
   *
   * ⚠️ Not "safe": an order whose platform payments outnumber its canonical documents, with an
   * operator's `sem-id` document standing for the missing one, also lands here — only Loja
   * Integrada knows how many payments the order has. That is why this list is reviewed, and why
   * `audit.ts` never reports "no write needed" while it is non-empty.
   */
  jaCoexistem: 'ja-coexistem',
  ok: 'ok',
} as const;

export type VereditoPedidoLi = (typeof VEREDITO_PEDIDO_LI)[keyof typeof VEREDITO_PEDIDO_LI];

/** The verdict of one imported pedido from the classes of its stored pagamentos. */
export function avaliarPedidoLi(pagamentos: readonly ResumoPagamentoLi[]): VereditoPedidoLi {
  const temCanonico = pagamentos.some((p) => p.classe === CLASSE_PAGAMENTO_LI.canonico);
  const naoCanonicos = pagamentos.filter((p) => p.classe !== CLASSE_PAGAMENTO_LI.canonico);
  if (pagamentos.some((p) => p.classe === CLASSE_PAGAMENTO_LI.chaveNulaLegada)) {
    return VEREDITO_PEDIDO_LI.riscoDuplicacao;
  }
  // A usable id at the wrong key: the importer reads THAT id's own key (`decidirPagamentosLi`,
  // one read per mapped payment), so only a document already sitting at that exact key covers
  // it — never a canonical document of ANOTHER id.
  const chavesOcupadas = new Set(pagamentos.map((p) => p.docId));
  if (
    pagamentos.some(
      (p) =>
        p.classe === CLASSE_PAGAMENTO_LI.idForaDaChave &&
        (p.chaveDoId === null || !chavesOcupadas.has(p.chaveDoId)),
    )
  ) {
    return VEREDITO_PEDIDO_LI.riscoDuplicacao;
  }
  if (naoCanonicos.length > 0 && !temCanonico) return VEREDITO_PEDIDO_LI.riscoDuplicacao;
  // No separate "two documents share a stored id" check: two CANONICAL documents cannot (the id
  // IS their key), and any other sharing involves a non-canonical one, decided above or here.
  if (naoCanonicos.length > 0) return VEREDITO_PEDIDO_LI.jaCoexistem;
  return VEREDITO_PEDIDO_LI.ok;
}

/** A finished pedido (3(e)'s split): a twin there matters less than on an open one. */
export function pedidoEncerrado(estado: unknown): boolean {
  return estado === ESTADO_PEDIDO.finalizado || estado === ESTADO_PEDIDO.cancelado;
}

/** One report line: the pedido, its verdict and every stored pagamento with its class. */
export interface LinhaPedidoLi {
  readonly pedidoPath: string;
  readonly contaId: string;
  readonly numero: unknown;
  readonly estado: unknown;
  readonly encerrado: boolean;
  readonly valorCobrado: unknown;
  readonly veredito: VereditoPedidoLi;
  readonly pagamentos: readonly ResumoPagamentoLi[];
}

export function montarLinhaPedidoLi(
  pedidoPath: string,
  contaId: string,
  dados: Record<string, unknown>,
  pagamentos: readonly ResumoPagamentoLi[],
): LinhaPedidoLi {
  return {
    pedidoPath,
    contaId,
    numero: dados.numero ?? null,
    estado: dados.estado ?? null,
    encerrado: pedidoEncerrado(dados.estado),
    valorCobrado: dados.valorCobrado ?? null,
    veredito: avaliarPedidoLi(pagamentos),
    pagamentos,
  };
}

/**
 * The pedido id of a `pagamentos` collection-group document, or `null` when it does not sit at
 * a ROOT `pedidos/{id}/pagamentos/{pagId}` path (4 segments). The group reaches every
 * `pagamentos` collection in the database, so the scope is re-imposed here. Document ids never
 * contain `/`, so splitting on it is exact.
 */
export function pedidoDoPagamentoLi(path: string): string | null {
  const seg = path.split('/');
  if (seg.length !== 4 || seg[0] !== 'pedidos' || seg[2] !== 'pagamentos') return null;
  return seg[1]!;
}
