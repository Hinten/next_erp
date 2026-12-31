import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { abertura, lerAberturas, relatorioDeConversas } from './conversas';

type Lado = 'cliente' | 'atendente' | 'automatica' | 'indefinido';
const sessao = (...turnos: [Lado, string][]) => ({
  sessao: 's1',
  turnos: turnos.map(([lado, texto]) => ({ lado, texto })),
});

describe('abertura', () => {
  it('keeps what came before the first person, and that person’s whole answer', () => {
    const lida = abertura(
      sessao(
        ['cliente', 'oi'],
        ['automatica', 'Olá! Já vamos atender.'],
        ['cliente', 'tem caneca?'],
        ['atendente', 'tem sim'],
        ['atendente', 'qual cor?'],
        ['cliente', 'branca'],
        ['atendente', 'ok'],
      ),
    );
    expect(lida).toEqual({
      sessao: 's1',
      mensagens: [
        { de: 'cliente', texto: 'oi' },
        { de: 'cliente', texto: 'tem caneca?' },
      ],
      humano: 'tem sim\nqual cor?',
    });
  });

  it.each([
    ['a person spoke first', sessao(['atendente', 'oi'], ['cliente', 'oi'])],
    ['nobody answered', sessao(['cliente', 'oi'])],
    ['it opens with audio', sessao(['cliente', '[AUDIO]'], ['atendente', 'oi'])],
    ['WhatsApp hid the message', sessao(['cliente', '[INDISPONIVEL]'], ['atendente', 'oi'])],
    ['nobody knows who answered', sessao(['cliente', 'oi'], ['indefinido', 'oi'])],
  ])('is null when %s', (_, s) => expect(abertura(s)).toBeNull());

  it.each([
    ['[IMAGEM] tem dessa?', '[foto]\ntem dessa?'],
    ['[FIGURINHA]', '[figurinha]'],
    // Written by the masker, not by the export: it stays as the model knows it.
    ['[TELEFONE] é o meu', '[TELEFONE] é o meu'],
    ['tem [IMAGEM]?', 'tem [IMAGEM]?'],
  ])('gives "%s" to the model as in a live chat', (texto, esperado) => {
    const lida = abertura(sessao(['cliente', texto], ['atendente', 'oi']));
    expect(lida?.mensagens).toEqual([{ de: 'cliente', texto: esperado }]);
  });
});

it('reads a sample of the whole file', () => {
  const arquivo = join(mkdtempSync(join(tmpdir(), 'avaliacao-')), 'sessoes-teste.jsonl');
  const linhas = Array.from({ length: 10 }, (_, i) =>
    JSON.stringify({ ...sessao(['cliente', 'oi'], ['atendente', 'olá']), sessao: `s${i}` }),
  );
  writeFileSync(arquivo, `${linhas.join('\n')}\n`);
  expect(lerAberturas(arquivo, 5).map((a) => a.sessao)).toEqual(['s0', 's2', 's4', 's6', 's8']);
  expect(lerAberturas(arquivo, 50)).toHaveLength(10);
});

it('shows both answers, and what failed', () => {
  const a = {
    sessao: 's1',
    mensagens: [{ de: 'cliente' as const, texto: 'oi' }],
    humano: 'Olá\n# x',
  };
  const texto = relatorioDeConversas([{ ...a, ia: { erro: 'caiu' } }], {
    geradoEm: 'x',
    prompt: 'padrao',
    previstas: 2,
  });
  expect(texto).toContain('> Olá\n> # x');
  expect(texto).toContain('> Sem resposta: caiu');
  expect(texto).toContain('1 sem resposta do Google');
  expect(texto).toContain('Interrompida: 1 de 2');
});
