import { z } from 'zod';
import {
  MAX_POLITICAS_IA,
  promptAtendimentoIaSchema,
  type PoliticaAtendimentoIa,
  type PromptAtendimentoIa,
} from './configAtendimentoIa';
import { PROMPT_PADRAO_ATENDIMENTO_IA } from './atendimentoIaPrompt';

/**
 * `analise.json`: what the old-chats tool found (`tools/migrations`,
 * `2027-01-mineracao-chats`), and how the settings page turns it into a draft. Shared, so
 * the page reads exactly what the tool writes.
 */

const INTENCOES = [
  'duvidaProduto',
  'medidas',
  'preco',
  'orcamento',
  'disponibilidade',
  'frete',
  'statusPedido',
  'trocaDevolucao',
  'pagamento',
  'reclamacao',
  'outro',
] as const;
export const ROTULO_INTENCAO_DE_CHAT: Record<(typeof INTENCOES)[number], string> = {
  duvidaProduto: 'Dúvida sobre produto',
  medidas: 'Medidas e tamanhos',
  preco: 'Preço',
  orcamento: 'Orçamento',
  disponibilidade: 'Disponibilidade',
  frete: 'Frete e entrega',
  statusPedido: 'Situação do pedido',
  trocaDevolucao: 'Troca e devolução',
  pagamento: 'Pagamento',
  reclamacao: 'Reclamação',
  outro: 'Outros assuntos',
};
export const intencaoDeChatSchema = z.enum(INTENCOES).meta({ labels: ROTULO_INTENCAO_DE_CHAT });
export type IntencaoDeChat = z.infer<typeof intencaoDeChatSchema>;

const contagem = z.number().int().nonnegative();

/** Sentences of many customers that say the same thing. */
export const grupoDeChatSchema = z.object({
  nome: z.string().min(1),
  descricao: z.string(),
  pessoas: contagem,
  /** How many of them in the last 12 months. 0 in a sampled section proves nothing. */
  pessoasRecentes: contagem,
});
export type GrupoDeChat = z.infer<typeof grupoDeChatSchema>;

/** One heading of the draft. */
export const secaoDeChatSchema = z.object({
  grupos: z.array(grupoDeChatSchema),
  /** Sentences grouped, out of `total`: below it, the counts are of a sample. */
  frases: contagem,
  total: contagem,
  /** The model's answer was unusable: missing is not the same as "nothing found". */
  falhou: z.boolean(),
});
export type SecaoDeChat = z.infer<typeof secaoDeChatSchema>;

export const playbookDeChatSchema = z.object({
  intencao: intencaoDeChatSchema,
  gatilho: z.string(),
  coletar: z.array(z.string()),
  passos: z.array(z.string()),
  nunca: z.array(z.string()),
  transferir: z.array(z.string()),
  exemplos: z.array(z.object({ cliente: z.string().min(1), resposta: z.string().min(1) })),
});
export type PlaybookDeChat = z.infer<typeof playbookDeChatSchema>;

export const analiseDeChatsSchema = z.object({
  versao: z.literal(1),
  geradoEm: z.string(),
  modelo: z.string(),
  sessoes: contagem,
  falhas: contagem,
  intencoes: z.array(
    z.object({
      intencao: intencaoDeChatSchema,
      sessoes: contagem,
      pessoas: contagem,
      resolvidas: contagem,
    }),
  ),
  playbooks: z.array(playbookDeChatSchema),
  /** Subjects with enough good visits whose playbook came back unusable. */
  playbooksQueFalharam: z.array(intencaoDeChatSchema),
  perguntas: secaoDeChatSchema,
  objecoes: secaoDeChatSchema,
  politicas: secaoDeChatSchema,
  motivosDevolucao: secaoDeChatSchema,
  motivosTransferencia: secaoDeChatSchema,
});
export type AnaliseDeChats = z.infer<typeof analiseDeChatsSchema>;

/**
 * The blanks of a text: the tool writes `[VALOR]`, `[PRAZO]` or `[CLIENTE]` where a chat
 * had a price, a deadline or a name. A person has to fill each one before a customer can
 * read the text.
 */
export const lacunasDoTexto = (texto: string): string[] => [
  ...new Set(texto.match(/\[[A-Z]+\]/g) ?? []),
];

export const lacunasDaPolitica = (p: Pick<PoliticaAtendimentoIa, 'titulo' | 'texto'>) =>
  lacunasDoTexto(`${p.titulo}\n${p.texto}`);
export const lacunasDoPrompt = (prompt: PromptAtendimentoIa): string[] =>
  lacunasDoTexto(Object.values(prompt).join('\n'));

const lista = (titulo: string, itens: readonly string[], numerada = false) =>
  itens.length === 0
    ? []
    : [`${titulo}:`, ...itens.map((t, i) => (numerada ? `${i + 1}. ${t}` : `- ${t}`))];

const roteiro = (p: PlaybookDeChat): string =>
  [
    `Assunto: ${ROTULO_INTENCAO_DE_CHAT[p.intencao]}`,
    ...(p.gatilho.trim() === '' ? [] : [`Quando: ${p.gatilho}`]),
    ...lista('Pergunte antes', p.coletar),
    ...lista('Passos', p.passos, true),
    ...lista('Nunca', p.nunca),
    ...lista('Chame uma pessoa', p.transferir),
  ].join('\n');

/** Whole blocks only, up to the size of the field: half a playbook is a wrong playbook. */
function juntar<T>(inicio: string[], itens: readonly T[], texto: (t: T) => string, max: number) {
  const dentro = [...inicio];
  const fora: T[] = [];
  for (const item of itens) {
    const comEste = [...dentro, texto(item)];
    if (comEste.join('\n\n').length <= max) dentro.push(texto(item));
    else fora.push(item);
  }
  return { texto: dentro.join('\n\n'), fora };
}

const MAX = (campo: 'atendimento' | 'exemplos') =>
  promptAtendimentoIaSchema.shape[campo].unwrap().maxLength!;

export interface RascunhoDaAnalise {
  prompt: PromptAtendimentoIa;
  /** The ones already there, then the suggested, all off until a person fills them in. */
  politicas: PoliticaAtendimentoIa[];
  politicasNovas: number;
  /** New ones that did not fit the page's limit. */
  politicasFora: number;
  /** Subjects that did not fit in "Como atender", so a person can add what matters. */
  roteirosFora: IntencaoDeChat[];
  exemplosFora: number;
}

/**
 * The draft an analysis suggests. It replaces "Como atender" and the examples, keeps the
 * other boxes, and only adds policies. Importing the same file twice changes nothing.
 */
export function rascunhoDaAnalise(
  analise: AnaliseDeChats,
  atual: { prompt: PromptAtendimentoIa; politicas: readonly PoliticaAtendimentoIa[] },
  novoId: () => string,
): RascunhoDaAnalise {
  const frequencia = (i: IntencaoDeChat) =>
    analise.intencoes.find((x) => x.intencao === i)?.pessoas ?? 0;
  const playbooks = [...analise.playbooks].sort(
    (a, b) => frequencia(b.intencao) - frequencia(a.intencao),
  );
  const atendimento = juntar(
    [PROMPT_PADRAO_ATENDIMENTO_IA.atendimento],
    playbooks,
    roteiro,
    MAX('atendimento'),
  );
  // One of each subject first: with little room, better one of every kind.
  const exemplos = [0, 1, 2].flatMap((n) => playbooks.flatMap((p) => p.exemplos[n] ?? []));
  const respostas = juntar(
    exemplos.length === 0 ? [atual.prompt.exemplos] : [],
    exemplos,
    (e) => `Cliente: ${e.cliente}\nVocê: ${e.resposta}`,
    MAX('exemplos'),
  );

  const titulos = new Set(atual.politicas.map((p) => p.titulo));
  const sugeridas = analise.politicas.grupos
    .map((g) => ({ titulo: g.nome.slice(0, 120), texto: g.descricao.slice(0, 4_000) }))
    .filter((g) => !titulos.has(g.titulo) && titulos.add(g.titulo));
  const novas = sugeridas
    .slice(0, Math.max(0, MAX_POLITICAS_IA - atual.politicas.length))
    .map((g) => ({ id: novoId(), ...g, ativa: false }));

  return {
    prompt: {
      ...atual.prompt,
      // Nothing to put in: what the store wrote stays.
      atendimento:
        atendimento.fora.length === playbooks.length ? atual.prompt.atendimento : atendimento.texto,
      exemplos: respostas.texto,
    },
    politicas: [...atual.politicas, ...novas],
    politicasNovas: novas.length,
    politicasFora: sugeridas.length - novas.length,
    roteirosFora: atendimento.fora.map((p) => p.intencao),
    exemplosFora: respostas.fora.length,
  };
}
