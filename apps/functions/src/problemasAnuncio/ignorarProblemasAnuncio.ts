import { logger } from 'firebase-functions';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { PERM, hasPerm } from '@delfrance/auth';
import { aplicarAcaoNoProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import {
  RESULTADO_ACAO_PROBLEMA_ANUNCIO,
  comandoProblemasAnuncioSchema,
  type ResultadoAcaoProblemaAnuncio,
  type RespostaProblemasAnuncio,
} from '@delfrance/schemas';

import { getDb } from '../lib/admin';

/** Rows written at the same time. */
const PARALELAS = 10;

/**
 * Hide listing problems from the page `/produtos/problemas`, or bring them back.
 * `problemasAnuncio` is `serverOwned`, so this is the only way in for an
 * operator. Same auth model as `aplicarEstoque`.
 *
 * Each row decides for itself (`aplicarAcaoNoProblemaAnuncio` holds the race
 * guard), so one that changed in the meantime is reported and the rest go on.
 */
export async function ignorarProblemasAnuncioHandler(
  request: CallableRequest<unknown>,
): Promise<RespostaProblemasAnuncio> {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Usuário não autenticado.');
  }
  const token = request.auth.token as { permissions?: string; su?: boolean };
  if (token.su !== true && !hasPerm(token.permissions, PERM.produto.write)) {
    throw new HttpsError('permission-denied', 'Sem permissão para alterar produtos.');
  }
  const parsed = comandoProblemasAnuncioSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Pedido inválido para os problemas de anúncios.');
  }
  const comando = parsed.data;
  const quem = { uid: request.auth.uid, agoraMs: Date.now() };
  const db = getDb();

  // One write per row even when the caller repeats an id.
  const tarefas = new Map<string, () => Promise<ResultadoAcaoProblemaAnuncio>>();
  if (comando.acao === 'ignorar') {
    const { motivo } = comando;
    for (const { id, assinatura } of comando.itens) {
      tarefas.set(id, () =>
        aplicarAcaoNoProblemaAnuncio(db, id, { tipo: 'ignorar', motivo, assinatura }, quem),
      );
    }
  } else {
    for (const { id } of comando.itens) {
      tarefas.set(id, () => aplicarAcaoNoProblemaAnuncio(db, id, { tipo: 'reabrir' }, quem));
    }
  }

  const resultados: RespostaProblemasAnuncio['resultados'] = [];
  const fila = [...tarefas];
  for (let i = 0; i < fila.length; i += PARALELAS) {
    resultados.push(
      ...(await Promise.all(
        fila
          .slice(i, i + PARALELAS)
          .map(async ([id, executar]) => ({ id, resultado: await executar() })),
      )),
    );
  }
  logger.info('ignorarProblemasAnuncio', {
    acao: comando.acao,
    linhas: resultados.length,
    aplicadas: resultados.filter((r) => r.resultado === RESULTADO_ACAO_PROBLEMA_ANUNCIO.aplicado)
      .length,
    por: quem.uid,
  });
  return { resultados };
}

export const ignorarProblemasAnuncio = onCall(ignorarProblemasAnuncioHandler);
