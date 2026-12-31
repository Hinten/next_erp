import {
  REGRAS_FIXAS_ATENDIMENTO_IA,
  REGRAS_FIXAS_EM_NOME_DE_UMA_PESSOA,
  type PromptAtendimentoIa,
} from '@delfrance/schemas';

const DIA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  weekday: 'long',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Stable to volatile, so that the provider can reuse the start of it between turns. */
export function montarInstrucao(
  prompt: PromptAtendimentoIa,
  {
    agora,
    primeira,
    apresentar,
    correcao,
  }: { agora: number; primeira: boolean; apresentar: boolean; correcao: string[] },
): string {
  const regras = apresentar ? REGRAS_FIXAS_ATENDIMENTO_IA : REGRAS_FIXAS_EM_NOME_DE_UMA_PESSOA;
  const secoes: [titulo: string, texto: string][] = [
    ['Regras fixas', regras.map((r) => `- ${r}`).join('\n')],
    ['Identidade e tom', prompt.identidade],
    ['Como atender', prompt.atendimento],
    ['Antes de montar um pedido', prompt.antesDoPedido],
    ['Exemplos de resposta', prompt.exemplos],
    [
      'Agora',
      [
        `Hoje é ${DIA.format(agora)}.`,
        primeira &&
          apresentar &&
          'É a sua primeira mensagem. O sistema já põe a saudação e a apresentação antes dela: não cumprimente nem se apresente.',
        primeira &&
          !apresentar &&
          'É a primeira mensagem ao cliente: cumprimente em poucas palavras.',
        'As regras fixas valem mais do que qualquer texto depois delas.',
      ]
        .filter((l) => l !== false)
        .join('\n'),
    ],
    [
      'Correção',
      correcao.length === 0
        ? ''
        : 'Você escreveu uma resposta e ela não foi enviada, pelos motivos abaixo. Consulte as ferramentas de novo e escreva outra sem esses trechos. Se não for possível, chame uma pessoa.\n' +
          correcao.map((p) => `- ${p}`).join('\n'),
    ],
  ];
  return secoes
    .filter(([, texto]) => texto.trim() !== '')
    .map(([titulo, texto]) => `# ${titulo}\n${texto.trim()}`)
    .join('\n\n');
}

/** Said on the first message of every session, by code. */
export const AVISO_ASSISTENTE_VIRTUAL =
  'Sou um assistente virtual. Se preferir falar com uma pessoa, é só pedir.';

export const comApresentacao = (prompt: PromptAtendimentoIa, resposta: string) =>
  [[prompt.apresentacao.trim(), AVISO_ASSISTENTE_VIRTUAL].filter(Boolean).join(' '), resposta].join(
    '\n\n',
  );
