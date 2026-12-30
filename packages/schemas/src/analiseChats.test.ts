import { describe, expect, it } from 'vitest';
import {
  analiseDeChatsSchema,
  lacunasDaPolitica,
  lacunasDoPrompt,
  lacunasDoTexto,
  rascunhoDaAnalise,
  type AnaliseDeChats,
  type PlaybookDeChat,
} from './analiseChats';
import { PROMPT_PADRAO_ATENDIMENTO_IA as PADRAO } from './atendimentoIaPrompt';
import { politicaAtendimentoIaSchema, promptAtendimentoIaSchema } from './configAtendimentoIa';

const secao = (...nomes: string[]) => ({
  grupos: nomes.map((nome) => ({ nome, descricao: `${nome}!`, pessoas: 9, pessoasRecentes: 4 })),
  frases: 1,
  total: 1,
  falhou: false,
});
const playbook = (extra: Partial<PlaybookDeChat> = {}): PlaybookDeChat => ({
  intencao: 'preco',
  gatilho: 'Pergunta o preço',
  coletar: ['Qual tamanho?'],
  passos: ['Buscar o produto', 'Mostrar opções'],
  nunca: [],
  transferir: ['Atacado'],
  exemplos: [{ cliente: 'quanto é?', resposta: 'Vou ver!' }],
  ...extra,
});
const analise = (extra: Partial<AnaliseDeChats> = {}): AnaliseDeChats => ({
  versao: 1,
  geradoEm: '2027-01-10T00:00:00Z',
  modelo: 'm',
  sessoes: 10,
  falhas: 0,
  intencoes: [
    { intencao: 'medidas', sessoes: 9, pessoas: 9, resolvidas: 1 },
    { intencao: 'preco', sessoes: 5, pessoas: 5, resolvidas: 1 },
  ],
  playbooks: [playbook()],
  playbooksQueFalharam: [],
  perguntas: secao(),
  objecoes: secao(),
  politicas: secao('Troca', 'Entrega'),
  motivosDevolucao: secao(),
  motivosTransferencia: secao(),
  ...extra,
});
let proximo = 0;
const montar = (a: AnaliseDeChats, prompt = PADRAO, politicas: { titulo: string }[] = []) =>
  rascunhoDaAnalise(
    a,
    {
      prompt,
      politicas: politicas.map((p, i) =>
        politicaAtendimentoIaSchema.parse({ id: `a${i}`, texto: 'minha', ativa: true, ...p }),
      ),
    },
    () => `n${proximo++}`,
  );

describe('rascunhoDaAnalise', () => {
  it('writes each playbook out, the most common subject first', () => {
    const { prompt } = montar(
      analise({ playbooks: [playbook(), playbook({ intencao: 'medidas', gatilho: ' ' })] }),
    );
    const [, medidas, preco] = prompt.atendimento.split('\n\n');
    expect(medidas).toMatch(/^Assunto: Medidas e tamanhos\nPergunte antes:/);
    expect(preco).toBe(
      'Assunto: Preço\nQuando: Pergunta o preço\nPergunte antes:\n- Qual tamanho?\nPassos:\n1. Buscar o produto\n2. Mostrar opções\nChame uma pessoa:\n- Atacado',
    );
    expect(prompt.atendimento.startsWith(PADRAO.atendimento)).toBe(true);
    expect(prompt.exemplos).toBe(
      'Cliente: quanto é?\nVocê: Vou ver!\n\nCliente: quanto é?\nVocê: Vou ver!',
    );
  });

  it('keeps the other boxes, and the examples when there are none', () => {
    const meu = { ...PADRAO, identidade: 'eu', apresentacao: 'oi', exemplos: 'meus' };
    const { prompt } = montar(analise({ playbooks: [playbook({ exemplos: [] })] }), meu);
    expect(prompt).toMatchObject({ identidade: 'eu', apresentacao: 'oi', exemplos: 'meus' });
    // Few good chats: the tool writes no playbook, and the store keeps its own text.
    expect(montar(analise({ playbooks: [] }), meu).prompt).toEqual(meu);
  });

  it('never cuts a playbook: one too long stays out by name, the next one enters', () => {
    const enorme = playbook({ intencao: 'medidas', passos: ['x'.repeat(12_000)] });
    const r = montar(analise({ playbooks: [enorme, playbook()] }));
    expect(r.roteirosFora).toEqual(['medidas']);
    expect(r.prompt.atendimento).toContain('Assunto: Preço');
    expect(promptAtendimentoIaSchema.safeParse(r.prompt).success).toBe(true);
    const longos = Array.from({ length: 3 }, () => ({ cliente: 'a', resposta: 'b'.repeat(7_000) }));
    expect(montar(analise({ playbooks: [playbook({ exemplos: longos })] })).exemplosFora).toBe(2);
  });

  it('only adds policies, switched off, and none twice', () => {
    const r = montar(analise({ politicas: secao('Troca', 'Entrega', 'Entrega') }), PADRAO, [
      { titulo: 'Troca' },
    ]);
    expect(r.politicas.map((p) => [p.titulo, p.texto, p.ativa])).toEqual([
      ['Troca', 'minha', true],
      ['Entrega', 'Entrega!', false],
    ]);
    expect(r.politicasNovas).toBe(1);
    const muitas = secao(...Array.from({ length: 60 }, (_, i) => `p${i}`));
    expect(montar(analise({ politicas: muitas }))).toMatchObject({
      politicasNovas: 40,
      politicasFora: 20,
    });
  });
});

it('finds the blanks the tool leaves, and nothing a person writes in brackets', () => {
  expect(lacunasDoTexto('Em [PRAZO], por [VALOR] ou [VALOR]')).toEqual(['[PRAZO]', '[VALOR]']);
  expect(lacunasDoTexto('tamanhos [P, M] e [38/40] (GG) [opcional]')).toEqual([]);
  expect(lacunasDaPolitica({ titulo: 'Troca em [PRAZO]', texto: 'Com etiqueta.' })).toEqual([
    '[PRAZO]',
  ]);
  expect(lacunasDoPrompt({ ...PADRAO, exemplos: 'Olá [CLIENTE]' })).toEqual(['[CLIENTE]']);
  expect(lacunasDoPrompt(PADRAO)).toEqual([]);
});

it('reads back what it writes, and refuses another file', () => {
  expect(analiseDeChatsSchema.parse(JSON.parse(JSON.stringify(analise())))).toEqual(analise());
  expect(analiseDeChatsSchema.safeParse({ versao: 2 }).success).toBe(false);
});
