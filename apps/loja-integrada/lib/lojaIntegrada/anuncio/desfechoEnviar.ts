/**
 * What an Enviar step returns (master plan step 11), shared by the modules of its steps: a finished
 * stage, an error end with its own problems, a note that gathers its items over the run, the end of
 * a member gone from the ERP, and the Enviar's own end.
 */
import {
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  type CodigoNotaAnuncioLi,
  ESTADO_ANUNCIO_LI,
  type ParamsNotaAnuncioLi,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
} from '@delfrance/schemas';

import type { DecisoesDoPassoLi, DesfechoDoPassoLi, EntradaDoPassoLi } from './despachoAnuncio';
import {
  type ErroDoFimLi,
  type FatoAnuncioLi,
  type FimAnuncioLi,
  type NotaAnuncioLi,
  type ProblemaAnuncioLi,
  juntarProblemasLi,
} from './estadoAnuncio';

export const fim = (f: FimAnuncioLi): DesfechoDoPassoLi => ({ kind: 'fim', fim: f });
export const feito = (
  fatos: readonly FatoAnuncioLi[],
  notas: readonly NotaAnuncioLi[],
  decisoes: DecisoesDoPassoLi = {},
  estagioTerminado = true,
): DesfechoDoPassoLi => ({ kind: 'feito', fatos, decisoes, notas, estagioTerminado });

/** An error end of the Enviar with its own problems; the end stamp keeps those already recorded. */
export function erro(
  x: ErroDoFimLi,
  fatos: readonly FatoAnuncioLi[],
  problemas: readonly ProblemaAnuncioLi[] = [],
): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.erro, fatos, notas: [], problemas, ...x };
}

/**
 * A note whose sentence names every item the card holds under its code, `caso` and `itens`; the
 * dispatch merges the items.
 */
export function notaAcumuladaLi<C extends CodigoNotaAnuncioLi>(
  e: EntradaDoPassoLi,
  codigo: C,
  itens: readonly string[],
  params: (todos: readonly string[]) => ParamsNotaAnuncioLi[C],
  caso: string | null = null,
): NotaAnuncioLi {
  const guardada = e.doc.avisos.find((n) => n.codigo === codigo && n.caso === caso);
  const todos = [...new Set([...(guardada?.itens ?? []), ...itens])];
  return {
    codigo,
    caso,
    mensagem: mensagemNotaAnuncioLi(codigo, params(todos)),
    itens: [...itens],
  };
}

/** The member's ERP produto is gone: the family the run started from no longer stands. */
export function ausenteNoErp(
  e: EntradaDoPassoLi,
  produtoId: string,
  fatos: readonly FatoAnuncioLi[] = [],
): DesfechoDoPassoLi {
  const codigo = CODIGO_RECUSA_ANUNCIO_LI.produtoAusente;
  const problema = { produtoId, codigo, mensagem: mensagemRecusaAnuncioLi(codigo, {}) };
  const x = { codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao: e.doc.acao } };
  return fim(erro(x, fatos, [problema]));
}

/**
 * The problems recorded (the last step's included) ⇒ `com-problemas`; a dry run that would have
 * changed something, the last step's notes included ⇒ `simulado`; else `concluido`. It never says
 * whether the product is paused: the step that showed it does.
 */
export function fimDoEnviar(
  e: EntradaDoPassoLi,
  decisoes: DecisoesDoPassoLi,
  notas: readonly NotaAnuncioLi[],
): FimAnuncioLi {
  const problemas = juntarProblemasLi(e.doc.problemas, decisoes.problemas ?? []);
  if (problemas.length > 0) {
    const x = { codigo: CODIGO_ANUNCIO_LI.comProblemas, params: { n: problemas.length } };
    return { estado: ESTADO_ANUNCIO_LI.erro, fatos: [], notas: [], problemas, ...x };
  }
  const simulacao = [...e.doc.avisos, ...notas].some(
    (n) => n.codigo === CODIGO_NOTA_ANUNCIO_LI.simulacao && n.caso === null,
  );
  if (simulacao) return { estado: ESTADO_ANUNCIO_LI.simulado, fatos: [], notas: [] };
  return { estado: ESTADO_ANUNCIO_LI.concluido, fatos: [], notas: [] };
}
