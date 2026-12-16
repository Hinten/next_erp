import { contaDoLinkLi } from '@delfrance/schemas';

/**
 * The decisions of the Loja Integrada orphan-link cleanup (`migrate.ts`), pure and total: no
 * clock, no network, no Firestore. Runbook: `tools/migrations/li-vinculos-orfaos.README.md`.
 *
 * An ORPHAN is a `produtos/{produtoId}/produtolojaintegrada/{linkId}` document whose parent
 * `produtos/{produtoId}` does not exist. The legacy app deleted produtos without deleting their
 * link subcollection, and the cutover import copied those subcollections as they were. This app's
 * own produto delete cascades (`onProdutoDeleted`), so it does not make new ones.
 */

/** The runner's log name: the JSONL lands at `out/<stamp>-li-vinculos-orfaos[-dryrun].jsonl`. */
export const NOME_DA_PASSAGEM = 'li-vinculos-orfaos';

/** The link subcollection, the only collection this pass reads as a group or deletes from. */
export const COLECAO_DOS_VINCULOS = 'produtolojaintegrada';

/** The fields the key walk projects. The readers below read nothing else. */
export const CAMPOS_DO_VINCULO = ['contaLojaIntegrada', 'id', 'removido'] as const;

/**
 * `--apply` refuses to delete more than this many documents in one run. The production census
 * (2026-12-16) found 75; a run that sees far more has misread something (a wrong project, a mask
 * that hides the parents), and a deleted link is not recoverable from this side.
 */
export const TETO_DE_ORFAOS = 200;

/** This pass's own flag: delete only orphans another live link still covers (see {@link Orfao}). */
export const FLAG_SOMENTE_COBERTOS = '--somente-cobertos';

/** The conta label of a link whose `contaLojaIntegrada` does not read as a conta. */
export const SEM_CONTA = '(sem conta)';

/** What the in-transaction re-read decides for one candidate. */
export const VEREDICTO = {
  /** The produto is still missing and the link still exists: delete it. */
  apagar: 'apagar',
  /** The produto exists now (re-created after the walk): the link is valid again, keep it. */
  produtoExiste: 'produto-existe',
  /** The link is already gone (another run, or the cascade of a produto delete). */
  vinculoJaApagado: 'vinculo-ja-apagado',
} as const;
export type Veredicto = (typeof VEREDICTO)[keyof typeof VEREDICTO];

/** One `produtolojaintegrada` document as the key walk read it. */
export interface VinculoLido {
  readonly caminho: string;
  readonly dados: Readonly<Record<string, unknown>>;
}

/** Where a link document sits. */
export interface LocalDoVinculo {
  readonly produtoId: string;
  readonly linkId: string;
}

/**
 * `produtos/{produtoId}/produtolojaintegrada/{linkId}` → its two ids; `null` for any other path.
 * A link the group returns from anywhere else is never a candidate: its parent is not a produto.
 */
export function localDoVinculo(caminho: string): LocalDoVinculo | null {
  const partes = caminho.split('/');
  if (partes.length !== 4) return null;
  const [raiz, produtoId, colecao, linkId] = partes;
  if (raiz !== 'produtos' || colecao !== COLECAO_DOS_VINCULOS) return null;
  if (!produtoId || !linkId) return null;
  return { produtoId, linkId };
}

/** The distinct produto ids the well-formed links name, sorted: the parents to read. */
export function produtosDosVinculos(vinculos: readonly VinculoLido[]): string[] {
  const ids = new Set<string>();
  for (const v of vinculos) {
    const local = localDoVinculo(v.caminho);
    if (local) ids.add(local.produtoId);
  }
  return [...ids].sort();
}

/**
 * The store product a link names: a positive safe integer stored as a NUMBER, and nothing else.
 * Type-strict on purpose, as every field query that finds a link is: a text id is invisible to
 * them, so it can neither cover an orphan nor be covered.
 */
function idNaLoja(dados: Readonly<Record<string, unknown>>): number | null {
  const id = dados.id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function chaveNaLoja(contaId: string | null, idLi: number | null): string | null {
  return contaId === null || idLi === null ? null : `${contaId}|${idLi}`;
}

/** A link whose produto is missing. */
export interface Orfao {
  readonly caminho: string;
  readonly produtoId: string;
  readonly linkId: string;
  readonly contaId: string | null;
  readonly idLi: number | null;
  /**
   * Another link of the same conta and store product sits under a produto that EXISTS and is not
   * in the trash (`removido !== true`): that live link already carries the store product, and the
   * orphan is the only problem. `false` means no live ERP produto names that store product, so
   * once the orphan goes, nothing does: the store product is unmanaged (an operator decision).
   */
  readonly coberto: boolean;
}

/** One conta's counts. */
export interface ContagemDaConta {
  readonly conta: string;
  readonly vinculos: number;
  readonly orfaos: number;
  readonly cobertos: number;
  readonly descobertos: number;
}

export interface Plano {
  /** Every link document the walk read. */
  readonly lidos: number;
  /** Paths outside `produtos/{id}/produtolojaintegrada/{doc}`: reported, never deleted. */
  readonly foraDoFormato: readonly string[];
  /** Every link whose produto is missing, in the walk's (key) order. */
  readonly orfaos: readonly Orfao[];
  /** Counts per conta, sorted by conta. */
  readonly porConta: readonly ContagemDaConta[];
}

/**
 * Classify every link: well-formed or not, orphan or not, and for an orphan whether a live link
 * covers its store product. `produtosExistentes` holds the ids of the produtos that EXIST among
 * {@link produtosDosVinculos}; any id not in it reads as missing.
 */
export function planejar(
  vinculos: readonly VinculoLido[],
  produtosExistentes: ReadonlySet<string>,
): Plano {
  const foraDoFormato: string[] = [];
  const vivos = new Set<string>();
  const lidos: Array<{ v: VinculoLido; local: LocalDoVinculo; contaId: string | null }> = [];

  for (const v of vinculos) {
    const local = localDoVinculo(v.caminho);
    if (!local) {
      foraDoFormato.push(v.caminho);
      continue;
    }
    const contaId = contaDoLinkLi(v.dados as Record<string, unknown>);
    lidos.push({ v, local, contaId });
    if (produtosExistentes.has(local.produtoId) && v.dados.removido !== true) {
      const chave = chaveNaLoja(contaId, idNaLoja(v.dados));
      if (chave !== null) vivos.add(chave);
    }
  }

  const orfaos: Orfao[] = [];
  const contas = new Map<string, { vinculos: number; orfaos: number; cobertos: number }>();
  for (const { v, local, contaId } of lidos) {
    const conta = contaId ?? SEM_CONTA;
    const c = contas.get(conta) ?? { vinculos: 0, orfaos: 0, cobertos: 0 };
    contas.set(conta, c);
    c.vinculos += 1;
    if (produtosExistentes.has(local.produtoId)) continue;
    const idLi = idNaLoja(v.dados);
    const chave = chaveNaLoja(contaId, idLi);
    const coberto = chave !== null && vivos.has(chave);
    c.orfaos += 1;
    if (coberto) c.cobertos += 1;
    orfaos.push({ caminho: v.caminho, ...local, contaId, idLi, coberto });
  }

  const porConta = [...contas.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([conta, c]) => ({ conta, ...c, descobertos: c.orfaos - c.cobertos }));
  return { lidos: vinculos.length, foraDoFormato, orfaos, porConta };
}

/** The orphans this run deletes: all of them, or only the covered ones. */
export function selecionar(plano: Plano, somenteCobertos: boolean): Orfao[] {
  return somenteCobertos ? plano.orfaos.filter((o) => o.coberto) : [...plano.orfaos];
}

/** `--apply`'s refusal above {@link TETO_DE_ORFAOS}, or `null`. */
export function recusaDoTeto(quantos: number): string | null {
  if (quantos <= TETO_DE_ORFAOS) return null;
  return (
    `${quantos} vínculo(s) a apagar passa(m) do teto de ${TETO_DE_ORFAOS}. Nada foi apagado. ` +
    'Confira o --project e o dry-run: o censo de produção (2026-12-16) achou 75.'
  );
}

/**
 * The verdict inside the transaction, from what the transaction itself read. Nothing the walk
 * saw reaches it: the walk only nominates the candidate.
 */
export function decidirNaTransacao(lido: {
  readonly produtoExiste: boolean;
  readonly vinculoExiste: boolean;
}): Veredicto {
  if (!lido.vinculoExiste) return VEREDICTO.vinculoJaApagado;
  if (lido.produtoExiste) return VEREDICTO.produtoExiste;
  return VEREDICTO.apagar;
}

/** Splits this pass's own flag off the command line; the rest goes to the shared parser. */
export function separarOpcoes(argv: readonly string[]): {
  somenteCobertos: boolean;
  resto: string[];
} {
  const resto = argv.filter((a) => a !== FLAG_SOMENTE_COBERTOS);
  return { somenteCobertos: resto.length !== argv.length, resto };
}

/** The operator-facing summary: one line per conta, then the totals. */
export function linhasDoResumo(plano: Plano, somenteCobertos: boolean): string[] {
  const p = `[${NOME_DA_PASSAGEM}]`;
  const linhas = plano.porConta.map(
    (c) =>
      `${p} conta ${c.conta}: ${c.vinculos} vínculo(s), ${c.orfaos} órfão(s) ` +
      `(${c.cobertos} coberto(s) por outro vínculo vivo, ${c.descobertos} sem outro vínculo)`,
  );
  const cobertos = plano.orfaos.filter((o) => o.coberto).length;
  linhas.push(
    `${p} total: ${plano.lidos} vínculo(s) lido(s), ${plano.orfaos.length} órfão(s) ` +
      `(${cobertos} coberto(s), ${plano.orfaos.length - cobertos} sem outro vínculo), ` +
      `${plano.foraDoFormato.length} fora do formato.`,
  );
  linhas.push(
    `${p} a apagar: ${selecionar(plano, somenteCobertos).length}` +
      (somenteCobertos ? ` (${FLAG_SOMENTE_COBERTOS}: os sem outro vínculo ficam).` : '.'),
  );
  return linhas;
}
