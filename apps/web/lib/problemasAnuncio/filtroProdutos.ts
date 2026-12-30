import { execute } from 'firebase/firestore/pipelines';
import type { Firestore } from 'firebase/firestore';
import type { z } from 'zod';
import { buildPipeline } from '@delfrance/data/pipeline-queries';
import {
  CANAL_PROBLEMA_ANUNCIO_LABELS,
  SITUACAO_PROBLEMA_ANUNCIO,
  canalProblemaAnuncioSchema,
  efeitoProblemaAnuncioSchema,
  problemaAnuncioMeta,
  problemaAnuncioSchema,
  type CanalProblemaAnuncio,
  type EfeitoProblemaAnuncio,
} from '@delfrance/schemas';
import { OPCOES_FILTRO_EFEITO, predicadoDoEfeito, type FiltroEfeito } from './visao';

/** The products table's problem filter, as its URL value holds it. */
export interface FiltroProblemas {
  readonly efeito: FiltroEfeito;
  /** `null` = every channel. */
  readonly canal: CanalProblemaAnuncio | null;
}

/** Prefix of every read below, for whoever changes a row to refresh the products list. */
export const CHAVE_PRODUTOS_COM_PROBLEMA = ['produtosComProblema'] as const;

/** Far above what one catalog should have open; over it, the control says so. */
export const MAX_PROBLEMAS_LIDOS = 5_000;

/** `<efeito>` or `<efeito>:<canal>`. */
export function escreverFiltro({ efeito, canal }: FiltroProblemas): string {
  return canal === null ? efeito : `${efeito}:${canal}`;
}

/** `null` for anything {@link escreverFiltro} does not write: a hand-edited URL is refused, never guessed. */
export function lerFiltro(valor: string): FiltroProblemas | null {
  const [efeitoBruto, canalBruto, ...resto] = valor.split(':');
  const efeito = OPCOES_FILTRO_EFEITO.find((o) => o.value === efeitoBruto)?.value;
  if (efeito === undefined || resto.length > 0) return null;
  if (canalBruto === undefined) return { efeito, canal: null };
  const canal = canalProblemaAnuncioSchema.safeParse(canalBruto);
  return canal.success ? { efeito, canal: canal.data } : null;
}

/** What the active-filter chip says. */
export function descreverFiltro(valor: string): string {
  const filtro = lerFiltro(valor);
  if (filtro === null) return 'Filtro inválido';
  const efeito = OPCOES_FILTRO_EFEITO.find((o) => o.value === filtro.efeito)?.label;
  return [efeito, filtro.canal && CANAL_PROBLEMA_ANUNCIO_LABELS[filtro.canal]]
    .filter(Boolean)
    .join(' · ');
}

const linhaSchema = problemaAnuncioSchema.pick({ produtoId: true, canal: true, efeito: true });
export type LinhaProblema = z.infer<typeof linhaSchema>;

/**
 * The open problems of one effect, newest first. The channel is applied in memory
 * ({@link produtosComProblema}): the answer is the same few fields either way, and
 * switching channel then costs no read.
 *
 * Rides (situacao, detectadoEm) or, with an effect, (situacao, efeito, detectadoEm).
 */
export async function lerProblemasAbertos(
  db: Firestore,
  efeito: FiltroEfeito,
): Promise<LinhaProblema[]> {
  const { results } = await execute(
    buildPipeline(db, {
      collection: problemaAnuncioMeta.collectionPath,
      filters: [{ field: 'situacao', op: 'eq', value: SITUACAO_PROBLEMA_ANUNCIO.aberto }],
      predicate: predicadoDoEfeito(efeito),
      orderBy: [{ field: 'detectadoEm', direction: 'desc' }],
      select: ['produtoId', 'canal', 'efeito', 'detectadoEm'],
      limit: MAX_PROBLEMAS_LIDOS,
    }),
  );
  return results.map((r) => linhaSchema.parse(r.data()));
}

/** One product's open problems, once per channel and effect. */
export type ProblemasDoProduto = ReadonlyMap<
  string,
  readonly { canal: CanalProblemaAnuncio; efeito: EfeitoProblemaAnuncio }[]
>;

/** The products, in the order of their newest problem, each with its worst effect first. */
export function produtosComProblema(
  linhas: readonly LinhaProblema[],
  canal: CanalProblemaAnuncio | null,
): ProblemasDoProduto {
  const porProduto = new Map<
    string,
    { canal: CanalProblemaAnuncio; efeito: EfeitoProblemaAnuncio }[]
  >();
  for (const linha of linhas) {
    if (canal !== null && linha.canal !== canal) continue;
    const lista = porProduto.get(linha.produtoId) ?? [];
    if (!lista.some((p) => p.canal === linha.canal && p.efeito === linha.efeito)) {
      lista.push({ canal: linha.canal, efeito: linha.efeito });
    }
    porProduto.set(linha.produtoId, lista);
  }
  // The enum's own order: what is stopped and fixable comes first.
  const ordem = efeitoProblemaAnuncioSchema.options;
  for (const lista of porProduto.values()) {
    lista.sort((a, b) => ordem.indexOf(a.efeito) - ordem.indexOf(b.efeito));
  }
  return porProduto;
}
