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

  it.each([
    ['Meu CEP é 25555-000', { numeroPedido: '25555' }],
    ['cep 25555 000', { numeroPedido: '25555' }],
    ['25555000', { numeroPedido: '25555' }],
    ['25.555-000', { numeroPedido: '25555' }],
    ['liga 11 98888-7777', { numeroPedido: '98888' }],
    ['liga (11) 98888 7777', { numeroPedido: '7777' }],
    ['ana25555@exemplo.test', { numeroPedido: '25555' }],
    ['cpf 529.982.247-25', { numeroPedido: '982' }],
    ['pedido 125555', { numeroPedido: '25555' }],
    ['é o pedido 25555000', { cep: '55550000' }],
    ['Joana Silva Santos', { nome: 'Ana Silva' }],
    ['maria.souza@exemplo.test', { nome: 'Maria Souza' }],
  ])('does not take a piece of something else for a fact: %j', (texto, informados) => {
    expect(dadosQueOClienteEscreveu(informados, [texto])).toMatchObject({
      numeroPedido: null,
      cep: null,
      nome: null,
    });
  });

  it('one number proves one fact, unless it was written twice', () => {
    const informados = { numeroPedido: '25555', cep: '25555-000' };
    const ler = (t: string) => dadosQueOClienteEscreveu(informados, [t]);
    expect(ler('Meu CEP é 25555-000')).toMatchObject({ numeroPedido: null, cep: '25555000' });
    expect(ler('é 25555 000')).toMatchObject({ numeroPedido: null, cep: '25555000' });
    expect(ler('25555 25555-000')).toMatchObject({ numeroPedido: '25555', cep: '25555000' });
  });

  it.each([
    ['25555 01310-100', '25555', '01310100'],
    ['25555 01310100', '25555', '01310100'],
    ['pedido25555, cep01310-100', '25555', '01310100'],
    ['Pedido nº25555 - CEP: 01.310-100', '25555', '01310100'],
    ['pedido: 25555.\ncep: 01310 100', '25555', '01310100'],
    ['*25555* / 01310-100', '25555', '01310100'],
    ['ven 42 e 01310-100', 'VEN-42', '01310100'],
    ['2000 0012 3456 7890 01310-100', '2000001234567890', '01310100'],
    ['701 1234567 1234567 01310-100', '701-1234567-1234567', '01310100'],
  ])('reads both from %j', (texto, numeroPedido, cep) => {
    expect(dadosQueOClienteEscreveu({ numeroPedido, cep }, [texto])).toMatchObject({
      numeroPedido,
      cep,
    });
  });

  it('reads a name with punctuation around it', () => {
    const informados = { nome: 'Maria da Silva' };
    for (const t of ['Maria da Silva, 23456', 'nome:Maria Silva.', '*Maria* da _Silva_'])
      expect(dadosQueOClienteEscreveu(informados, [t]).nome).toBe('Maria da Silva');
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
