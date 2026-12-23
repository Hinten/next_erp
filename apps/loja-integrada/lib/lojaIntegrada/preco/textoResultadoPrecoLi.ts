/**
 * What the OPERATOR reads about one price send that ran: the situation of its row and one pt-BR
 * sentence, from the send run's outcome (`processarPreco.ts`) and the prices it compared. The price
 * queue (`functions/src/filaPreco.ts`) stores both; the /produtos dialog shows them.
 *
 * Pure and total: no clock, no network, no Firestore, no environment. Only TYPES come from the send
 * run, so nothing that imports this module reaches the write engine.
 *
 * Two rules every sentence keeps:
 *
 *  - **Every outcome has one.** The switches are exhaustive: an outcome or a motivo added to the run
 *    does not compile until it has a situation and a sentence.
 *  - **A retry never claims more than it knows.** A first attempt can fail AFTER its write reached
 *    the store (a 5xx, a cut connection). A later one that compared the prices knows what the store
 *    shows; one that stopped before that says an earlier attempt may have sent it
 *    ({@link RESSALVA_TENTATIVA_ANTERIOR_LI}).
 */
import { format, money } from '@delfrance/core/money';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  MOTIVO_ENVIO_PRECO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  type SituacaoResultadoPrecoLi,
} from '@delfrance/schemas';

import { MENSAGEM_MOTIVO_ENVIO_PRECO_LI } from './envioManualPrecoLi';
import type { PrecosComparadosLi } from './planoPrecoLi';
import type { MotivoDescartePrecoLi, MotivoPuloPrecoLi, ResultadoPrecoLi } from './processarPreco';

const MENSAGEM_ALVO_INVALIDO = 'O vínculo aponta para um produto inválido da loja: corrija-o.';
const MENSAGEM_CONTA_INEXISTENTE = 'A conta não existe mais ou não é da Loja Integrada.';
const MENSAGEM_CONTA_INATIVA = 'A conta está inativa no ERP.';
const MENSAGEM_RESPOSTA_ILEGIVEL =
  'A loja respondeu com dados que o ERP não conseguiu ler: nada foi enviado.';

const MENSAGEM_PULO: Readonly<Record<MotivoPuloPrecoLi, string>> = {
  // The push's own rows say these: one copy.
  'sem-vinculo': MENSAGEM_MOTIVO_ENVIO_PRECO_LI[MOTIVO_ENVIO_PRECO_LI.semVinculo],
  pai: MENSAGEM_MOTIVO_ENVIO_PRECO_LI[MOTIVO_ENVIO_PRECO_LI.pai],
  'nao-suportado': MENSAGEM_MOTIVO_ENVIO_PRECO_LI[MOTIVO_ENVIO_PRECO_LI.naoSuportado],
  'vinculo-ambiguo': MENSAGEM_MOTIVO_ENVIO_PRECO_LI[MOTIVO_ENVIO_PRECO_LI.vinculoAmbiguo],
  'produto-inexistente': MENSAGEM_MOTIVO_ENVIO_PRECO_LI[MOTIVO_ENVIO_PRECO_LI.produtoAusente],
  'conta-inexistente': MENSAGEM_CONTA_INEXISTENTE,
  'conta-inativa': MENSAGEM_CONTA_INATIVA,
  'sem-tabela': 'A conta não tem uma tabela de preço normal: configure-a em Canais.',
  'tabela-mudou': 'A tabela de preço da conta mudou depois deste envio: envie de novo.',
  retido: 'O produto não tem um preço válido no ERP para esta conta: a loja mantém o preço dela.',
  'vinculo-duplicado':
    'Outro produto do ERP está vinculado ao mesmo produto da loja: corrija o vínculo antes de enviar.',
  'alvo-invalido': MENSAGEM_ALVO_INVALIDO,
};

const MENSAGEM_DESCARTE: Readonly<Record<MotivoDescartePrecoLi, string>> = {
  'chamadas-desligadas': 'As chamadas à Loja Integrada estão desligadas: nada foi enviado.',
  'conta-inexistente': MENSAGEM_CONTA_INEXISTENTE,
  'conta-inativa': MENSAGEM_CONTA_INATIVA,
  'credencial-ausente': 'A conta não tem token da Loja Integrada: cadastre-o em Canais.',
  'credencial-invalida': 'O token da Loja Integrada está inválido: salve-o de novo em Canais.',
  'conta-parada': 'A loja recusou o token da conta: renove-o em Canais e envie de novo.',
  ausente: 'O produto vinculado não existe mais na loja.',
  'linha-divergente': 'A loja respondeu com outro produto: nada foi enviado. Confira o vínculo.',
  'nao-e-variacao':
    'O produto vinculado não é uma variação na loja: o envio de preço ainda não cobre esse caso.',
  removido: 'O produto está na lixeira da loja.',
  bloqueado: 'O produto está bloqueado na loja.',
  'guarda-ilegivel': MENSAGEM_RESPOSTA_ILEGIVEL,
  'sob-consulta-ilegivel': MENSAGEM_RESPOSTA_ILEGIVEL,
  'atual-ilegivel': 'Não foi possível ler o preço atual da loja: nada foi enviado.',
  'leitura-ilegivel': MENSAGEM_RESPOSTA_ILEGIVEL,
  'leitura-recusada': 'A loja recusou a leitura do produto: nada foi enviado.',
  'sem-restauracao': 'Não foi possível guardar uma cópia do preço atual da loja: nada foi enviado.',
};

/** Added to a later attempt that never compared the prices (module header). */
export const RESSALVA_TENTATIVA_ANTERIOR_LI =
  ' Uma tentativa anterior pode ter enviado o preço: confira na loja.';

const reais = (centavos: number): string => format(money(centavos));

/**
 * What a send changes, in words: the full price, then the promotion when either side has one that
 * moves. A side with no price says so instead of showing 0.
 */
export function mudancaDePrecoLi({ antes, alvo }: PrecosComparadosLi): string {
  const partes: string[] = [];
  const [cheioAntes, cheio] = [antes.cheioCentavos, alvo.cheioCentavos];
  if (cheio !== null) {
    if (cheioAntes === cheio) partes.push(`preço ${reais(cheio)}`);
    else if (cheioAntes === null) partes.push(`preço ${reais(cheio)} (a loja estava sem preço)`);
    else partes.push(`preço de ${reais(cheioAntes)} para ${reais(cheio)}`);
  }
  const [promoAntes, promo] = [antes.promocionalCentavos, alvo.promocionalCentavos];
  if (promoAntes !== promo) {
    if (promo === null) partes.push(`promoção de ${reais(promoAntes ?? 0)} removida`);
    else if (promoAntes === null) partes.push(`promoção nova de ${reais(promo)}`);
    else partes.push(`promoção de ${reais(promoAntes)} para ${reais(promo)}`);
  }
  return partes.join(', ');
}

/** A row's situation and its sentence. */
export interface TextoResultadoPrecoLi {
  readonly situacao: SituacaoResultadoPrecoLi;
  readonly mensagem: string;
}

const { enviado, pulado, falha, tentando } = SITUACAO_RESULTADO_PRECO_LI;

function textoDoDesfecho(
  r: ResultadoPrecoLi,
  precos: PrecosComparadosLi | null,
  tentativa: number,
): TextoResultadoPrecoLi {
  // `: <mudança>`, or nothing when the run compared no price.
  const mudanca = precos === null ? '' : `: ${mudancaDePrecoLi(precos)}`;
  switch (r.kind) {
    case 'payload-invalido':
      return { situacao: falha, mensagem: 'O envio chegou inválido à fila: envie de novo.' };
    case 'desligado':
      return {
        situacao: falha,
        mensagem: 'O envio de preço da Loja Integrada está desligado: nada foi enviado.',
      };
    case 'forma-invalida':
    case 'variacao-invalida':
      return {
        situacao: falha,
        mensagem:
          'A configuração do envio de preço está inválida: nada foi enviado. Avise o suporte.',
      };
    case 'pulado':
      return { situacao: pulado, mensagem: MENSAGEM_PULO[r.motivo] };
    case 'descartado':
      return { situacao: falha, mensagem: MENSAGEM_DESCARTE[r.motivo] };
    case 'refletido':
      return {
        situacao: pulado,
        mensagem:
          tentativa === 0
            ? 'A loja já está com o preço do ERP: nada a enviar.'
            : 'A loja já mostra o preço do ERP: uma tentativa anterior pode ter enviado.',
      };
    case 'nao-baixado':
      return {
        situacao: pulado,
        mensagem: `Este envio não permite baixar preço${mudanca}. Nada foi enviado.`,
      };
    case 'variacao-suspeita':
      return {
        situacao: pulado,
        mensagem:
          (r.pct === null
            ? 'Mudança que o limite de segurança não consegue conferir'
            : `Queda de ${String(r.pct)} %, acima do limite de segurança`) +
          `${mudanca}. Nada foi enviado.`,
      };
    case 'nao-enviado':
      if (r.motivo === 'alvo-invalido')
        return { situacao: pulado, mensagem: MENSAGEM_ALVO_INVALIDO };
      return {
        situacao: pulado,
        mensagem:
          (r.motivo === 'valvula'
            ? 'Modo de teste, nada foi enviado'
            : 'Fora da lista de teste, nada foi enviado') +
          (precos === null ? '.' : `. Enviaria ${mudancaDePrecoLi(precos)}.`),
      };
    case 'escrito':
      return {
        situacao: enviado,
        mensagem:
          r.seguimento === 'nenhum'
            ? `Enviado e conferido na loja${mudanca}.`
            : `Enviado${mudanca}. ` +
              (r.seguimento === 'enfileirado'
                ? 'A loja ainda não confirmou o valor: uma nova conferência foi enfileirada.'
                : 'A loja ainda não confirmou o valor: confira na loja.'),
      };
    case 'escrito-lote':
      return { situacao: enviado, mensagem: `Enviado${mudanca}.` };
    case 'recusado':
      return {
        situacao: falha,
        mensagem: `A loja recusou o preço (status ${String(r.status)}): nada foi enviado.`,
      };
  }
}

/** The text of a send that ANSWERED. `tentativa` is the Cloud Tasks attempt, 0-based. */
export function textoDoResultadoPrecoLi(
  r: ResultadoPrecoLi,
  precos: PrecosComparadosLi | null,
  tentativa: number,
): TextoResultadoPrecoLi {
  const texto = textoDoDesfecho(r, precos, tentativa);
  return tentativa > 0 && precos === null
    ? { ...texto, mensagem: texto.mensagem + RESSALVA_TENTATIVA_ANTERIOR_LI }
    : texto;
}

/** The text of an attempt that THREW: the queue runs it again, unless this was the last one. */
export function textoDaFalhaPrecoLi(tentativa: number): TextoResultadoPrecoLi {
  return tentativa < TASK_MAX_ATTEMPTS - 1
    ? {
        situacao: tentando,
        mensagem: 'O envio não terminou: nova tentativa em cerca de 5 minutos.',
      }
    : {
        situacao: falha,
        mensagem:
          `Não foi possível concluir o envio em ${String(TASK_MAX_ATTEMPTS)} tentativas: ` +
          'confira o preço na loja antes de enviar de novo.',
      };
}
