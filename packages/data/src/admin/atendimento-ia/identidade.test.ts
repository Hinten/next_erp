import { describe, expect, it } from 'vitest';
import {
  dadosQueOClienteEscreveu,
  fatosQueConferem,
  formasDoNome,
  numeroDigitado,
  quantosFatos,
  type CadastroDoCandidato,
} from './identidade';

const cadastro: CadastroDoCandidato = {
  nome: 'MARIA DA SILVA SANTOS',
  email: 'Maria@Exemplo.test',
  numerosDePedido: ['23456', 'VEN-000042'],
  cepsDeEntrega: ['01310100'],
};
const conferir = (texto: string, dados: Parameters<typeof dadosQueOClienteEscreveu>[0] = {}) =>
  fatosQueConferem(dadosQueOClienteEscreveu(dados, [texto]), cadastro);

describe('fatosQueConferem', () => {
  it.each([
    ['23456', '23456'],
    ['pedido #23456', '#23456'],
    ['nº 23456', 'nº 23456'],
    ['ven 42', 'ven 42'],
    ['VEN42.', 'VEN42.'],
    ['nº VEN-42', 'nº VEN-42'],
    ['23.456', '23.456'],
    ['VEN-000042', 'ven-000042'],
  ])('finds the order in %j', (texto, numeroPedido) => {
    expect(conferir(texto, { numeroPedido })).toEqual(['numeroPedido']);
  });
  it.each([['2345'], ['123456'], ['23457'], ['VEN-420']])('is not order %j', (numeroPedido) => {
    expect(conferir(numeroPedido, { numeroPedido })).toEqual([]);
  });

  it('compares the CEP by its eight digits', () => {
    expect(conferir('é 01310-100', { cep: '01310-100' })).toEqual(['cep']);
    expect(conferir('é 01310-101', { cep: '01310-101' })).toEqual([]);
    expect(conferir('é 01310', { cep: '01310' })).toEqual([]);
  });

  it('compares the full name without accents, case and connectives', () => {
    const nome = (n: string) => conferir(`sou ${n}`, { nome: n });
    expect(nome('maria silva santos')).toEqual(['nome']);
    expect(nome('Mária da Silva Santos')).toEqual(['nome']);
    for (const n of ['Maria', 'Maria Santos', 'Mariana Silva Santos', 'Santos Silva Maria'])
      expect(nome(n)).toEqual([]);
    // The phone is not a fact, even where it is stored as the name.
    const fone = '+55 (11) 98888-7777';
    expect(
      fatosQueConferem(dadosQueOClienteEscreveu({ nome: fone }, [fone]), {
        ...cadastro,
        nome: fone,
      }),
    ).toEqual([]);
    // A record with one word proves nothing.
    const dados = dadosQueOClienteEscreveu({ nome: 'Maria' }, ['Maria']);
    expect(fatosQueConferem(dados, { ...cadastro, nome: 'Maria' })).toEqual([]);
  });

  it('reads the e-mail from the messages, the last one only', () => {
    expect(conferir('é maria@exemplo.test.')).toEqual(['email']);
    expect(conferir('maria@exemplo.test ou joao@exemplo.test')).toEqual([]);
    expect(conferir('maria@exemplo.test.br')).toEqual([]);
  });

  it('never matches what is missing on file', () => {
    const vazio = { nome: null, email: null, numerosDePedido: [null], cepsDeEntrega: [undefined] };
    const nada = dadosQueOClienteEscreveu({}, ['oi']);
    expect(fatosQueConferem(nada, vazio)).toEqual([]);
    expect(quantosFatos(nada)).toBe(0);
  });
});

describe('dadosQueOClienteEscreveu', () => {
  it('drops what the customer did not write in this session', () => {
    const informados = {
      numeroPedido: '23456',
      cep: '01310-100',
      nome: 'Maria da Silva Santos',
      telefone: '11 98888-7777',
    };
    expect(dadosQueOClienteEscreveu(informados, ['cadê meu pedido?'])).toEqual({
      numeroPedido: null,
      cep: null,
      nome: null,
      telefone: null,
      email: null,
      documentos: [],
    });
    expect(
      dadosQueOClienteEscreveu(informados, [
        'Maria da Silva Santos, 23456',
        'cep 01310100 fone (11) 98888-7777',
      ]),
    ).toMatchObject({ ...informados, cep: '01310100' });
  });

  it('joins a name sent in two messages, but never digits', () => {
    const textos = ['Maria', 'da Silva', '01310', '100'];
    expect(
      dadosQueOClienteEscreveu({ nome: 'Maria da Silva', cep: '01310100' }, textos),
    ).toMatchObject({ nome: 'Maria da Silva', cep: null });
  });

  it('finds a CPF and a CNPJ, with or without punctuation', () => {
    expect(
      dadosQueOClienteEscreveu({}, ['529.982.247-25', 'ou 11.222.333/0001-81']).documentos,
    ).toEqual(['52998224725', '11222333000181']);
  });
});

it.each([
  ['2000 0012 3456 7890', '2000001234567890'],
  ['70112345671234567', '701-1234567-1234567'],
  ['260101abcdef12', '260101ABCDEF12'],
])('writes the marketplace number %j as it is stored', (digitado, numero) => {
  expect(numeroDigitado(digitado)).toBe(numero);
});

it('looks a name up with and without one connective', () => {
  expect(formasDoNome('João Souza')).toContain('joao de souza');
  expect(formasDoNome('João de Souza')).toEqual(
    expect.arrayContaining(['joao de souza', 'joao souza']),
  );
  expect(formasDoNome('João')).toEqual([]);
  expect(formasDoNome('Ana Bela Clara Dias Elisa Faria Gomes Horta').length).toBe(30);
});

it('does not take the operação prefix of a number for the word "nº"', () => {
  expect(numeroDigitado('NF-000123')).toBe('NF-000123');
  expect(numeroDigitado('N-000123')).toBe('N-000123');
});
