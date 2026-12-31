/** When a person has to continue: what code decides alone, and the tool the model has. */
import { z } from 'zod';
import { normalizeLoose } from '@delfrance/ai';
import { ferramentaIa } from '@delfrance/ai/admin';
import {
  MOTIVO_TRANSFERENCIA_IA as MOTIVO,
  resumoSessaoIaSchema,
  type MotivoTransferenciaIa,
} from '@delfrance/schemas';

const PESSOA =
  '(?:atendentes?|humanos?|ser humano|pessoas?(?: (?:de verdade|real))?|alguem|gerente|vendedora?|responsavel)';

/**
 * Subjects that never wait for the model's opinion. Read on folded text. Each one names
 * the situation, not a word of it: a shop sells "jaleco de médico" and "tecido antialérgico".
 */
const ASSUNTOS: ReadonlyArray<readonly [MotivoTransferenciaIa, string]> = [
  [
    MOTIVO.pediuPessoa,
    `(?:fal(?:ar|o)|conversar)(?: direto)? com (?:um |uma |o |a |algum |alguma )?${PESSOA}` +
      `|(?:quero|queria|preciso(?: de)?|cham[ae]r?|me pass[ae]|pass[ae] pr[ao]|transf[ei]r[aei]r?)(?: (?:para|pra))?(?: (?:um|uma|o|a))? (?:atendente|humano|ser humano|atendimento humano|gerente|vendedora?)` +
      `|atendimento humano|atendid[oa] por (?:um |uma )?${PESSOA}|(?:quero|prefiro|me passa (?:pra|para)) uma pessoa(?=\\W*$)|^\\W*${PESSOA}\\W*(?:(?:por favor|pfv?r?|pf|pls)\\W*)?$`,
  ],
  [
    MOTIVO.reembolso,
    'reembols\\p{L}*|quero (?:o )?meu dinheiro|estorn(?:o|ar|em|ado)|dinheiro de volta|devolv\\p{L}+ (?:o |meu )*(?:dinheiro|valor)|devolucao do (?:dinheiro|valor)',
  ],
  [
    MOTIVO.juridico,
    'procon|(?:meu |minha |com (?:um |uma )?|acionar (?:um |uma )?|procurar (?:um |uma )?)advogad[oa]|(?:vou|irei) (?:processar(?=\\W*$)|abrir (?:um )?processo)|process(?:ar|o) (?:voces|vcs|a loja|a empresa|judicial)|na justica|juizado|reclame ?aqui|consumidor\\.gov|danos morais|boletim de ocorrencia|delegacia',
  ],
  [
    MOTIVO.contestacaoPagamento,
    'cobranca (?:indevida|errada|duplicada|em duplicidade)|cobr\\p{L}+ (?:(?:duas|2|tres|3) vezes|[23]x|em dobro)|nao reconheco (?:essa|esta|a|o|esse) (?:compra|cobranca|pagamento|valor)|contest(?:ar|ei|acao)|chargeback|paguei (?:duas|2) vezes|pagamento em duplicidade',
  ],
  [
    MOTIVO.dadosPessoais,
    'lgpd|(?:apag|exclu|delet|remov)\\p{L}* (?:todos )?(?:os )?(?:meus )?dados|(?:que|quais) dados (?:voces )?(?:tem|guardam)',
  ],
  [
    MOTIVO.saudeOuSeguranca,
    '(?:tive|teve|deu|causou|fiquei com|ficou com|estou com|esta com) (?:um |uma )?(?:alergia|reacao|irritacao|coceira|queimadura|ferida)' +
      '|(?:me |se )(?:machuc|machuqu|feri|cort|queim)(?:ei|ou|u)?|pass(?:ei|ou) mal|suicid\\p{L}*|me matar',
  ],
  [
    MOTIVO.menorDeIdade,
    'sou (?:de )?menor(?: de idade)?(?! (?:do )?que)|(?:eu )?tenho (?:[5-9]|1[0-7]) anos(?! (?:de|na|no)(?!\\p{L}))',
  ],
  [MOTIVO.suspeitaDeFraude, 'golpe|golpistas?|fraude|clon(?:ad[oa]|aram)|hacke(?:ad[oa]|aram)'],
];
const EXPRESSOES = ASSUNTOS.map(
  ([motivo, fonte]) => [motivo, new RegExp(`(?<!\\p{L})(?:${fonte})(?!\\p{L})`, 'mu')] as const,
);

const palavras = (v: string) => (normalizeLoose(v).match(/[\p{L}\d]+/gu) ?? []).join(' ');

/** Why a person must take over, from what the customer just wrote. Null = the AI may go on. */
export function motivoPelaMensagem(
  mensagens: readonly string[],
  palavrasParaHumano: readonly string[],
): MotivoTransferenciaIa | null {
  for (const mensagem of mensagens) {
    const texto = normalizeLoose(mensagem).replace(/[^\S\n]+/g, ' ');
    const achado = EXPRESSOES.find(([, re]) => re.test(texto));
    if (achado) return achado[0];
    // Whole words: "troca" does not call for "trocar", which the shop may add too.
    const ditas = ` ${palavras(mensagem)} `;
    if (palavrasParaHumano.some((p) => palavras(p) !== '' && ditas.includes(` ${palavras(p)} `)))
      return MOTIVO.pediuPessoa;
  }
  return null;
}

/** What only code can know. */
const MOTIVOS_DO_MODELO = [
  MOTIVO.pediuPessoa,
  MOTIVO.reembolso,
  MOTIVO.juridico,
  MOTIVO.contestacaoPagamento,
  MOTIVO.dadosPessoais,
  MOTIVO.saudeOuSeguranca,
  MOTIVO.menorDeIdade,
  MOTIVO.suspeitaDeFraude,
  MOTIVO.naoSoubeResponder,
] as const;

export const TRANSFERIR = 'transferir_para_humano';
const pedidoDeTransferencia = z.object({
  motivo: z.enum(MOTIVOS_DO_MODELO),
  ...resumoSessaoIaSchema.shape,
});

/** Ends the turn: the text that tells the customer comes from code. */
export const transferirParaHumano = ferramentaIa({
  descricao:
    'Passa a conversa para uma pessoa da equipe e encerra a sua resposta. Em "intencao", diga em uma frase o que o cliente quer; em "pendencia", o que falta responder. Não ponha dados pessoais.',
  schema: pedidoDeTransferencia,
  encerra: true,
  executar: async (args) => args,
});
export const lerTransferencia = (saida: unknown) => {
  const { motivo, ...resumo } = pedidoDeTransferencia.parse(saida);
  return { motivo, resumo };
};
