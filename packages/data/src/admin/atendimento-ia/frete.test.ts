import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_FRETE } from '@delfrance/schemas';
import {
  CotacaoIndisponivelError,
  ferramentaDeFrete,
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type ContextoDoFrete,
  type CotacaoDeTransportadora,
} from '.';
import { banco, type Doc } from '../../testing/bancoDeTeste';

const CEP = '01310-100';
const caixa = { alturaCm: 4, larguraCm: 20, profundidadeCm: 25 };
const faixa = (cepInicial: string, cepFinal: string, valor: number, prazo: number) => ({
  cepInicial,
  cepFinal,
  custo: 1.11,
  valor,
  prazo,
});
const documentos = (): Record<string, Doc> => ({
  'produtos/caneca': { nome: 'Caneca', pesoBrutoKg: 0.4, ...caixa },
  'produtos/cam': { nome: 'Camiseta', pesoBrutoKg: 0.2, ...caixa },
  'produtos/cam-p': {
    nome: 'Camiseta P',
    paiId: 'cam',
    variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/p'],
  },
  'produtos/cam-m': {
    nome: 'Camiseta M',
    paiId: 'cam',
    variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/m'],
  },
  'produtos/oculto': { nome: 'Oculto', ocultarDaIa: true, pesoBrutoKg: 1, ...caixa },
  'produtos/sem-peso': { nome: 'Sem peso', ...caixa },
  'int_frete/me': {
    tipo: INTEGRACAO_FRETE.melhorEnvios,
    nome: 'Conta interna',
    ativo: true,
    enderecoDeOrigem: { cep: '04001000' },
  },
  'int_frete/moto': {
    tipo: INTEGRACAO_FRETE.motoboy,
    nome: 'Motoboy',
    ativo: true,
    prazoExtra: 1,
    faixaCep: [faixa('01000000', '01999999', 15, 1), faixa('02000000', '02999999', 30, 2)],
  },
  'int_frete/loja': {
    tipo: INTEGRACAO_FRETE.retiradaNaLoja,
    nome: 'Retirada na loja',
    ativo: true,
  },
});
const servico = (nome: string, preco: number, prazoDiasUteis: number | null) => ({
  nome,
  preco,
  prazoDiasUteis,
});

function montar(
  integracoes: string[],
  cotacoes: CotacaoDeTransportadora[] = [],
  { docs = documentos(), textos = [`meu cep é ${CEP}`] } = {},
) {
  const cotar = vi.fn(async () => cotacoes);
  const ctx: ContextoDoFrete = {
    db: banco(docs).db,
    integracoes,
    textosDoCliente: textos,
    memoria: novaMemoriaDoTurno(),
    cotar,
  };
  const usar = (args: Doc = {}) => {
    const f = ferramentaDeFrete(ctx).cotar_frete!;
    return f.executar(
      f.schema.parse({ cep: CEP, itens: [{ produtoId: 'caneca', quantidade: 2 }], ...args }),
    );
  };
  return { ctx, usar, cotar };
}

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

it('is not offered while the store chose no integration', () => {
  expect(ferramentaDeFrete(montar([]).ctx)).toEqual({});
});

it('puts carriers, motoboy and pickup together, and remembers each one', async () => {
  const { usar, ctx, cotar } = montar(['me', 'moto', 'loja'], [servico('PAC', 12.345, 8)]);
  const r = await usar();
  expect(r).toEqual({
    opcoes: [
      { opcao: 'f1', tipo: 'entrega', nome: 'PAC', preco: 12.35, prazoDiasUteis: 8 },
      // One day of the band and one more of the integration. Its cost is nobody's business.
      { opcao: 'f2', tipo: 'entrega', nome: 'Motoboy', preco: 15, prazoDiasUteis: 2 },
      { opcao: 'f3', tipo: 'retirada', nome: 'Retirada na loja', preco: 0, prazoDiasUteis: null },
    ],
  });
  expect(cotar).toHaveBeenCalledWith({
    intFreteId: 'me',
    de: '04001000',
    para: '01310100',
    volume: expect.objectContaining({ pesoBruto: 0.8 }) as unknown,
  });
  expect(ctx.memoria.fretes.get('f2')).toEqual({
    tipo: 'entrega',
    nome: 'Motoboy',
    preco: 15,
    prazoDiasUteis: 2,
  });
});

it('drops what is slower and not cheaper, and keeps what trades one for the other', async () => {
  const { usar } = montar(
    ['me'],
    [
      servico('Rápido', 40, 2),
      servico('Pior', 25, 9),
      servico('Barato', 20, 8),
      servico('Igual', 20, 8),
      servico('Sem prazo', 22, null),
      servico('De graça?', 0, 1),
    ],
  );
  const { opcoes } = (await usar()) as { opcoes: { nome: string }[] };
  expect(opcoes.map((o) => o.nome)).toEqual(['Barato', 'Rápido']);
});

it('never reuses the number of an option', async () => {
  const { usar, ctx } = montar(['me'], [servico('PAC', 20, 8)]);
  await usar();
  await usar({ itens: [{ produtoId: 'caneca', quantidade: 5 }] });
  expect([...ctx.memoria.fretes.keys()]).toEqual(['f1', 'f2']);
});

describe('the CEP', () => {
  it.each(['01310100', '01310 100', 'cep: 01.310-100, obrigada', 'é 01310-\n100'])(
    'accepts what the customer wrote: %s',
    async (texto) => {
      const { usar } = montar(['loja'], [], { textos: [texto] });
      expect(await usar()).toHaveProperty('opcoes');
    },
  );

  it.each(['meu cep é 01310-101', '1013101000', 'pedido 01310 e outro 100', 'não sei o cep'])(
    'refuses one the customer did not write: %s',
    async (texto) => {
      const { usar, cotar } = montar(['me', 'loja'], [], { textos: [texto] });
      await expect(usar()).rejects.toThrow(RecusaAtendenteError);
      expect(cotar).not.toHaveBeenCalled();
    },
  );

  it('refuses a short one in the arguments', () => {
    expect(() => montar(['loja']).usar({ cep: '1310100' })).toThrow('8 números');
  });
});

describe('the items', () => {
  it('asks for the variation, and weighs it by its parent', async () => {
    const { usar, cotar } = montar(['me'], [servico('PAC', 20, 8)]);
    await expect(usar({ itens: [{ produtoId: 'cam', quantidade: 1 }] })).rejects.toThrow(
      'variações',
    );
    await usar({ itens: [{ produtoId: 'cam-m', quantidade: 1 }] });
    expect(cotar).toHaveBeenCalledWith(
      expect.objectContaining({ volume: expect.objectContaining({ pesoBruto: 0.2 }) as unknown }),
    );
  });

  it('refuses a hidden product', async () => {
    const { usar } = montar(['loja']);
    await expect(usar({ itens: [{ produtoId: 'oculto', quantidade: 1 }] })).rejects.toThrow(
      RecusaAtendenteError,
    );
  });

  it('does not guess the weight for a carrier, and still offers the rest', async () => {
    const { usar, cotar } = montar(['me', 'moto']);
    const r = await usar({ itens: [{ produtoId: 'sem-peso', quantidade: 1 }] });
    expect(cotar).not.toHaveBeenCalled();
    expect(r).toMatchObject({
      opcoes: [{ nome: 'Motoboy' }],
      aviso: expect.stringContaining('falta peso') as unknown,
    });
  });
});

describe('when something is missing', () => {
  it('keeps the other options when the carriers do not answer', async () => {
    const { usar, cotar } = montar(['me', 'loja']);
    cotar.mockRejectedValue(new CotacaoIndisponivelError('504'));
    expect(await usar()).toMatchObject({
      opcoes: [{ opcao: 'f1', tipo: 'retirada' }],
      aviso: expect.stringContaining('não respondeu') as unknown,
    });
  });

  it('does not hide a bug of ours', async () => {
    const { usar, cotar } = montar(['me']);
    cotar.mockRejectedValue(new TypeError('x'));
    await expect(usar()).rejects.toThrow(TypeError);
  });

  it('says there is no delivery outside every band', async () => {
    const { usar } = montar(['moto'], [], { textos: ['90000-000'] });
    await expect(usar({ cep: '90000-000' })).rejects.toThrow('Não há opção de entrega');
  });

  it.each([
    ['inactive', { ativo: false }],
    ['of a kind it cannot price', { tipo: INTEGRACAO_FRETE.outros }],
    ['broken', { tipo: 7 }],
  ])('leaves out an integration that is %s', async (_, patch) => {
    const docs = documentos();
    docs['int_frete/moto'] = { ...docs['int_frete/moto'], ...patch };
    const { usar } = montar(['moto', 'sumiu', 'loja'], [], { docs });
    expect(await usar()).toMatchObject({ opcoes: [{ nome: 'Retirada na loja' }] });
  });
});
