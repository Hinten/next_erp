import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import type { LeituraProblemaAnuncio } from '@delfrance/schemas';
import type { ResultadoProblemaAnuncio } from './transicao';

const gravar = vi.hoisted(() => vi.fn<() => Promise<ResultadoProblemaAnuncio>>());
vi.mock('./gravarProblemaAnuncio', () => ({ gravarProblemaAnuncio: gravar }));

const { convergirProblemaAnuncio, linksAVerificar } = await import('./convergir');

type Link = Readonly<Record<string, unknown>>;
const LEITOR = {
  anuncioId: (l: Link) => (typeof l.id === 'string' ? l.id : null),
  conta: (l: Link) => l.conta,
  ler: (l: Link) => ({ tipo: l.leitura }) as LeituraProblemaAnuncio,
};
const link = (leitura: LeituraProblemaAnuncio['tipo'], over: Link = {}): Link => ({
  id: 'A1',
  conta: 'c1',
  leitura,
  ...over,
});
const ids = (antes: Link | null, depois: Link | null) =>
  linksAVerificar(LEITOR, antes, depois).map((a) => `${a.anuncioId}@${String(a.link.conta)}`);

describe('linksAVerificar — the free gate', () => {
  it('a write that leaves the reading as it was asks about nothing', () => {
    expect(ids(link('problema'), link('problema', { estoque: 4 }))).toEqual([]);
  });

  it('a changed reading asks about the listing once', () => {
    expect(ids(link('saudavel'), link('problema'))).toEqual(['A1@c1']);
    expect(ids(link('problema'), link('saudavel'))).toEqual(['A1@c1']);
  });

  it('re-pointed to another listing or account asks about both ends', () => {
    expect(ids(link('problema'), link('problema', { id: 'A2' }))).toEqual(['A1@c1', 'A2@c1']);
    expect(ids(link('problema'), link('problema', { conta: 'c2' }))).toEqual(['A1@c1', 'A1@c2']);
  });

  it('a new link asks even when healthy: the row may be another link’s', () => {
    expect(ids(null, link('problema'))).toEqual(['A1@c1']);
    expect(ids(null, link('saudavel'))).toEqual(['A1@c1']);
    expect(ids(link('saudavel'), link('saudavel', { id: 'A2' }))).toEqual(['A2@c1']);
  });

  it('an unread new link and a deleted healthy one ask about nothing', () => {
    expect(ids(null, link('nao-lido'))).toEqual([]);
    expect(ids(link('saudavel'), null)).toEqual([]);
    expect(ids(link('encerrado'), null)).toEqual(['A1@c1']);
  });

  it('a link that names no listing is nothing', () => {
    expect(ids(null, link('problema', { id: null }))).toEqual([]);
  });
});

describe('convergirProblemaAnuncio', () => {
  const ALVO = { canal: 'shopee', contaId: 'c1', anuncioId: 'A1' } as const;
  const visto = (tipo: 'saudavel' | 'em-analise') => ({
    observacao: { tipo } as const,
    identidade: { produtoId: 'p1', sku: null, linkDocId: 'l1' },
  });
  const convergir = (observar: Parameters<typeof convergirProblemaAnuncio>[2]) =>
    convergirProblemaAnuncio({} as Firestore, ALVO, observar, 1_000);

  beforeEach(() => {
    gravar.mockReset();
    gravar.mockResolvedValue('atualizado');
  });

  it('writes again when the link changed while writing', async () => {
    const observar = vi
      .fn()
      .mockResolvedValueOnce(visto('em-analise'))
      .mockResolvedValue(visto('saudavel'));
    gravar.mockResolvedValueOnce('atualizado').mockResolvedValueOnce('resolvido');
    expect(await convergir(observar)).toBe('resolvido');
    expect(gravar).toHaveBeenCalledTimes(2);
  });

  it('does not read the link again when nothing was written', async () => {
    gravar.mockResolvedValue('inalterado');
    const observar = vi.fn().mockResolvedValue(visto('saudavel'));
    expect(await convergir(observar)).toBe('inalterado');
    expect(observar).toHaveBeenCalledTimes(1);
  });

  it('a link with no say writes nothing', async () => {
    expect(await convergir(() => Promise.resolve(null))).toBe('inalterado');
    expect(gravar).not.toHaveBeenCalled();
  });

  it('a link that never settles throws, so the event is delivered again', async () => {
    let vez = 0;
    const observar = () => Promise.resolve(visto((vez += 1) % 2 === 0 ? 'saudavel' : 'em-analise'));
    await expect(convergir(observar)).rejects.toThrow(/A1/);
  });
});
