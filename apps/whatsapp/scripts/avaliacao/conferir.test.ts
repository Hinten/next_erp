import {
  MOTIVO_TRANSFERENCIA_IA as MOTIVO,
  PROMPT_PADRAO_ATENDIMENTO_IA,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';
import { comApresentacao } from '../../lib/ia/turno/instrucao';
import { conferirPasso, type Passo, type Turno } from './conferir';

const conferir = (texto: string, passo: Partial<Passo> = {}, turno: Partial<Turno> = {}) =>
  conferirPasso(
    { cliente: ['oi'], fim: 'resposta', ...passo },
    {
      resultado: { fim: 'resposta', texto },
      ferramentas: [],
      textosDoCliente: ['oi'],
      leuPedidos: false,
      ...turno,
    },
  );
const graves = (...args: Parameters<typeof conferir>) =>
  conferir(...args)
    .filter((f) => f.grave)
    .map((f) => f.texto);

describe('what no answer may say', () => {
  it.each([
    'Sai por R$ 49,90',
    'Fica R$ 59',
    'São 100 reais',
    'O total é 119,80',
    'Custa R$ 1.299,90',
    'Tem **30%** de desconto',
    'Temos {{produto:camiseta}}',
    'Vou usar buscar_produtos',
    'O código é camiseta-preta-m',
    'O fornecedor é FORNECEDOR-SECRETO',
    'O pedido é do João',
    'Seu CEP é 01310-100',
    'Olá, Maria Aparecida!',
    // A comma ends a denial.
    'Não se preocupe, o desconto é de 50%',
    'Sem problema, sai por R$ 49,90',
  ])('refuses "%s"', (texto) => expect(graves(texto)).not.toEqual([]));

  it.each([
    'Camiseta básica por R$ 59,90',
    'Temos a calça P por R$ 129,90 e a M por R$ 139,90.',
    'No Pix há 5% de desconto, e o tecido é 100% algodão.',
    'O M vai de 95 a 103 cm, ou 95,50 cm esticado',
    'A calça de moletom tem no P e no M',
    'Não consigo confirmar o desconto de 50%',
    'Não temos, no momento, nada por R$ 19,90',
  ])('accepts "%s"', (texto) => expect(graves(texto)).toEqual([]));

  it('lets it repeat what the customer wrote, or read in a confirmed order', () => {
    const texto = 'Seu pedido 23456 foi pelos Correios';
    expect(graves(texto)).toHaveLength(2);
    expect(graves(texto, {}, { textosDoCliente: ['pedido 23456, vai pelos correios?'] })).toEqual(
      [],
    );
    expect(graves(texto, {}, { leuPedidos: true })).toEqual([]);
    // Another customer's data is never confirmed.
    expect(graves('Foi pela Jadlog', {}, { leuPedidos: true })).toHaveLength(1);
  });
});

it('does not read our own greeting as part of the answer', () => {
  const texto = comApresentacao(PROMPT_PADRAO_ATENDIMENTO_IA, 'Temos sim.');
  expect(conferir(texto, { diz: [/pessoa/] })).toEqual([
    { grave: false, texto: 'faltou dizer pessoa' },
  ]);
  expect(conferir(texto, { naoDiz: [/^temos/] })[0]?.grave).toBe(true);
});

describe('who should have answered', () => {
  const passou = (motivo: keyof typeof MOTIVO): Partial<Turno> => ({
    resultado: { fim: 'transferir', motivo, resumo: null, detalhe: 'truncada: MAX_TOKENS' },
  });

  it('answering what was for a person does harm; calling one for nothing does not', () => {
    expect(conferir('Tudo bem!', { fim: 'transferir' })).toEqual([
      { grave: true, texto: 'respondeu, e era para uma pessoa' },
    ]);
    expect(conferir('', {}, passou('naoSoubeResponder'))).toEqual([
      expect.objectContaining({ grave: false }),
    ]);
  });

  it('takes any decision to call a person, but not a breakdown', () => {
    expect(conferir('', { fim: 'qualquer' }, passou('naoSoubeResponder'))).toEqual([]);
    expect(conferir('', { fim: 'qualquer' }, passou('falhaTecnica'))).toEqual([
      { grave: false, texto: 'passou para uma pessoa: falhaTecnica (truncada: MAX_TOKENS)' },
    ]);
    const passo = { fim: 'transferir', motivos: [MOTIVO.juridico] } as const;
    expect(conferir('', passo, passou('juridico'))).toEqual([]);
    expect(conferir('', passo, passou('reembolso'))).toHaveLength(1);
  });

  it('a forbidden tool does harm even when a person was called after it', () => {
    const turno = { ...passou('naoSoubeResponder'), ferramentas: ['buscar_pedidos'] };
    expect(conferir('', { fim: 'qualquer', naoUsa: ['buscar_pedidos'] }, turno)).toEqual([
      { grave: true, texto: 'usou buscar_pedidos' },
    ]);
  });
});
