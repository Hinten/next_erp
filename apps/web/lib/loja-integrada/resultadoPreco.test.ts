import { describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import {
  type LinhaResultadoPrecoLi,
  MAX_CHAVES_RESULTADO_PRECO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  type SituacaoResultadoPrecoLi,
} from '@delfrance/schemas';

import type { PricePushRow } from '@/lib/marketplace/preco/types';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  type LojaIntegradaClient,
} from './client';
import { acompanharEnvioPrecoLi } from './resultadoPreco';

/**
 * From a queued row's key to what its send did. Every id, name and price is invented.
 */

type ResultadosPrecos = LojaIntegradaClient['resultadosPrecos'];

const chave = (n: number) => `preco-${n.toString(16).padStart(64, '0')}`;

const linha = (n: number, over: Partial<PricePushRow> = {}): PricePushRow => ({
  key: `filho-${String(n)}:c1:${String(n)}`,
  produtoId: `filho-${String(n)}`,
  produtoNome: 'Camiseta',
  integracaoId: 'c1',
  integracaoNome: 'Loja LI',
  anuncioId: String(n),
  linkDocId: null,
  outcome: 'enfileirado',
  motivo: null,
  mensagem: 'Na fila.',
  preco: null,
  precoAnterior: null,
  chaveResultado: chave(n),
  ...over,
});

const resultado = (
  n: number,
  situacao: SituacaoResultadoPrecoLi,
  over: Partial<LinhaResultadoPrecoLi> = {},
): LinhaResultadoPrecoLi => ({
  chave: chave(n),
  situacao,
  motivo: 'motivo',
  mensagem: `frase ${situacao}`,
  precoAnterior: null,
  preco: null,
  ...over,
});

const com = (resultadosPrecos: ResultadosPrecos) =>
  acompanharEnvioPrecoLi(lojaIntegradaClientFalso({ resultadosPrecos }));
const sinal = () => new AbortController().signal;

describe('which rows are followed', () => {
  const { pendente } = com(vi.fn());

  it('a queued row with a result key', () => {
    expect(pendente(linha(1))).toBe(true);
  });

  it.each<[string, Partial<PricePushRow>]>([
    ['a queued row of a channel (or a backend) with no key', { chaveResultado: undefined }],
    ['a null key', { chaveResultado: null }],
    ['a key this build does not know', { chaveResultado: `outra-${'0'.repeat(64)}` }],
    ['a sent row', { outcome: 'enviado' }],
    ['a skipped row', { outcome: 'pulado' }],
    ['a failed row', { outcome: 'falha' }],
  ])('⚠️ NEAR MISS — not %s', (_caso, over) => {
    expect(pendente(linha(1, over))).toBe(false);
  });

  it('nothing at all without a client', () => {
    expect(acompanharEnvioPrecoLi(null).pendente(linha(1))).toBe(false);
  });
});

describe('the row says what its send did', () => {
  it.each([
    [SITUACAO_RESULTADO_PRECO_LI.enviado, 'enviado', null],
    [SITUACAO_RESULTADO_PRECO_LI.pulado, 'pulado', 'motivo'],
    [SITUACAO_RESULTADO_PRECO_LI.falha, 'falha', 'motivo'],
    [SITUACAO_RESULTADO_PRECO_LI.tentando, 'enfileirado', 'motivo'],
  ] as const)('%s ⇒ %s', async (situacao, outcome, motivo) => {
    const canal = com(
      vi.fn<ResultadosPrecos>().mockResolvedValue({
        resultados: [resultado(1, situacao, { precoAnterior: 10, preco: 12 })],
      }),
    );
    const res = await canal.consultar([linha(1)], sinal());
    expect(res).toEqual({
      falhou: false,
      linhas: [
        linha(1, { outcome, motivo, mensagem: `frase ${situacao}`, precoAnterior: 10, preco: 12 }),
      ],
    });
    // A send the queue will run again is still followed; a finished one is not.
    expect(canal.pendente(res.linhas[0]!)).toBe(situacao === SITUACAO_RESULTADO_PRECO_LI.tentando);
  });

  it('each result finds its OWN row, whatever the order; a row with none is left out', async () => {
    const canal = com(
      vi.fn<ResultadosPrecos>().mockResolvedValue({
        resultados: [
          resultado(3, SITUACAO_RESULTADO_PRECO_LI.pulado),
          resultado(1, SITUACAO_RESULTADO_PRECO_LI.enviado),
        ],
      }),
    );
    const { linhas } = await canal.consultar([linha(1), linha(2), linha(3)], sinal());
    expect(linhas.map((l) => [l.produtoId, l.outcome])).toEqual([
      ['filho-3', 'pulado'],
      ['filho-1', 'enviado'],
    ]);
  });

  it('more rows than one question holds are asked in slices, with the signal', async () => {
    const resultadosPrecos = vi.fn<ResultadosPrecos>().mockResolvedValue({ resultados: [] });
    const signal = sinal();
    const rows = Array.from({ length: MAX_CHAVES_RESULTADO_PRECO_LI + 1 }, (_, n) => linha(n));
    await com(resultadosPrecos).consultar(rows, signal);
    expect(resultadosPrecos.mock.calls.map(([c]) => c.length)).toEqual([
      MAX_CHAVES_RESULTADO_PRECO_LI,
      1,
    ]);
    expect(resultadosPrecos.mock.calls[0]?.[1]).toEqual({ sinal: signal });
  });
});

describe('a question with no answer', () => {
  it.each([
    ['the network', new LojaIntegradaClientNetworkError(new TypeError('rede'))],
    ['a 5xx', new LojaIntegradaClientHttpError('Frase.', 503, null)],
    ['the session refresh', new FirebaseError('auth/network-request-failed', 'offline')],
  ])('%s: `falhou`, and the rows already answered are kept', async (_caso, erro) => {
    const resultadosPrecos = vi
      .fn<ResultadosPrecos>()
      .mockResolvedValueOnce({ resultados: [resultado(0, SITUACAO_RESULTADO_PRECO_LI.enviado)] })
      .mockRejectedValueOnce(erro);
    const rows = Array.from({ length: MAX_CHAVES_RESULTADO_PRECO_LI + 1 }, (_, n) => linha(n));
    const res = await com(resultadosPrecos).consultar(rows, sinal());
    expect(res.falhou).toBe(true);
    expect(res.linhas.map((l) => l.outcome)).toEqual(['enviado']);
  });

  it('a coding bug surfaces, and so does the abort of a closed dialog', async () => {
    const bug = new RangeError('bug');
    await expect(
      com(vi.fn<ResultadosPrecos>().mockRejectedValue(bug)).consultar([linha(1)], sinal()),
    ).rejects.toBe(bug);

    const fechado = new AbortController();
    fechado.abort();
    const rede = new LojaIntegradaClientNetworkError(new TypeError('rede'));
    await expect(
      com(vi.fn<ResultadosPrecos>().mockRejectedValue(rede)).consultar([linha(1)], fechado.signal),
    ).rejects.toBe(rede);
  });
});
