'use client';

/**
 * The live progress of "Atualizar preços na loja" (`/canais/loja-integrada`): the query over the
 * backend's status route, and what each stage says. The card is `CartaoAtualizacaoPrecoLi.tsx`.
 *
 * ## Units
 *
 * ⚠️ Every number names its unit, and a sent count is only ever set against the total of the SENDS.
 * The conferência counts VARIAÇÕES (read, compared, different); the sends count PREÇOS, one per
 * variação sent, and their total is fixed before the first one is counted. So "X de Y" exists twice,
 * each inside one unit: variações read of the conta's variações, and preços with a result of the
 * preços to send. A total not known yet is never shown.
 *
 * ## When it reads
 *
 * Every {@link INTERVALO_ANDAMENTO_PRECO_LI_MS} until the request ends. A stopped one is still read:
 * a late result revives it. A failure that reading again cannot change stops the polling; any other
 * keeps it, the next tick being its retry (`retry: false`, as on the import's cards).
 */
import { skipToken, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import {
  type AndamentoAtualizacaoPrecoLi,
  CAUSA_DESCARTE_PRECO_LI,
  type CausaDescartePrecoLi,
  ETAPA_ATUALIZACAO_PRECO_LI,
  MODO_PRECO_LI,
  MOTIVO_PARADA_PRECO_LI,
  type MotivoParadaPrecoLi,
  type RespostaAndamentoAtualizacaoPrecoLi,
  SITUACAO_ATUALIZACAO_PRECO_LI,
  type SituacaoAtualizacaoPrecoLi,
  atualizacaoPrecoLiTerminou,
} from '@delfrance/schemas';

import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  useBackendLojaIntegrada,
} from './client';
import { MENSAGEM_SESSAO_NAO_CONFIRMADA_LI, MENSAGEM_SESSAO_RECUSADA_LI } from './erros';

/** A run takes minutes to hours and its queue sends one price every several seconds. */
export const INTERVALO_ANDAMENTO_PRECO_LI_MS = 10_000;

export function chaveAndamentoPrecoLi(contaId: string, execucaoId: string | null) {
  return ['loja-integrada', 'preco', contaId, 'andamento', execucaoId ?? 'mais-nova'] as const;
}

/* ------------------------------- the failures ------------------------------ */

/**
 * A failed read. `semRota`: a backend older than the status route (a 404 with no code), where the
 * screen falls back to the receipt of the request.
 */
export interface FalhaAndamentoPrecoLi {
  readonly mensagem: string;
  readonly repetivel: boolean;
  readonly semRota: boolean;
}

/** Total: the card renders it and has nowhere to rethrow to. */
export function descreverFalhaAndamentoPrecoLi(err: unknown): FalhaAndamentoPrecoLi {
  const de = (mensagem: string, repetivel: boolean, semRota = false): FalhaAndamentoPrecoLi => ({
    mensagem,
    repetivel,
    semRota,
  });
  // ⚠️ BEFORE the HTTP error, its parent.
  if (err instanceof LojaIntegradaClientRespostaInvalidaError) return de(err.message, false);
  if (err instanceof LojaIntegradaClientHttpError) {
    if (err.status === 404 && err.code === null) return de(err.message, false, true);
    if (err.status === 401) return de(MENSAGEM_SESSAO_RECUSADA_LI, false);
    const passa =
      err.status === 408 || err.status === 429 || (err.status >= 500 && err.status !== 501);
    return de(err.message, passa);
  }
  // Our deadline is a subclass, with the same copy.
  if (err instanceof LojaIntegradaClientNetworkError) {
    return de('Não foi possível ler o andamento agora. A atualização continua no servidor.', true);
  }
  if (err instanceof FirebaseError) return de(MENSAGEM_SESSAO_NAO_CONFIRMADA_LI, true);
  return de('Não foi possível ler o andamento da atualização de preços.', false);
}

/* --------------------------------- the read -------------------------------- */

/** The query's `refetchInterval` (header). `pedida`: this tab asked for it, so an empty answer waits. */
export function intervaloAndamentoPrecoLi(
  estado: {
    readonly status: 'pending' | 'error' | 'success';
    readonly data: RespostaAndamentoAtualizacaoPrecoLi | undefined;
    readonly error: unknown;
  },
  pedida: boolean,
): number | false {
  if (estado.status === 'error' && !descreverFalhaAndamentoPrecoLi(estado.error).repetivel) {
    return false;
  }
  const atualizacao = estado.data?.atualizacao;
  if (atualizacao == null) {
    return pedida || estado.status === 'error' ? INTERVALO_ANDAMENTO_PRECO_LI_MS : false;
  }
  return atualizacaoPrecoLiTerminou(atualizacao.situacao) ? false : INTERVALO_ANDAMENTO_PRECO_LI_MS;
}

/** One request's progress: `execucaoId`'s, or the conta's newest request's when it is `null`. */
export function useAndamentoPrecoLi(
  contaId: string,
  execucaoId: string | null,
): UseQueryResult<RespostaAndamentoAtualizacaoPrecoLi> {
  const { client } = useBackendLojaIntegrada();
  return useQuery({
    queryKey: chaveAndamentoPrecoLi(contaId, execucaoId),
    queryFn:
      client === null
        ? skipToken
        : ({ signal }) => client.andamentoPrecos(contaId, execucaoId, { sinal: signal }),
    retry: false,
    refetchOnReconnect: false,
    refetchInterval: (q) => intervaloAndamentoPrecoLi(q.state, execucaoId !== null),
  });
}

/* --------------------------------- the copy -------------------------------- */

const NUMERO = new Intl.NumberFormat('pt-BR');
const num = (n: number): string => NUMERO.format(n);
/** `n` with its noun, singular or plural. */
const contar = (n: number, singular: string, plural: string): string =>
  `${num(n)} ${n === 1 ? singular : plural}`;
const variacoes = (n: number): string => contar(n, 'variação', 'variações');
const precos = (n: number): string => contar(n, 'preço', 'preços');

export const SELO_ANDAMENTO_PRECO_LI = {
  aguardando: { texto: 'Na fila', cor: 'blue' },
  lendo: { texto: 'Conferindo', cor: 'blue' },
  enviando: { texto: 'Enviando', cor: 'blue' },
  concluida: { texto: 'Concluída', cor: 'green' },
  descartada: { texto: 'Descartada', cor: 'orange' },
  parada: { texto: 'Parada', cor: 'red' },
} as const satisfies Record<
  SituacaoAtualizacaoPrecoLi,
  { readonly texto: string; readonly cor: string }
>;

const TEXTO_DESCARTE = {
  [CAUSA_DESCARTE_PRECO_LI.outraExecucao]:
    'Outra conferência começou antes, e esta atualização foi descartada: nenhum preço foi enviado ' +
    'por ela. Quando a outra terminar, peça de novo.',
  [CAUSA_DESCARTE_PRECO_LI.precoInativo]:
    'O envio de preços está desligado ou mal configurado no servidor, e esta atualização foi ' +
    'descartada: nenhum preço foi enviado por ela. Avise o suporte.',
  [CAUSA_DESCARTE_PRECO_LI.contaForaDaExecucao]:
    'A conferência começou sem esta conta: nenhum preço foi enviado por esta atualização. Confira ' +
    'se a conta está ativa, com depósito e com a tabela de preço normal, e peça de novo.',
} as const satisfies Record<CausaDescartePrecoLi, string>;

const TEXTO_PARADA = {
  [MOTIVO_PARADA_PRECO_LI.naoComecou]:
    'A conferência não começou no tempo esperado. Peça de novo; se acontecer outra vez, avise o ' +
    'suporte.',
  [MOTIVO_PARADA_PRECO_LI.conferenciaParou]:
    'A conferência parou antes do fim, e pode haver preços diferentes que não foram enviados. Peça ' +
    'de novo; se acontecer outra vez, avise o suporte.',
  [MOTIVO_PARADA_PRECO_LI.enviosSemResultado]:
    'Os envios pararam de responder antes do fim. Confira na loja os preços sem resultado, ou peça ' +
    'de novo: o que já está igual não é enviado outra vez.',
} as const satisfies Record<MotivoParadaPrecoLi, string>;

/** A bar inside ONE unit. */
export interface BarraAndamentoPrecoLi {
  readonly rotulo: string;
  readonly feitos: number;
  readonly total: number;
}

/** Everything the card says under its badges. */
export interface TextosAndamentoPrecoLi {
  readonly barra: BarraAndamentoPrecoLi | null;
  readonly linhas: readonly string[];
  readonly aviso: {
    readonly cor: 'green' | 'yellow' | 'orange' | 'red';
    readonly texto: string;
  } | null;
}

/** What the conferência found, in variações. */
function linhasDaComparacao(a: AndamentoAtualizacaoPrecoLi): string[] {
  const { comparadas, iguais, naoBaixadas, diferentes, retidas } = a.leitura;
  if (comparadas === null || comparadas === 0) return [];
  return [
    `${variacoes(comparadas)} ${comparadas === 1 ? 'comparada' : 'comparadas'} com a loja: ` +
      `${num(iguais ?? 0)} já iguais, ${num(diferentes ?? 0)} com preço diferente.`,
    ...((naoBaixadas ?? 0) > 0
      ? [
          `${variacoes(naoBaixadas ?? 0)} com preço menor no ERP, fora do envio: esta atualização ` +
            'não permite baixar preços.',
        ]
      : []),
    ...((retidas ?? 0) > 0
      ? [`${variacoes(retidas ?? 0)} com preço diferente fora da fila, por uma regra do envio.`]
      : []),
  ];
}

/** What the sends did, in preços: only the outcomes that happened, the sent ones always. */
function linhasDosEnvios(a: AndamentoAtualizacaoPrecoLi): string[] {
  const { envios } = a;
  if (envios === null || envios.total === 0) return [];
  const extras: readonly (readonly [number, string])[] = [
    [envios.iguais, 'sem envio: a loja já tinha o mesmo valor'],
    [envios.naoBaixados, 'sem envio: menor que o da loja'],
    [envios.variacaoSuspeita, 'sem envio: a mudança passa do limite de segurança'],
    [envios.pulados, 'sem envio: o produto, o preço ou a conta mudou depois da conferência'],
    [envios.falhas, 'com falha'],
    [envios.naoEnfileirados, 'fora da fila de envio'],
  ];
  return [
    contar(envios.enviados, 'preço enviado', 'preços enviados'),
    ...extras.filter(([n]) => n > 0).map(([n, texto]) => `${precos(n)} ${texto}`),
  ];
}

function linhaDaLeitura(a: AndamentoAtualizacaoPrecoLi): string {
  const { vinculosLidos, variacoes: total } = a.leitura;
  if (a.etapa === ETAPA_ATUALIZACAO_PRECO_LI.fila) return 'Preparando os envios.';
  if (total === null) {
    const lidos =
      vinculosLidos === null
        ? ''
        : `: ${contar(vinculosLidos, 'vínculo lido', 'vínculos lidos')} até agora, de todas as contas`;
    return `Lendo os produtos e preços do ERP${lidos}.`;
  }
  return a.etapa === ETAPA_ATUALIZACAO_PRECO_LI.loja
    ? 'Lendo os preços da loja.'
    : 'Lendo o ERP e a loja.';
}

/** The card's text for one answer (header, "Units"). Pure. */
export function textosAndamentoPrecoLi(a: AndamentoAtualizacaoPrecoLi): TextosAndamentoPrecoLi {
  const S = SITUACAO_ATUALIZACAO_PRECO_LI;
  if (a.situacao === S.aguardando) {
    return { barra: null, linhas: ['Esperando a conferência começar.'], aviso: null };
  }
  if (a.situacao === S.descartada) {
    return {
      barra: null,
      linhas: [],
      aviso: {
        cor: 'orange',
        texto: TEXTO_DESCARTE[a.causaDescarte ?? CAUSA_DESCARTE_PRECO_LI.outraExecucao],
      },
    };
  }

  const { envios, leitura } = a;
  let barra: BarraAndamentoPrecoLi | null = null;
  if (envios !== null) {
    if (envios.total > 0) {
      const feitos = envios.total - envios.pendentes;
      barra = {
        rotulo: `${num(feitos)} de ${precos(envios.total)} com resultado`,
        feitos,
        total: envios.total,
      };
    }
  } else if (leitura.variacoes !== null && leitura.variacoes > 0 && leitura.lidas !== null) {
    barra = {
      rotulo: `${num(leitura.lidas)} de ${variacoes(leitura.variacoes)} lidas na loja`,
      feitos: leitura.lidas,
      total: leitura.variacoes,
    };
  }

  const linhas = [
    ...(a.situacao === S.lendo ? [linhaDaLeitura(a)] : []),
    ...linhasDaComparacao(a),
    ...linhasDosEnvios(a),
    ...(a.situacao === S.enviando && envios !== null && envios.previstoAteMs !== null
      ? [
          `Os envios saem um de cada vez. Término previsto: por volta de ${formatarInstanteJob(envios.previstoAteMs)}.`,
        ]
      : []),
  ];

  if (a.situacao === S.parada) {
    const { motivoParada } = a;
    const semResultado = envios === null ? 0 : envios.pendentes;
    return {
      barra,
      linhas: [...linhas, ...(semResultado > 0 ? [`${precos(semResultado)} sem resultado`] : [])],
      aviso: {
        cor: 'red',
        texto: TEXTO_PARADA[motivoParada ?? MOTIVO_PARADA_PRECO_LI.conferenciaParou],
      },
    };
  }
  if (a.interrompida) {
    return {
      barra,
      linhas,
      aviso: {
        cor: 'yellow',
        texto:
          'A conferência desta conta parou antes do fim: pode haver preços diferentes que não ' +
          'entraram nesta atualização. Quando ela terminar, peça de novo.',
      },
    };
  }
  if (a.situacao !== S.concluida) return { barra, linhas, aviso: null };
  // The one honest reading of a zero total under a valve that sends nothing.
  if (a.modo !== null && a.modo !== MODO_PRECO_LI.on) {
    return {
      barra,
      linhas,
      aviso: {
        cor: 'yellow',
        texto: 'O envio de preços está em modo de teste no servidor: nenhum preço foi enviado.',
      },
    };
  }
  if (envios === null || envios.total === 0) {
    return { barra, linhas, aviso: { cor: 'green', texto: 'Terminou: nenhum preço para enviar.' } };
  }
  const comProblema = envios.falhas + envios.naoEnfileirados + envios.variacaoSuspeita;
  return {
    barra,
    linhas,
    aviso:
      comProblema > 0
        ? {
            cor: 'yellow',
            texto: `Terminou, com ${precos(comProblema)} que não ${comProblema === 1 ? 'foi atualizado' : 'foram atualizados'} por falha ou por uma proteção.`,
          }
        : { cor: 'green', texto: 'Terminou.' },
  };
}
