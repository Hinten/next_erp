'use client';

import {
  IGNORAR_PROBLEMAS_ANUNCIO_CALLABLE,
  RESULTADO_ACAO_PROBLEMA_ANUNCIO,
  respostaProblemasAnuncioSchema,
  type ComandoProblemasAnuncio,
  type RespostaProblemasAnuncio,
  type ResultadoAcaoProblemaAnuncio,
} from '@delfrance/schemas';
import { chamarCallable, type TextosCallable } from '@/lib/firebase/callable';

const TEXTOS: TextosCallable = {
  servico: 'O serviço de problemas de anúncios',
  semResposta: (codigo) =>
    `O serviço de problemas de anúncios não respondeu (${codigo}). Atualize a lista antes de tentar de novo.`,
  respostaInvalida: (campos) =>
    `O serviço de problemas de anúncios respondeu em um formato inesperado (${campos}).`,
};

/** Hide rows from the open list, or bring them back. */
export function comandarProblemasAnuncio(
  comando: ComandoProblemasAnuncio,
): Promise<RespostaProblemasAnuncio> {
  return chamarCallable(
    IGNORAR_PROBLEMAS_ANUNCIO_CALLABLE,
    comando,
    respostaProblemasAnuncioSchema,
    TEXTOS,
  );
}

const MOTIVO_NAO_APLICADO = {
  mudou: 'o problema mudou desde que a lista foi carregada',
  resolvido: 'já resolvido',
  inexistente: 'não existe mais',
} as const satisfies Partial<Record<ResultadoAcaoProblemaAnuncio, string>>;

/** One sentence for the toast; `completo` = every row is now as asked. */
export function resumoDoComando(
  acao: ComandoProblemasAnuncio['acao'],
  { resultados }: RespostaProblemasAnuncio,
): { completo: boolean; mensagem: string } {
  const contar = (r: ResultadoAcaoProblemaAnuncio) =>
    resultados.filter((linha) => linha.resultado === r).length;
  const feitos =
    contar(RESULTADO_ACAO_PROBLEMA_ANUNCIO.aplicado) +
    contar(RESULTADO_ACAO_PROBLEMA_ANUNCIO.semMudanca);
  const verbo = acao === 'ignorar' ? 'ignorado(s)' : 'reaberto(s)';
  const frases = [`${String(feitos)} problema(s) ${verbo}.`];
  for (const [resultado, porque] of Object.entries(MOTIVO_NAO_APLICADO)) {
    const n = contar(resultado as keyof typeof MOTIVO_NAO_APLICADO);
    if (n > 0) frases.push(`${String(n)} não alterado(s): ${porque}.`);
  }
  return { completo: feitos === resultados.length, mensagem: frases.join(' ') };
}
