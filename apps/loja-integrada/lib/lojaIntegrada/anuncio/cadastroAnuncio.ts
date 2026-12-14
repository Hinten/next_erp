/**
 * Is the card's category and brand still in this store (master plan step 11)? The ids the product
 * already shows are taken as alive; the others are looked up in the store's own lists, at most one
 * list per task (categories first), through the catalogue read. What was looked up rides the job
 * (`cadastro`), so a later task never reads the same list again: `null` = not looked, a list (even
 * empty) = looked.
 */
import {
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  type FichaAnuncioLi,
} from '@delfrance/schemas';

import { type CatalogoDeps, type ResultadoCatalogoLi, lerCatalogoLi } from '../catalogo/catalogo';
import { ritmoDeLeituraLi } from '../core/ritmo';
import type { EntradaComMotorLi, MotorAbertoLi } from './despachoAnuncio';
import type { ErroDoFimLi } from './estadoAnuncio';
import { nomeDaLojaAnuncioLi } from './falhaDaEscritaAnuncio';

type CadastroLi = NonNullable<AnuncioLojaIntegrada['cadastro']>;

export interface CadastroPendenteLi {
  readonly categorias: readonly number[];
  readonly marca: number | null;
}

/**
 * Pure: the card's ids the product does not show yet and this run has not looked up. `naLoja`:
 * the ids the store product holds, `null` when there is none.
 */
export function cadastroPendenteLi(
  ficha: FichaAnuncioLi,
  naLoja: { readonly categorias: readonly number[]; readonly marca: number | null } | null,
  cadastro: AnuncioLojaIntegrada['cadastro'],
): CadastroPendenteLi {
  const mostradas = new Set(naLoja?.categorias ?? []);
  const categorias =
    cadastro?.categorias != null ? [] : (ficha.categorias ?? []).filter((id) => !mostradas.has(id));
  const marca =
    cadastro?.marcas != null || ficha.marca === null || naLoja?.marca === ficha.marca
      ? null
      : ficha.marca;
  return { categorias, marca };
}

export type ConferenciaDoCadastroLi =
  /** Nothing pending. */
  | { readonly kind: 'pronto' }
  /** One list read, every pending id of it alive: the job's `cadastro` with that list looked. */
  | { readonly kind: 'lido'; readonly cadastro: CadastroLi }
  /** An id the store no longer has. */
  | { readonly kind: 'inexistente'; readonly erro: ErroDoFimLi }
  /** The list could not be read this time. */
  | { readonly kind: 'olhar' };

/**
 * Look up ONE list for what is pending. The conta's own failures (the switch, the conta, the
 * credential, a park) are rethrown for the dispatch to answer. A list the store refuses (a 403 on
 * the brands) or one past the page ceiling is "looked, cannot be checked": the write's own answer
 * decides.
 */
export async function conferirCadastroLi(
  e: EntradaComMotorLi,
  aberto: MotorAbertoLi,
  pendente: CadastroPendenteLi,
): Promise<ConferenciaDoCadastroLi> {
  const recurso =
    pendente.categorias.length > 0 ? 'categorias' : pendente.marca !== null ? 'marcas' : null;
  if (recurso === null) return { kind: 'pronto' };
  const { deps } = e;
  const cd: CatalogoDeps = {
    db: e.db,
    ambiente: deps.ambiente,
    ritmo: ritmoDeLeituraLi(deps.esperar),
    agoraMs: deps.agoraMs,
    increment: deps.increment,
    logger: deps.logger,
    fetch: deps.fetch,
    escrever: deps.registro.escrever,
  };
  const o = { atualizar: true };
  const r =
    recurso === 'categorias'
      ? linhasDe(await lerCatalogoLi(cd, e.doc.contaId, { recurso }, o), (x) => x.categorias)
      : linhasDe(await lerCatalogoLi(cd, e.doc.contaId, { recurso }, o), (x) => x.marcas);
  const anterior: CadastroLi = e.doc.cadastro ?? { categorias: null, marcas: null };
  if (r.tipo === 'cancelado') throw new TypeError('anuncio: leitura do catálogo cancelada');
  if (r.tipo === 'falha') {
    const f = r.falha;
    if (f.tipo === 'conta') throw f.erro;
    if (
      f.code === CODIGO_ERRO_LI.recursoNaoPermitido ||
      f.code === CODIGO_ERRO_LI.catalogoExcedeLimite
    ) {
      return { kind: 'lido', cadastro: { ...anterior, [recurso]: [] } };
    }
    if (f.classe === 'transitorio') return { kind: 'olhar' };
    throw new TypeError(`anuncio: catálogo respondeu ${f.code}`);
  }
  const linhas = r.resposta;
  const pedidos = recurso === 'categorias' ? pendente.categorias : [pendente.marca];
  const achadas: { id: number; nome: string }[] = [];
  for (const id of pedidos) {
    const linha = linhas.find((l) => l.id === id);
    if (linha === undefined) {
      const codigo =
        recurso === 'categorias'
          ? CODIGO_ANUNCIO_LI.categoriaInexistente
          : CODIGO_ANUNCIO_LI.marcaInexistente;
      const params = { nome: String(id), conta: nomeDaLojaAnuncioLi(aberto, e.doc.contaId) };
      return { kind: 'inexistente', erro: { codigo, params } };
    }
    achadas.push({ id: linha.id, nome: linha.nome });
  }
  return { kind: 'lido', cadastro: { ...anterior, [recurso]: achadas } };
}

type LinhaDoCatalogoLi = { readonly id: number; readonly nome: string };

/** The answer's rows, whichever list it was. */
function linhasDe<T>(
  r: ResultadoCatalogoLi<T>,
  linhas: (t: T) => readonly LinhaDoCatalogoLi[],
): ResultadoCatalogoLi<readonly LinhaDoCatalogoLi[]> {
  return r.tipo === 'resposta' ? { tipo: 'resposta', resposta: linhas(r.resposta) } : r;
}
