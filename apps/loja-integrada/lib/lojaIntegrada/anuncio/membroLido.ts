/**
 * One member's deciding read (master plan step 11): the store detail, its identity, then the brake
 * on the fingerprint a write of this job left on it. Shared by every step that may write a product.
 *
 * Identity: the store id asked, and for the main product a family (`atributo`); for a variation an
 * option (`atributo_opcao`) under the main product's store id. The brake (`conferirFreioLi`): a field
 * the read does not say ⇒ look again; a first strike ⇒ look again with the strike counted; a second
 * strike comes back as `perdido` for the caller to end the job with. After a read, the member's link
 * documents mirror what the store showed (`espelharMembroLi`). The main product's public address is
 * noted here, and only here: every step that decides on the main product reads it through this.
 */
import { isTransientGrpcError } from '@delfrance/data/admin/grpcErrors';
import {
  type ProdutoCompletoDetalheLi,
  lerIdsDaListaLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type CampoProdutoLi,
  RECURSO_URI_LI,
  TIPO_PRODUTO_LI,
  idDoRecursoLi,
} from '@delfrance/schemas';

import {
  type BaseProdutoAnuncioLi,
  type LeituraDoDetalheLi,
  lerBaseAnuncioLi,
} from '../core/escrita';
import { type AlvoLi, MODO_LI } from '../core/valvulas';
import { espelharVinculoLi } from '../produtos/espelhoVinculoLi';
import type { DesfechoDoPassoLi, EntradaComMotorLi, MotorAbertoLi } from './despachoAnuncio';
import { modoDoEnviarLi } from './entradaEnviar';
import type { FatoAnuncioLi } from './estadoAnuncio';
import { linhaDeAvisoAnuncioLi } from './falhaDaEscritaAnuncio';
import { type EmEscritaAnuncioLi, conferirFreioLi } from './freio';

/** A member as a step read it, past identity and the brake. */
export interface MembroLidoLi<L extends LeituraDoDetalheLi> {
  readonly kind: 'lido';
  readonly aberto: MotorAbertoLi;
  readonly base: BaseProdutoAnuncioLi<L>;
  readonly alvo: AlvoLi;
  readonly idLi: number;
  /** The brake's facts for an outcome that sends nothing (a PUT's reservation replaces them). */
  readonly f0: readonly FatoAnuncioLi[];
  /** Fields a write of this job sent that the store holds with a third, non-empty value. */
  readonly naoGuardou: readonly CampoProdutoLi[];
}

export type LeituraDoMembroLi<L extends LeituraDoDetalheLi> =
  | MembroLidoLi<L>
  | { readonly kind: 'ausente'; readonly fatos: readonly FatoAnuncioLi[] }
  /** Not this store product, or not in this role. */
  | { readonly kind: 'identidade' }
  /** The second strike: a field this job wrote was lost. */
  | {
      readonly kind: 'perdido';
      readonly campo: CampoProdutoLi;
      readonly fatos: readonly FatoAnuncioLi[];
    }
  | { readonly kind: 'desfecho'; readonly desfecho: DesfechoDoPassoLi };

export interface MembroALerLi {
  readonly produtoId: string;
  readonly idLi: number;
  /** The main product's store id for a variation; `null` for the main product. */
  readonly paiIdLi: number | null;
}

/** The fingerprint a write of this job left on `produtoId`, if any. */
function entradaDoMembroLi(
  e: EntradaComMotorLi,
  produtoId: string,
): EmEscritaAnuncioLi | undefined {
  const { emEscrita } = e.doc;
  return Object.hasOwn(emEscrita, produtoId) ? emEscrita[produtoId] : undefined;
}

/** A look: the same step again after a short wait, counted toward the step's looks. */
export const olharLi = (
  fatos: readonly FatoAnuncioLi[] = [],
): Extract<DesfechoDoPassoLi, { kind: 'pausa' }> => ({
  kind: 'pausa',
  fatos,
  notas: [],
  olhada: true,
});

/** The member's deciding GET, then identity, then the brake (module header). */
export async function lerMembroLi<L extends LeituraDoDetalheLi>(
  e: EntradaComMotorLi,
  membro: MembroALerLi,
  leitura: L,
): Promise<LeituraDoMembroLi<L>> {
  const { produtoId, idLi, paiIdLi } = membro;
  const alvo: AlvoLi = { contaId: e.doc.contaId, recurso: idLi };
  const entrada = entradaDoMembroLi(e, produtoId);
  const tirarEntrada: FatoAnuncioLi[] =
    entrada === undefined ? [] : [{ mapa: 'emEscrita', produtoId, tirar: entrada }];
  const aberto = await e.abrirMotor();
  const base = await lerBaseAnuncioLi(aberto.motor, alvo, leitura);
  if (base.kind === 'ausente') return { kind: 'ausente', fatos: tirarEntrada };
  const d = base.detalhe;
  const papel =
    paiIdLi === null
      ? d.tipo === TIPO_PRODUTO_LI.atributo
      : d.tipo === TIPO_PRODUTO_LI.atributoOpcao &&
        idDoRecursoLi(d.pai, RECURSO_URI_LI.produto) === paiIdLi;
  if (d.id !== idLi || !papel) return { kind: 'identidade' };
  if (paiIdLi === null) e.anotarEndereco(idLi, d.url);

  const freio = conferirFreioLi(entrada, d, idLi);
  if (freio.kind === 'olhar-de-novo') return { kind: 'desfecho', desfecho: olharLi() };
  if (freio.kind === 'mudou' && entrada !== undefined) {
    if (freio.vezes === 0) {
      const por = { ...entrada, vezes: 1 };
      return { kind: 'desfecho', desfecho: olharLi([{ mapa: 'emEscrita', produtoId, por }]) };
    }
    return { kind: 'perdido', campo: freio.campo, fatos: tirarEntrada };
  }
  const naoGuardou = freio.kind === 'nao-guardou' ? freio.campos : [];
  return { kind: 'lido', aberto, base, alvo, idLi, f0: tirarEntrada, naoGuardou };
}

/** The store's grade ids on a main product, sorted and once each; `null` when unreadable. */
export function gradesDaLojaLi(d: ProdutoCompletoDetalheLi): number[] | null {
  const lista = lerIdsDaListaLi(d.grades, RECURSO_URI_LI.grades);
  return lista.leitura === 'ok' ? [...new Set(lista.itens)].sort((a, b) => a - b) : null;
}

/** The store's variation ids under the main product, sorted and once each; `null` when unreadable. */
export function idsDosFilhosLi(d: ProdutoCompletoDetalheLi): number[] | null {
  const lista = lerIdsDaListaLi(d.filhos, RECURSO_URI_LI.produto);
  if (lista.leitura === 'nulo') return [];
  if (lista.leitura !== 'ok') return null;
  return [...new Set(lista.itens)].sort((a, b) => a - b);
}

/** The member a mirror writes: its ERP id, its store id, and whether it is the main product. */
interface MembroDoEspelhoLi {
  readonly produtoId: string;
  readonly idLi: number;
  readonly pai: boolean;
}

/**
 * The member's link documents mirror what the store just showed (`espelharVinculoLi`), never under
 * a dry run. A lost precondition, or a transient Firestore failure, is one line and no retry.
 */
export async function espelharMembroLi(
  e: EntradaComMotorLi,
  quem: MembroDoEspelhoLi,
  d: ProdutoCompletoDetalheLi,
): Promise<void> {
  const { contaId, produtoId: raiz } = e.doc;
  if (modoDoEnviarLi(e.deps.ambiente, contaId, raiz) !== MODO_LI.on) return;
  const { produtoId, idLi, pai } = quem;
  const ids = { contaId, produtoId: raiz, membro: produtoId, idLi };
  try {
    const r = await espelharVinculoLi(e.db, { contaId, produtoId, idLi, pai }, d);
    if (r.perdidos.length > 0) {
      linhaDeAvisoAnuncioLi(e.deps, 'espelho-perdido', { ...ids, docIds: r.perdidos });
    }
  } catch (err) {
    if (!isTransientGrpcError(err)) throw err;
    linhaDeAvisoAnuncioLi(e.deps, 'espelho-nao-gravado', ids);
  }
}
