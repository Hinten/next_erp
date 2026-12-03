import { modalidadeFreteSchema, type ModalidadeFrete } from '@delfrance/schemas';

/**
 * Pure half of the #1165 audit: how many stored `FreteDoPedido` blocks have no
 * usable `modalidade`, and in which of two DIFFERENTLY-shaped ways.
 *
 * No Firestore here — `audit.ts` owns the walks and hands this module one block
 * at a time. The decision lives here so the part that can be wrong is the part
 * vitest reaches (`tools/migrations/README.md`, contract point 5).
 *
 * ## Why the count exists
 *
 * PR #1164 flipped `freteDoPedidoSchema.modalidade`'s default from `'0'` (CIF —
 * the one modalidade that charges freight INTO the NF-e) to `'1'` (FOB). A
 * `.default()` fires on `undefined` ONLY, so the stored corpus splits in two:
 *
 * | stored `modalidade`              | `freteDoPedidoSchema.safeParse` | bucket |
 * | -------------------------------- | ------------------------------- | ------ |
 * | key absent                       | ✅ reads `'1'` (since #1164)     | 1 — `modalidade-ausente` |
 * | `null`, `''`, `0`, any non-enum  | ❌ the WHOLE block fails         | 2 — `modalidade-invalida` |
 * | `'0'`…`'4'`, `'9'`               | ✅ the stored value              | valid |
 *
 * Bucket 2 is the dangerous one: on a pedido, `bundle.ts:parseFreteFromPedido`
 * treats a failed parse as "no frete at all", so the NF-e loses the whole
 * `<transp>` block (transportadora, veículo, volumes, `codRastreio`) and falls
 * back to `modFrete='9'`, with nothing but a `console.warn`. A JSON `null`
 * belongs THERE, not in bucket 1 — the trap the issue's first SQL fell into.
 *
 * Expected result: ZERO in both buckets (the Dart field is non-nullable and
 * `_modalidadeFreteToJson` never returns null), so a non-zero count is itself
 * the finding.
 *
 * ## One source of truth for "valid"
 *
 * Validity is `modalidadeFreteSchema.safeParse` — the enum the generator's parse
 * applies — never a copied literal list, so this audit cannot drift from the
 * reader it is predicting. `predicate.test.ts` pins the buckets against
 * `freteDoPedidoSchema` itself.
 */

/** Where a `FreteDoPedido` block is embedded in the corpus — the three uses #1165 names. */
export type FonteDoBloco = 'freteInicial' | 'freteNoMomentoDoCheckout' | 'resolucao.frete';

export interface DescricaoDaFonte {
  readonly fonte: FonteDoBloco;
  /** The collection id walked (a root collection for `pedidos`, a group otherwise). */
  readonly colecao: 'pedidos' | 'checkout' | 'incidentes';
  /** The doc path shape, for the printout. */
  readonly caminho: string;
  /** Whether this block feeds the NF-e generator (`parseFreteFromPedido`). */
  readonly alimentaNota: boolean;
}

/**
 * The three embedded uses, in the order the audit walks them.
 *
 * ⚠️ #1165 named two of these wrongly, and the schemas are the authority:
 *  - the checkout subcollection is `checkout`, SINGULAR
 *    (`checkoutFretePedidoMeta.collectionPath`, legacy `PEDIDO_CHECKOUT_COLLECTION`)
 *    — a walk of `checkouts` reads nothing and reports a clean zero;
 *  - the incidente block is `resolucao.frete` (`resolucaoSchema.frete`), NOT a
 *    top-level `frete` — a test of `incidente.frete` would also report zero.
 */
export const FONTES: readonly DescricaoDaFonte[] = [
  {
    fonte: 'freteInicial',
    colecao: 'pedidos',
    caminho: 'pedidos/{id}.freteInicial',
    alimentaNota: true,
  },
  {
    fonte: 'freteNoMomentoDoCheckout',
    colecao: 'checkout',
    caminho: 'pedidos/{id}/checkout/{id}.freteNoMomentoDoCheckout',
    alimentaNota: false,
  },
  {
    fonte: 'resolucao.frete',
    colecao: 'incidentes',
    caminho: 'pedidos/{id}/incidentes/{id}.resolucao.frete',
    alimentaNota: false,
  },
];

export type ClasseDoBloco =
  /** `null` or absent — no freight block here; nothing to read. */
  | 'sem-bloco'
  /** Present but not a map (a string, a number, an array): the parse fails, the block reads as absent. */
  | 'bloco-nao-mapa'
  /** Bucket 1: a map with NO `modalidade` key — reads `'1'` (FOB) since #1164. */
  | 'modalidade-ausente'
  /** Bucket 2: the key is there but holds no valid enum STRING — the whole block fails to parse. */
  | 'modalidade-invalida'
  | 'modalidade-valida';

/** The JS type of a stored value, with `null`, arrays and an absent key told apart. */
export type TipoDoValor =
  | 'ausente'
  | 'null'
  | 'string'
  | 'number'
  | 'boolean'
  | 'array'
  | 'object'
  | 'outro';

export interface Classificacao {
  readonly classe: ClasseDoBloco;
  /** Set only for `modalidade-valida`. */
  readonly modalidade: ModalidadeFrete | null;
}

function ehMapa(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

export function tipoDoValor(valor: unknown, presente: boolean): TipoDoValor {
  if (!presente) return 'ausente';
  if (valor === null) return 'null';
  if (Array.isArray(valor)) return 'array';
  if (typeof valor === 'string') return 'string';
  if (typeof valor === 'number') return 'number';
  if (typeof valor === 'boolean') return 'boolean';
  if (typeof valor === 'object') return 'object';
  return 'outro';
}

/**
 * The block embedded at `fonte` in one document's data — `undefined` when the
 * document holds none. Only `resolucao.frete` is nested: a `resolucao` that is
 * not a map holds no block.
 */
export function extrairBloco(fonte: FonteDoBloco, dados: Record<string, unknown>): unknown {
  if (fonte !== 'resolucao.frete') return dados[fonte];
  const resolucao = dados.resolucao;
  return ehMapa(resolucao) ? resolucao.frete : undefined;
}

/**
 * Which bucket one stored block falls in.
 *
 * ⚠️ "Absent" is `Object.hasOwn`, never `=== undefined` and never `in`: the
 * Admin SDK never yields `undefined` for a stored field, and a `null` that a
 * `== null` test would fold into "absent" is exactly the bucket-2 value #1165
 * warns must NOT land in bucket 1.
 */
export function classificarBloco(bloco: unknown): Classificacao {
  if (bloco === null || bloco === undefined) return { classe: 'sem-bloco', modalidade: null };
  if (!ehMapa(bloco)) return { classe: 'bloco-nao-mapa', modalidade: null };
  if (!Object.hasOwn(bloco, 'modalidade')) {
    return { classe: 'modalidade-ausente', modalidade: null };
  }
  const lida = modalidadeFreteSchema.safeParse(bloco.modalidade);
  return lida.success
    ? { classe: 'modalidade-valida', modalidade: lida.data }
    : { classe: 'modalidade-invalida', modalidade: null };
}

/**
 * The `pedidos/{id}` a block's document belongs to, or `null` when the path is
 * not one of the shapes this audit walks — a same-named collection group under
 * another parent is somebody else's data, and is skipped rather than counted.
 */
export function pedidoIdDoCaminho(
  colecao: DescricaoDaFonte['colecao'],
  caminho: string,
): string | null {
  const partes = caminho.split('/');
  if (partes[0] !== 'pedidos' || !partes[1]) return null;
  if (colecao === 'pedidos') return partes.length === 2 ? partes[1] : null;
  return partes.length === 4 && partes[2] === colecao && partes[3] ? partes[1] : null;
}

/**
 * The transport sub-blocks that hold a value — for a bucket-2 pedido, what its
 * NF-e silently drops (`<transporta>`, `<veicTransp>`, `<reboque>`, `<vol>`).
 * The human deciding a bucket-2 row per document needs this to weigh it.
 */
const CAMPOS_DE_TRANSPORTE = ['transportadora', 'veiculo', 'reboques', 'volumes', 'codRastreio'];

export function transporteNoBloco(bloco: unknown): string[] {
  if (!ehMapa(bloco)) return [];
  return CAMPOS_DE_TRANSPORTE.filter((campo) => {
    const valor = bloco[campo];
    if (valor === null || valor === undefined || valor === '') return false;
    return !(Array.isArray(valor) && valor.length === 0);
  });
}

/** The stored value, JSON-safe: primitives as-is, anything else `null` (`tipo` says what it was). */
function valorPrimitivo(valor: unknown): string | number | boolean | null {
  return typeof valor === 'string' || typeof valor === 'number' || typeof valor === 'boolean'
    ? valor
    : null;
}

/** One JSONL row — written only for a block in a finding class. */
export interface LinhaDoAchado {
  readonly fonte: FonteDoBloco;
  readonly classe: Exclude<ClasseDoBloco, 'sem-bloco' | 'modalidade-valida'>;
  readonly pedidoId: string;
  /** The stored `modalidade`, when it is a primitive; `null` otherwise (read `tipoDoValor`). */
  readonly valorArmazenado: string | number | boolean | null;
  /** Tells an absent key from a stored `null` — the whole difference between the two buckets. */
  readonly tipoDoValor: TipoDoValor;
  /** The freight `estado`, raw. */
  readonly estado: unknown;
  /** See {@link transporteNoBloco}. */
  readonly transporteNoBloco: string[];
}

export function montarLinhaDoAchado(
  fonte: FonteDoBloco,
  classe: LinhaDoAchado['classe'],
  pedidoId: string,
  bloco: unknown,
): LinhaDoAchado {
  const mapa = ehMapa(bloco) ? bloco : null;
  const presente = mapa !== null && Object.hasOwn(mapa, 'modalidade');
  const valor = mapa?.modalidade;
  return {
    fonte,
    classe,
    pedidoId,
    valorArmazenado: presente ? valorPrimitivo(valor) : null,
    tipoDoValor: mapa === null ? tipoDoValor(bloco, true) : tipoDoValor(valor, presente),
    estado: mapa?.estado ?? null,
    transporteNoBloco: transporteNoBloco(bloco),
  };
}

/** The per-source totals the run prints. */
export interface ResumoDaFonte {
  /** Documents the walk read in this source's collection, every shape included. */
  docs: number;
  /** Documents skipped because the path is not `pedidos/…` (a same-named group elsewhere). */
  foraDoEscopo: number;
  semBloco: number;
  blocoNaoMapa: number;
  modalidadeAusente: number;
  modalidadeInvalida: number;
  /** Valid blocks by value — `'0'` is a real, honoured CIF and is shown, not flagged. */
  porModalidade: Partial<Record<ModalidadeFrete, number>>;
}

export function novoResumo(): ResumoDaFonte {
  return {
    docs: 0,
    foraDoEscopo: 0,
    semBloco: 0,
    blocoNaoMapa: 0,
    modalidadeAusente: 0,
    modalidadeInvalida: 0,
    porModalidade: {},
  };
}

/** Folds one classified block into the totals. Mutates `resumo`; the caller owns it. */
export function acumular(resumo: ResumoDaFonte, c: Classificacao): void {
  switch (c.classe) {
    case 'sem-bloco':
      resumo.semBloco += 1;
      return;
    case 'bloco-nao-mapa':
      resumo.blocoNaoMapa += 1;
      return;
    case 'modalidade-ausente':
      resumo.modalidadeAusente += 1;
      return;
    case 'modalidade-invalida':
      resumo.modalidadeInvalida += 1;
      return;
    case 'modalidade-valida':
      if (c.modalidade !== null) {
        resumo.porModalidade[c.modalidade] = (resumo.porModalidade[c.modalidade] ?? 0) + 1;
      }
      return;
  }
}

/** Blocks present (a map or not) — the denominator the issue's `N / total` reads against. */
export function blocosPresentes(r: ResumoDaFonte): number {
  const validos = Object.values(r.porModalidade).reduce((a, b) => a + (b ?? 0), 0);
  return r.blocoNaoMapa + r.modalidadeAusente + r.modalidadeInvalida + validos;
}
