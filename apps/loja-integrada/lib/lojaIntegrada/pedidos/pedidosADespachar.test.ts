/**
 * The pure half of "pedidos a despachar": the classifier (and how far its
 * exact match reaches), the row readers, the plan input, the tally and the
 * conta selection. Synthetic rows and ids only; the last block replays the
 * committed (sanitized) search captures through the row readers, asserting
 * booleans and counts only, never a body value.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type PedidoBuscaLinhaLi,
  liEnvelopeSchema,
  liPedidoBuscaLinhaSchema,
} from '@delfrance/integrations-loja-integrada';
import { CODIGOS_LI_PAGO, codigoSituacaoLiSchema } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { DIRETORIO_WIRE_LI, lerFixtureLi, listarArquivosDoCorpusLi } from '../fixtures/wireCorpus';
import { idPedidoLi } from './orderIdsLi';
import {
  CODIGOS_A_DESPACHAR_LI,
  MOTIVO_NUMERO_INVALIDO_LI,
  MOTIVO_SITUACAO_DESCONHECIDA_LI,
  USO_PEDIDOS_A_DESPACHAR_LI,
  classificarPedidoLi,
  codigoDaLinhaLi,
  desfechoDoResultadoLi,
  dicaDoErroDeContaLi,
  numeroDaLinhaLi,
  pedidoDoProvedorLi,
  selecionarContasLi,
} from './pedidosADespachar';

const linha = (numero: number, situacao?: unknown): PedidoBuscaLinhaLi =>
  situacao === undefined ? { numero } : { numero, situacao };

describe('classificarPedidoLi', () => {
  it.each(['pedido_pago', 'faturado', 'em_producao', 'pedido_em_separacao'])(
    '%s is paid and not shipped yet: dispatch it',
    (codigo) => {
      expect(classificarPedidoLi(codigo)).toEqual({ despachar: true });
    },
  );

  it.each([
    ['pedido_enviado', 'situacao-pedido_enviado'],
    ['pedido_entregue', 'situacao-pedido_entregue'],
    ['pronto_para_retirada', 'situacao-pronto_para_retirada'],
    ['pagamento_em_disputa', 'situacao-pagamento_em_disputa'],
    ['aguardando_pagamento', 'situacao-aguardando_pagamento'],
    ['pedido_efetuado', 'situacao-pedido_efetuado'],
    ['pedido_cancelado', 'situacao-pedido_cancelado'],
    ['cancelamento_solicitado', 'situacao-cancelamento_solicitado'],
  ])('a known codigo out of the set (%s) is left out by its own name', (codigo, motivo) => {
    expect(classificarPedidoLi(codigo)).toEqual({ despachar: false, motivo });
  });

  it.each([
    ['upper case', 'PEDIDO_PAGO'],
    ['a leading space', ' pedido_pago'],
    ['a trailing space', 'pedido_pago '],
    ['a hyphen for the underscore', 'pedido-pago'],
    ['an inherited name', 'toString'],
    ['the empty string', ''],
  ])('⚠️ NEAR-MISS: %s is not a dispatch codigo — exact match, nothing folded', (_c, codigo) => {
    expect(classificarPedidoLi(codigo)).toEqual({
      despachar: false,
      motivo: MOTIVO_SITUACAO_DESCONHECIDA_LI,
    });
  });

  it('no codigo at all is unknown, never a dispatch', () => {
    expect(classificarPedidoLi(null)).toEqual({
      despachar: false,
      motivo: MOTIVO_SITUACAO_DESCONHECIDA_LI,
    });
  });

  it('over the whole catalogue, exactly four codigos dispatch, all of them paid', () => {
    const despachados = codigoSituacaoLiSchema.options.filter(
      (c) => classificarPedidoLi(c).despachar,
    );
    expect(despachados.sort()).toEqual([...CODIGOS_A_DESPACHAR_LI].sort());
    for (const c of despachados) expect(CODIGOS_LI_PAGO.has(c), c).toBe(true);
  });

  it('the paid codigos left out are exactly the shipped ones and the pickup (a stated decision)', () => {
    const pagosFora = [...CODIGOS_LI_PAGO].filter((c) => !CODIGOS_A_DESPACHAR_LI.has(c)).sort();
    expect(pagosFora).toEqual(['pedido_entregue', 'pedido_enviado', 'pronto_para_retirada']);
  });
});

describe('the row readers', () => {
  it('codigoDaLinhaLi reads situacao.codigo, whatever else the object holds', () => {
    expect(codigoDaLinhaLi(linha(1, { codigo: 'pedido_pago', nome: 'x', id: 4 }))).toBe(
      'pedido_pago',
    );
  });

  it.each([
    ['no situacao', linha(1)],
    ['a null situacao', linha(1, null)],
    ['a situacao that is the codigo itself', linha(1, 'pedido_pago')],
    ['a numeric codigo', linha(1, { codigo: 4 })],
    ['an object without codigo', linha(1, { nome: 'Pedido pago' })],
  ])('⚠️ NEAR-MISS: %s reads as no codigo (null), never throws', (_c, l) => {
    expect(codigoDaLinhaLi(l)).toBeNull();
  });

  it('a row with no situacao still passes the poller’s row schema (it never fails its page)', () => {
    expect(liPedidoBuscaLinhaSchema.safeParse({ numero: 7 }).success).toBe(true);
    const lida = liPedidoBuscaLinhaSchema.parse({ numero: 7, situacao: { codigo: 'faturado' } });
    expect(codigoDaLinhaLi(lida)).toBe('faturado');
  });

  it.each([
    [1, '1'],
    [123456, '123456'],
  ])('numeroDaLinhaLi(%s) is the canonical text', (numero, texto) => {
    expect(numeroDaLinhaLi(linha(numero))).toBe(texto);
  });

  it.each([0, -3, 1.5, Number.MAX_SAFE_INTEGER + 2])(
    '⚠️ NEAR-MISS: numero %s is not a pedido numero',
    (numero) => {
      expect(numeroDaLinhaLi(linha(numero))).toBeNull();
    },
  );
});

describe('pedidoDoProvedorLi', () => {
  it('a paid row: its numero, the import’s own pedido id, dispatch', () => {
    expect(pedidoDoProvedorLi('conta-a', linha(42, { codigo: 'pedido_pago' }))).toEqual({
      chave: '42',
      pedidoId: idPedidoLi('conta-a', 42),
      decisao: { despachar: true },
    });
  });

  it('the pedido id depends on the conta: one numero in two contas is two pedidos', () => {
    const a = pedidoDoProvedorLi('conta-a', linha(42, { codigo: 'faturado' }));
    const b = pedidoDoProvedorLi('conta-b', linha(42, { codigo: 'faturado' }));
    expect(a.pedidoId).not.toBe(b.pedidoId);
  });

  it('a row with no situacao is left out as unknown', () => {
    expect(pedidoDoProvedorLi('conta-a', linha(42)).decisao).toEqual({
      despachar: false,
      motivo: MOTIVO_SITUACAO_DESCONHECIDA_LI,
    });
  });

  it('a row whose numero is not canonical is left out, even when paid, and names no pedido', () => {
    expect(pedidoDoProvedorLi('conta-a', linha(0, { codigo: 'pedido_pago' }))).toEqual({
      chave: '0',
      pedidoId: '',
      decisao: { despachar: false, motivo: MOTIVO_NUMERO_INVALIDO_LI },
    });
  });
});

describe('desfechoDoResultadoLi', () => {
  it('importado is criado when the plan found no pedido, atualizado when it did', () => {
    expect(desfechoDoResultadoLi({ kind: 'importado' }, false)).toEqual({
      desfecho: 'criado',
      detalhe: 'importado',
    });
    expect(desfechoDoResultadoLi({ kind: 'importado' }, true)).toEqual({
      desfecho: 'atualizado',
      detalhe: 'importado',
    });
  });

  it('sem-mudanca is its own tally, whether the pedido existed or not', () => {
    expect(desfechoDoResultadoLi({ kind: 'sem-mudanca' }, true).desfecho).toBe('sem-mudanca');
    expect(desfechoDoResultadoLi({ kind: 'sem-mudanca' }, false).desfecho).toBe('sem-mudanca');
  });

  it.each([
    [{ kind: 'obsoleto' } as const, 'obsoleto'],
    [{ kind: 'hub' } as const, 'hub'],
    [{ kind: 'situacao-desconhecida' } as const, 'situacao-desconhecida'],
    [{ kind: 'conta-inexistente' } as const, 'conta-inexistente'],
    [{ kind: 'pedido-inexistente' } as const, 'pedido-inexistente'],
    [{ kind: 'importador-ausente' } as const, 'importador-ausente'],
    [{ kind: 'adiado', motivo: 'conta-parada' } as const, 'adiado/conta-parada'],
    [
      { kind: 'recusa-deterministica', classe: 'LiHttpError', status: 400 } as const,
      'recusa-deterministica/LiHttpError/400',
    ],
    [
      { kind: 'recusa-deterministica', classe: 'ZodError', status: null } as const,
      'recusa-deterministica/ZodError',
    ],
  ])('%o is ignorado, the pipeline’s outcome as the detail', (resultado, detalhe) => {
    expect(desfechoDoResultadoLi(resultado, true)).toEqual({ desfecho: 'ignorado', detalhe });
  });

  it('no outcome at all is a falha', () => {
    expect(desfechoDoResultadoLi(null, false)).toEqual({
      desfecho: 'falha',
      detalhe: 'sem-resultado',
    });
  });
});

describe('selecionarContasLi', () => {
  const contas = [
    { integracaoId: 'conta-a', ativo: true },
    { integracaoId: 'conta-b', ativo: false },
    { integracaoId: 'conta-c', ativo: true },
  ];

  it('no --conta: every active conta, in the listing order, the inactive ones counted out', () => {
    expect(selecionarContasLi(contas, null)).toEqual({
      alvos: ['conta-a', 'conta-c'],
      inexistentes: [],
      inativasFora: 1,
    });
  });

  it('--conta: exactly those, an inactive one included, each once, in the listing order', () => {
    expect(selecionarContasLi(contas, ['conta-c', 'conta-b', 'conta-c'])).toEqual({
      alvos: ['conta-b', 'conta-c'],
      inexistentes: [],
      inativasFora: 0,
    });
  });

  it('⚠️ NEAR-MISS: an id that differs only in case names no conta, and is reported', () => {
    expect(selecionarContasLi(contas, ['CONTA-A', 'conta-x'])).toEqual({
      alvos: [],
      inexistentes: ['CONTA-A', 'conta-x'],
      inativasFora: 0,
    });
  });
});

describe('the operator text', () => {
  it('a hint for the refusals an operator can fix, none for an unknown class', () => {
    expect(dicaDoErroDeContaLi('LiCredencialAusenteError')).toMatch(/token/i);
    expect(dicaDoErroDeContaLi('LiPaginacaoError')).toMatch(/--dias/);
    expect(dicaDoErroDeContaLi('TypeError')).toBeNull();
  });

  it('the help text states the definition and uses placeholders only', () => {
    for (const c of CODIGOS_A_DESPACHAR_LI) expect(USO_PEDIDOS_A_DESPACHAR_LI).toContain(c);
    expect(USO_PEDIDOS_A_DESPACHAR_LI).toContain('<project-id>');
    expect(USO_PEDIDOS_A_DESPACHAR_LI).toContain('LOJA_INTEGRADA_CHAMADAS=on');
  });
});

/** The committed search captures (`capturasBusca.test.ts` pins their rows against the poller). */
const BUSCAS = [
  'pedido-search-50.json',
  'pedido-search-dois-pontos.json',
  'pedido-search-futuro.json',
  'pedido-search-sem-filtro.json',
] as const;

describe('the committed search captures, through the row readers', () => {
  const pagina = liEnvelopeSchema(liPedidoBuscaLinhaSchema);
  const linhas = BUSCAS.flatMap((nome) => {
    if (!listarArquivosDoCorpusLi().includes(nome))
      throw new Error(`${nome}: missing from the corpus`);
    const leitura = lerFixtureLi(readFileSync(join(DIRETORIO_WIRE_LI, nome), 'utf8'));
    // Never print a failed reading or a Zod error: either can quote the body.
    if (!leitura.ok) throw new Error(`${nome}: not a valid fixture envelope`);
    const r = pagina.safeParse(leitura.data.resposta.corpo);
    if (!r.success) throw new Error(`${nome}: the body fails the poller's page schema`);
    return r.data.objects;
  });

  it('every captured row carries a codigo of the catalogue and a canonical numero', () => {
    expect(linhas.length).toBeGreaterThan(0);
    const semCodigo = linhas.filter((l) => {
      const codigo = codigoDaLinhaLi(l);
      return codigo === null || !codigoSituacaoLiSchema.safeParse(codigo).success;
    }).length;
    expect(semCodigo).toBe(0);
    expect(linhas.filter((l) => numeroDaLinhaLi(l) === null).length).toBe(0);
  });

  it('the captures hold both sides of the line: a row to dispatch and a paid row that is not', () => {
    const decisoes = linhas.map((l) => classificarPedidoLi(codigoDaLinhaLi(l)));
    expect(decisoes.some((d) => d.despachar)).toBe(true);
    expect(decisoes.some((d) => !d.despachar && d.motivo === 'situacao-pronto_para_retirada')).toBe(
      true,
    );
  });
});
