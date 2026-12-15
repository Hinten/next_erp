/**
 * The repair of the Shopee pedidos the importer DOUBLED before `linhasLegadas.ts`
 * existed — the pure half of `scripts/reparar-linhas-legadas.ts`.
 *
 * ## What happened
 *
 * A pre-cutover (Flutter-era) Shopee pedido stores its lines with
 * `ensureUniqueId: null` and `mktplaceId = order_item_id`. The importer's merge
 * recognised lines by `ensureUniqueId` alone, so the first post-cutover delivery
 * APPENDED a COPY of every line — same `ordem`, this channel's
 * `ensureUniqueId`/`mktplaceId`. From then on the copy matched by id and the
 * pedido stayed at exactly twice its lines.
 *
 * ⚠️ And `onPedidoEstoqueSync` (#795, `detectarCrescimentoLegado`) read that
 * growth on a legacy-marker pedido as a pack merge: it reconstructed
 * `estoqueAplicado` and deducted the copied units a SECOND time. Production logs
 * of 2026-12-13→15 show a reconstruction on every doubled pedido checked.
 *
 * ## What the repair does, and why that is enough for the stock
 *
 * Per pair it keeps the LEGACY line where it is — its `produtoUid`, `custo`,
 * `imposto`, `timestamp` and its MONEY — gives it the copy's identity and the
 * copy's non-money Shopee fields ({@link CAMPOS_ITEM_SEM_DINHEIRO}: quantity,
 * name, SKU), and REMOVES the copy. That is the state `linhasLegadas.ts`
 * produces on a pedido that was never doubled, from a delivery whose money it
 * does not trust.
 *
 * ⚠️ Never the copy's `precoDeVenda` / `descontoUnitario`: if the delivery that
 * appended it could not read the escrow (`dinheiroProvisorio`), its money is
 * the detail's, not net of the vouchers, and the stored line carries no marker
 * saying so. The legacy money stays until the importer's next delivery WITH the
 * escrow re-takes it, recognising the line by the id it now carries.
 *
 * It writes no stock. The stock sync owns that, and converges by itself:
 * - a pedido WITH the reconstructed `estoqueAplicado` now diffs fewer units than
 *   applied, so `planSincronizacaoEstoque` RETURNS the extra (`devolucao`);
 * - a pedido still marker-only (the copy resolved to no produto, so nothing was
 *   reconstructed) reads the removal as a REDUCTION, which the legacy path skips
 *   — correct, because nothing extra was deducted.
 *
 * ## What counts as a pair, and where it STOPS
 *
 * The COPY is proved, not guessed: `ensureUniqueId ===
 * makeItemEnsureUniqueId(order_sn, mktplaceId, ordem)` holds only for a line
 * this channel's importer wrote at that `ordem`. The LEGACY line is an id-less
 * line at the same `ordem` whose `mktplaceId` is set (the Flutter importer
 * always stored `order_item_id`; `apps/web` stores none). A pair also needs
 * equal `quantidade`.
 *
 * Refused, and reported instead (the near-misses the tests pin): two copies or
 * two legacy candidates at one `ordem` (`ambiguo`); a quantity disagreement
 * (`quantidade-divergente`); only id-less lines with no `mktplaceId` beside a
 * copy, which may be an operator's line (`revisar`); a pedido a human has
 * touched (`interacao-humana`). None of those is written: a refused pedido is a
 * question for a person, never a guess.
 *
 * ## The incidentes the bug raised
 *
 * When a copy resolved to NO produto, the importer also raised a "produto não
 * vinculado" incidente for it: its suppression check reads a line as bound by
 * `ensureUniqueId`, and the bound legacy twin had none. After the repair that
 * line carries the legacy produto, so the plan lists the incidente of every
 * pair whose line is bound by the importer's OWN rule (`idsDeLinhasVinculadas`)
 * and the run closes it, in the same atomic write as the pedido. A pair whose
 * legacy line is unbound too keeps its incidente: that one is true.
 */
import { parseIsoToMillis } from '@delfrance/core/datetime';

import type { Pedido } from '@delfrance/schemas';

import { idIncidenteLinhaSemProduto, idsDeLinhasVinculadas } from './incidentesProduto';
import { makeItemEnsureUniqueId } from './orderIds';
import { CAMPOS_ITEM_SEM_DINHEIRO } from './orderPedidoTx';

type LinhaBruta = Record<string, unknown>;

interface Posicao {
  readonly grupo: string;
  readonly indice: number;
  readonly linha: LinhaBruta;
}

/** One repaired pair: the legacy line kept, the copy removed. */
export interface ParReparado {
  readonly ordem: number;
  /** The group (`produtoUid` or `NONE`) the REMOVED copy sat in. */
  readonly grupoDaCopia: string;
  /** The copy's quantity — the units the stock sync gives back when it had deducted them. */
  readonly quantidade: number;
}

export const MOTIVOS_SEM_REPARO = [
  'sem-duplicata',
  'interacao-humana',
  'ambiguo',
  'quantidade-divergente',
  'revisar',
] as const;
export type MotivoSemReparo = (typeof MOTIVOS_SEM_REPARO)[number];

export type PlanoReparo =
  | {
      readonly acao: 'reparar';
      readonly pares: readonly ParReparado[];
      /** `ordem`s with a copy beside an id-less line WITHOUT `mktplaceId` — left as they are. */
      readonly ordensARevisar: readonly number[];
      readonly itens: Record<string, unknown>;
      readonly itensIds: string[];
      /**
       * Ids of the produto-less incidentes to close, by pair `ordem`: one per
       * pair whose line carries a produto after the repair (see the header). The
       * run closes each only if it is still an open one of ours.
       */
      readonly incidentes: readonly string[];
    }
  | {
      readonly acao: 'nada';
      readonly motivo: MotivoSemReparo;
      /** The `ordem`s the motivo is about (empty for `sem-duplicata`). */
      readonly ordens: readonly number[];
    };

function ehRegistro(valor: unknown): valor is LinhaBruta {
  return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
}

function textoPreenchido(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.length > 0;
}

/** A line this channel's importer wrote, at its own `ordem` — proved by recomputing its id. */
function ehCopiaDoImportador(orderSn: string, linha: LinhaBruta): boolean {
  const { ensureUniqueId, mktplaceId, ordem } = linha;
  return (
    textoPreenchido(ensureUniqueId) &&
    textoPreenchido(mktplaceId) &&
    typeof ordem === 'number' &&
    Number.isInteger(ordem) &&
    ensureUniqueId === makeItemEnsureUniqueId(orderSn, mktplaceId, ordem)
  );
}

function semId(linha: LinhaBruta): boolean {
  return linha.ensureUniqueId === null || linha.ensureUniqueId === undefined;
}

/** The legacy line with the copy's identity and non-money Shopee fields; its money stays. */
function adotar(legada: LinhaBruta, copia: LinhaBruta): LinhaBruta {
  const adotada: LinhaBruta = {
    ...legada,
    ensureUniqueId: copia.ensureUniqueId,
    mktplaceId: copia.mktplaceId,
  };
  for (const campo of CAMPOS_ITEM_SEM_DINHEIRO) {
    if (campo in copia) adotada[campo] = copia[campo];
  }
  return adotada;
}

const chaveDaPosicao = (p: Pick<Posicao, 'grupo' | 'indice'>): string => `${p.grupo}#${p.indice}`;

/** Only the array groups and record lines: the shape `flattenPedidoItens` reads. */
function soLinhas(itens: Record<string, unknown>): Pedido['itens'] {
  const out: Record<string, LinhaBruta[]> = {};
  for (const [grupo, lista] of Object.entries(itens)) {
    if (Array.isArray(lista)) out[grupo] = lista.filter(ehRegistro);
  }
  return out as unknown as Pedido['itens'];
}

/**
 * The repair plan for ONE stored pedido, from its raw document alone.
 *
 * `orderSn` must come from the ownership proof (`provaDeIdentidadeShopee`), so
 * a pedido that is not this channel's never reaches here.
 */
export function planejarReparoLinhasLegadas(
  orderSn: string,
  raw: Record<string, unknown>,
): PlanoReparo {
  const itens = raw.itens;
  if (!ehRegistro(itens)) return { acao: 'nada', motivo: 'sem-duplicata', ordens: [] };

  const posicoes: Posicao[] = [];
  for (const [grupo, lista] of Object.entries(itens)) {
    if (!Array.isArray(lista)) continue;
    lista.forEach((linha: unknown, indice) => {
      if (ehRegistro(linha)) posicoes.push({ grupo, indice, linha });
    });
  }

  const copiasPorOrdem = new Map<number, Posicao[]>();
  for (const p of posicoes) {
    if (!ehCopiaDoImportador(orderSn, p.linha)) continue;
    const ordem = p.linha.ordem as number;
    copiasPorOrdem.set(ordem, [...(copiasPorOrdem.get(ordem) ?? []), p]);
  }

  const pares: { ordem: number; legada: Posicao; copia: Posicao }[] = [];
  const ambiguos: number[] = [];
  const divergentes: number[] = [];
  const aRevisar: number[] = [];
  for (const [ordem, copias] of copiasPorOrdem) {
    const semIdNaOrdem = posicoes.filter((p) => semId(p.linha) && p.linha.ordem === ordem);
    const legadas = semIdNaOrdem.filter((p) => textoPreenchido(p.linha.mktplaceId));
    if (copias.length > 1 || legadas.length > 1) {
      ambiguos.push(ordem);
      continue;
    }
    const [copia] = copias;
    const [legada] = legadas;
    if (legada === undefined || copia === undefined) {
      if (semIdNaOrdem.length > 0) aRevisar.push(ordem);
      continue;
    }
    const q = legada.linha.quantidade;
    if (typeof q !== 'number' || q !== copia.linha.quantidade) {
      divergentes.push(ordem);
      continue;
    }
    pares.push({ ordem, legada, copia });
  }

  const ordenar = (ordens: number[]): number[] => [...ordens].sort((a, b) => a - b);
  if (ambiguos.length > 0) return { acao: 'nada', motivo: 'ambiguo', ordens: ordenar(ambiguos) };
  if (divergentes.length > 0) {
    return { acao: 'nada', motivo: 'quantidade-divergente', ordens: ordenar(divergentes) };
  }
  if (pares.length === 0) {
    return aRevisar.length > 0
      ? { acao: 'nada', motivo: 'revisar', ordens: ordenar(aRevisar) }
      : { acao: 'nada', motivo: 'sem-duplicata', ordens: [] };
  }
  if (raw.hasUserInteraction === true) {
    return { acao: 'nada', motivo: 'interacao-humana', ordens: ordenar(pares.map((p) => p.ordem)) };
  }

  const substituir = new Map<string, LinhaBruta>();
  const remover = new Set<string>();
  for (const { legada, copia } of pares) {
    substituir.set(chaveDaPosicao(legada), adotar(legada.linha, copia.linha));
    remover.add(chaveDaPosicao(copia));
  }

  const novos: Record<string, unknown> = {};
  for (const [grupo, lista] of Object.entries(itens)) {
    if (!Array.isArray(lista)) {
      novos[grupo] = lista;
      continue;
    }
    const restantes: unknown[] = [];
    lista.forEach((linha: unknown, indice) => {
      const chave = chaveDaPosicao({ grupo, indice });
      if (remover.has(chave)) return;
      restantes.push(substituir.get(chave) ?? linha);
    });
    // A group the repair EMPTIED goes; a group that was already empty stays.
    if (restantes.length > 0 || lista.length === 0) novos[grupo] = restantes;
  }

  const gruposNovos = Object.keys(novos);
  const idsArmazenados = Array.isArray(raw.itensIds)
    ? raw.itensIds.filter((id): id is string => typeof id === 'string' && id in novos)
    : [];
  const itensIds = [...idsArmazenados, ...gruposNovos.filter((g) => !idsArmazenados.includes(g))];

  // Bound AFTER the repair, by the importer's own rule (the header says why).
  const vinculadas = idsDeLinhasVinculadas(soLinhas(novos));
  const incidentes = [...pares]
    .sort((a, b) => a.ordem - b.ordem)
    .map(({ copia }) => copia.linha.ensureUniqueId as string)
    .filter((id) => vinculadas.has(id))
    .map(idIncidenteLinhaSemProduto);

  return {
    acao: 'reparar',
    pares: pares
      .map(({ ordem, copia }) => ({
        ordem,
        grupoDaCopia: copia.grupo,
        quantidade: copia.linha.quantidade as number,
      }))
      .sort((a, b) => a.ordem - b.ordem),
    ordensARevisar: ordenar(aRevisar),
    itens: novos,
    itensIds,
    incidentes,
  };
}

/* -------------------------------------------------------------------------- */
/*  The CLI's arguments — pure, so they are tested here (`scripts/` is outside  */
/*  this app's vitest `include`).                                              */
/* -------------------------------------------------------------------------- */

/** The first day a post-cutover import could have doubled a pedido (BRT). */
export const DESDE_PADRAO_REPARO = '2026-12-12';
export const MAX_PEDIDOS_REPARO = 50;

export class ArgumentoReparoInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoReparoInvalidoError';
  }
}

export type ArgumentosReparo =
  | { readonly ajuda: true }
  | {
      readonly ajuda: false;
      readonly projeto: string;
      readonly apply: boolean;
      /** `YYYY-MM-DD`, read as 00:00 in São Paulo (UTC−3, no DST since 2019). */
      readonly desde: string;
      /** Epoch MILLISECONDS of {@link desde}; the script converts it. */
      readonly desdeMs: number;
      /** `null` scans every pedido modified since {@link desde}. */
      readonly pedidos: readonly string[] | null;
    };

export const USO_REPARAR_LINHAS_LEGADAS = [
  'Uso: pnpm --filter @delfrance/shopee-app reparar:linhas-legadas --project <projeto> [opções]',
  '',
  '  --project <id>     OBRIGATÓRIO; precisa ser o projeto da service account.',
  '  --apply            grava. Sem ele é DRY-RUN: lê, planeja e não grava nada.',
  `  --desde AAAA-MM-DD varre os pedidos modificados desde esse dia (padrão ${DESDE_PADRAO_REPARO}).`,
  `  --pedido <id>      só esse pedido (repetível, até ${String(MAX_PEDIDOS_REPARO)}); não varre.`,
  '  --help             esta ajuda.',
].join('\n');

function valorDe(argv: readonly string[], i: number, flag: string): string {
  const valor = argv[i + 1];
  if (valor === undefined || valor.startsWith('--')) {
    throw new ArgumentoReparoInvalidoError(`${flag} precisa de um valor.`);
  }
  return valor;
}

/** `YYYY-MM-DD` at 00:00 in São Paulo, as epoch ms; `null` when not a real date. */
function inicioDoDiaEmSaoPaulo(data: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
  const ms = parseIsoToMillis(`${data}T00:00:00-03:00`);
  if (ms === null) return null;
  // Rejects 2026-02-30 even if a parser rolls it into March.
  return new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10) === data ? ms : null;
}

export function lerArgumentosReparo(argv: readonly string[]): ArgumentosReparo {
  let projeto: string | null = null;
  let apply = false;
  let desde = DESDE_PADRAO_REPARO;
  const pedidos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    switch (arg) {
      case '--help':
      case '-h':
        return { ajuda: true };
      case '--apply':
        apply = true;
        break;
      case '--project':
        projeto = valorDe(argv, i, arg);
        i++;
        break;
      case '--desde':
        desde = valorDe(argv, i, arg);
        i++;
        break;
      case '--pedido':
        pedidos.push(valorDe(argv, i, arg));
        i++;
        break;
      default:
        throw new ArgumentoReparoInvalidoError(`Argumento desconhecido: ${arg}`);
    }
  }
  if (projeto === null) throw new ArgumentoReparoInvalidoError('--project é obrigatório.');
  const desdeMs = inicioDoDiaEmSaoPaulo(desde);
  if (desdeMs === null) {
    throw new ArgumentoReparoInvalidoError(`--desde precisa ser uma data AAAA-MM-DD: ${desde}`);
  }
  const unicos = [...new Set(pedidos)];
  if (unicos.some((id) => id.includes('/'))) {
    throw new ArgumentoReparoInvalidoError('--pedido é o id do documento, sem "/".');
  }
  if (unicos.length > MAX_PEDIDOS_REPARO) {
    throw new ArgumentoReparoInvalidoError(
      `--pedido aceita até ${String(MAX_PEDIDOS_REPARO)} ids; recebeu ${String(unicos.length)}.`,
    );
  }
  return {
    ajuda: false,
    projeto,
    apply,
    desde,
    desdeMs,
    pedidos: unicos.length > 0 ? unicos : null,
  };
}
