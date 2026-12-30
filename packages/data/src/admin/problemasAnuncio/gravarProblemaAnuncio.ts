import type { Firestore } from 'firebase-admin/firestore';
import {
  RESULTADO_ACAO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  assinaturaDoProblema,
  idProblemaAnuncio,
  type AlvoProblemaAnuncio,
  type ProblemaAnuncio,
  type ResultadoAcaoProblemaAnuncio,
} from '@delfrance/schemas';
import { problemaAnuncioCollection } from '../collections/problemaAnuncioCollection';
import { produtoCollection } from '../collections/produtoCollection';
import { isAlreadyExists, isFailedPrecondition, isNotFound } from '../grpcErrors';
import {
  transicaoDoProblema,
  type IdentidadeProblemaAnuncio,
  type ObservacaoProblemaAnuncio,
  type ResultadoProblemaAnuncio,
} from './transicao';

/** Bounded, per `isFailedPrecondition`'s contract: a persistent loser must surface. */
const MAX_TENTATIVAS = 5;

/**
 * Bring one listing's row in line with one observation.
 *
 * Races (root `CLAUDE.md` rule 7, tier 1): every attempt reads the row, derives
 * the change from THAT read, and writes under `lastUpdateTime`. A lost
 * precondition reads and derives again, so an operator ignoring the row while a
 * trigger updates it loses neither write.
 *
 * ⚠️ This orders writes, not observations: two events about one listing may
 * arrive swapped. A caller fed by events must observe the CURRENT link, and
 * observe again after writing.
 */
export async function gravarProblemaAnuncio(
  db: Firestore,
  alvo: AlvoProblemaAnuncio,
  identidade: IdentidadeProblemaAnuncio,
  observacao: ObservacaoProblemaAnuncio,
  agoraMs: number,
): Promise<ResultadoProblemaAnuncio> {
  if (observacao.tipo === 'nao-lido') return 'inalterado';
  const id = idProblemaAnuncio(alvo);
  const ref = problemaAnuncioCollection.docRef(db, {}, id);

  for (let tentativa = 0; tentativa < MAX_TENTATIVAS; tentativa += 1) {
    const snap = await ref.get();
    const atual = snap.exists
      ? problemaAnuncioCollection.parseRead(snap.data(), `problemasAnuncio/${id}`)
      : null;
    const transicao = transicaoDoProblema(atual, observacao, identidade, agoraMs);
    if (transicao.acao === 'nada') return 'inalterado';

    // The name costs one read, so only when the row opens or changes produto.
    const { campos } = transicao;
    const nomear =
      campos.produtoId !== undefined &&
      (transicao.resultado !== 'atualizado' || campos.produtoId !== atual?.produtoId);
    const completos: Partial<ProblemaAnuncio> = nomear
      ? { ...campos, produtoNome: await nomeDoProduto(db, identidade.produtoId) }
      : campos;

    try {
      if (atual === null) {
        await ref.create(problemaAnuncioCollection.parse({ ...alvo, ...completos }));
      } else {
        await ref.update(
          problemaAnuncioCollection.parseMerge(completos) as Record<string, unknown>,
          { lastUpdateTime: snap.updateTime },
        );
      }
      return transicao.resultado;
    } catch (err) {
      if (!isAlreadyExists(err) && !isFailedPrecondition(err) && !isNotFound(err)) throw err;
    }
  }
  throw contencao(id);
}

async function nomeDoProduto(db: Firestore, produtoId: string): Promise<string | null> {
  const snap = await produtoCollection.docRef(db, {}, produtoId).get();
  const nome: unknown = snap.data()?.nome;
  return typeof nome === 'string' && nome !== '' ? nome : null;
}

function contencao(id: string): Error {
  return new Error(
    `problemasAnuncio/${id}: ${String(MAX_TENTATIVAS)} lost preconditions in a row — persistent write contention on one row.`,
  );
}

/** What an operator does to a row. */
export type AcaoSobreProblemaAnuncio =
  | {
      readonly tipo: 'ignorar';
      readonly motivo: string;
      /** {@link assinaturaDoProblema} of the row the operator was LOOKING at. */
      readonly assinatura: string;
    }
  | { readonly tipo: 'reabrir' };

/**
 * Ignore a row, or undo that. Rule 7 tier 3 as well as tier 1: the row is hidden
 * only while it still holds the problem the operator read, otherwise they are
 * told it changed.
 */
export async function aplicarAcaoNoProblemaAnuncio(
  db: Firestore,
  id: string,
  acao: AcaoSobreProblemaAnuncio,
  quem: { readonly uid: string; readonly agoraMs: number },
): Promise<ResultadoAcaoProblemaAnuncio> {
  const ref = problemaAnuncioCollection.docRef(db, {}, id);
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS; tentativa += 1) {
    const snap = await ref.get();
    if (!snap.exists) return RESULTADO_ACAO_PROBLEMA_ANUNCIO.inexistente;
    const atual = problemaAnuncioCollection.parseRead(snap.data(), `problemasAnuncio/${id}`);
    if (atual.situacao === SITUACAO_PROBLEMA_ANUNCIO.resolvido) {
      return RESULTADO_ACAO_PROBLEMA_ANUNCIO.resolvido;
    }

    let campos: Partial<ProblemaAnuncio>;
    if (acao.tipo === 'ignorar') {
      if (atual.situacao === SITUACAO_PROBLEMA_ANUNCIO.ignorado) {
        return RESULTADO_ACAO_PROBLEMA_ANUNCIO.semMudanca;
      }
      if (assinaturaDoProblema(atual) !== acao.assinatura)
        return RESULTADO_ACAO_PROBLEMA_ANUNCIO.mudou;
      campos = {
        situacao: SITUACAO_PROBLEMA_ANUNCIO.ignorado,
        ignorado: {
          motivo: acao.motivo,
          por: quem.uid,
          em: quem.agoraMs,
          assinatura: acao.assinatura,
        },
      };
    } else {
      if (atual.situacao === SITUACAO_PROBLEMA_ANUNCIO.aberto) {
        return RESULTADO_ACAO_PROBLEMA_ANUNCIO.semMudanca;
      }
      campos = { situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto, ignorado: null };
    }

    try {
      await ref.update(
        problemaAnuncioCollection.parseMerge({
          ...campos,
          atualizadoEm: quem.agoraMs,
        }) as Record<string, unknown>,
        { lastUpdateTime: snap.updateTime },
      );
      return RESULTADO_ACAO_PROBLEMA_ANUNCIO.aplicado;
    } catch (err) {
      if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
    }
  }
  throw contencao(id);
}
