import { valuesEqual } from '@delfrance/core/equality';
import {
  EFEITO_PROBLEMA_ANUNCIO,
  RETENCAO_PROBLEMA_ANUNCIO_DIAS,
  SITUACAO_PROBLEMA_ANUNCIO,
  assinaturaDoProblema,
  expiraEmApos,
  type LeituraProblemaAnuncio,
  type ProblemaAnuncio,
} from '@delfrance/schemas';

/** The listing's own data, which may move under an open row. */
export interface IdentidadeProblemaAnuncio {
  readonly produtoId: string;
  readonly sku: string | null;
  readonly linkDocId: string | null;
}

/** A reading, or the news that the ERP no longer links this listing. */
export type ObservacaoProblemaAnuncio = LeituraProblemaAnuncio | { readonly tipo: 'desvinculado' };

export type ResultadoProblemaAnuncio =
  | 'aberto'
  | 'reaberto'
  | 'atualizado'
  | 'resolvido'
  /** Nothing to write: the row already says this, or the reading says nothing. */
  | 'inalterado';

type Campos = Partial<ProblemaAnuncio>;
export type TransicaoProblemaAnuncio =
  | { readonly acao: 'nada' }
  | {
      readonly acao: 'gravar';
      readonly resultado: Exclude<ResultadoProblemaAnuncio, 'inalterado'>;
      readonly campos: Campos;
    };

const NADA: TransicaoProblemaAnuncio = { acao: 'nada' };

/**
 * What one observation does to the stored row. Pure: the writer calls it again
 * on every retry, with the row as it is then.
 *
 * ⚠️ `encerrado` leaves a `removido` row standing: it must be seen and ignored,
 * and only the loss of the link (or the listing coming back) closes it alone.
 */
export function transicaoDoProblema(
  atual: ProblemaAnuncio | null,
  observacao: ObservacaoProblemaAnuncio,
  identidade: IdentidadeProblemaAnuncio,
  agoraMs: number,
): TransicaoProblemaAnuncio {
  const viva = atual !== null && atual.situacao !== SITUACAO_PROBLEMA_ANUNCIO.resolvido;

  switch (observacao.tipo) {
    case 'nao-lido':
      return NADA;

    case 'em-analise':
      if (!viva || atual.emAnalise) return NADA;
      return {
        acao: 'gravar',
        resultado: 'atualizado',
        campos: { emAnalise: true, atualizadoEm: agoraMs },
      };

    case 'encerrado':
      if (viva && atual.efeito === EFEITO_PROBLEMA_ANUNCIO.removido) return NADA;
      return resolver(viva, agoraMs);

    case 'saudavel':
      return resolver(viva, agoraMs);

    case 'desvinculado':
      // A listing moved to another produto is linked there before this link goes
      // away: the row is already that link's, and only its own link closes it.
      return resolver(
        viva &&
          atual.produtoId === identidade.produtoId &&
          atual.linkDocId === identidade.linkDocId,
        agoraMs,
      );

    case 'problema': {
      const lido: Campos = {
        ...observacao.conteudo,
        produtoId: identidade.produtoId,
        sku: identidade.sku,
        linkDocId: identidade.linkDocId,
        emAnalise: false,
      };
      const abrir: Campos = {
        ...lido,
        situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
        detectadoEm: agoraMs,
        atualizadoEm: agoraMs,
        resolvidoEm: null,
        ignorado: null,
        expiraEm: null,
      };
      if (atual === null) return { acao: 'gravar', resultado: 'aberto', campos: abrir };
      const outroProblema =
        atual.situacao === SITUACAO_PROBLEMA_ANUNCIO.ignorado &&
        atual.ignorado?.assinatura !== assinaturaDoProblema(observacao.conteudo);
      if (!viva || outroProblema) return { acao: 'gravar', resultado: 'reaberto', campos: abrir };

      const guardado = Object.fromEntries(
        Object.keys(lido).map((k) => [k, atual[k as keyof ProblemaAnuncio]]),
      );
      if (valuesEqual(guardado, lido)) return NADA;
      return {
        acao: 'gravar',
        resultado: 'atualizado',
        campos: { ...lido, atualizadoEm: agoraMs },
      };
    }
  }
}

function resolver(viva: boolean, agoraMs: number): TransicaoProblemaAnuncio {
  if (!viva) return NADA;
  return {
    acao: 'gravar',
    resultado: 'resolvido',
    campos: {
      situacao: SITUACAO_PROBLEMA_ANUNCIO.resolvido,
      emAnalise: false,
      resolvidoEm: agoraMs,
      atualizadoEm: agoraMs,
      expiraEm: expiraEmApos(agoraMs, RETENCAO_PROBLEMA_ANUNCIO_DIAS),
    },
  };
}
