import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { MercadoLivreHttpError } from '@delfrance/integrations-mercado-livre';

import {
  ManualPushGuardError,
  type PushEstoqueListing,
  type PushEstoqueResponse,
} from '../estoque/estoqueManual';
import type { ContaParaEnvioManual } from '../estoque/estoqueManualConta';
import { ContaLimitadaError } from './evidenciaProvedor';
import type { Evidencia } from './jsonl';
import {
  alvosComFalha,
  alvosDoReparo,
  executarReenvio,
  resultadoDoAlvo,
  type AlvoDeReenvio,
  type DepsDoReenvio,
} from './reenviar';
import { verificarEstoqueNoProvedor } from './verificarEstoque';

class EvidenciaMemoria implements Evidencia {
  readonly caminho = 'memoria';
  readonly linhas: Record<string, unknown>[] = [];
  escrever(linha: Record<string, unknown>): void {
    this.linhas.push(structuredClone(linha));
  }
  concluir(): void {}
  abortar(): void {}
  de(kind: string) {
    return this.linhas.filter((l) => l.kind === kind);
  }
}

function listing(produtoId: string, anuncioId: string, quantidade: number): PushEstoqueListing {
  return {
    produtoId,
    produtoNome: null,
    variacaoProdutoId: null,
    anuncioId,
    linkDocId: 'fam',
    outcome: 'enviado',
    motivo: null,
    mensagem: 'ok',
    quantidade,
    variacoes: null,
    rearme: null,
  };
}

/** ML as the verifier sees it: a quantity per item, swappable between reads. */
function apiComEstoque(quantidades: Record<string, number>, tags: string[] = []) {
  return {
    getMe: vi.fn(async () => ({ id: 42, tags })),
    getItemsByIds: vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({
        code: 200,
        body: { id, available_quantity: quantidades[id], user_product_id: `UP-${id}` },
      })),
    ),
    getUserProductStock: vi.fn(async (up: string) => ({
      stock: {
        locations: [
          { type: 'meli_facility', quantity: 99 },
          { type: 'seller_warehouse', quantity: quantidades[up.replace('UP-', '')] },
        ],
      },
      version: '1',
    })),
  };
}

describe('verificarEstoqueNoProvedor', () => {
  const esperar = vi.fn(async () => {});

  it('confirms a quantity ML reports back', async () => {
    const api = apiComEstoque({ MLB1: 5 });
    const [v] = await verificarEstoqueNoProvedor({
      api: api as never,
      integracaoId: 'conta',
      listings: [listing('base', 'MLB1', 5)],
      esperar,
      esperaMs: 10,
    });
    expect(v).toMatchObject({ resultado: 'confirmado', enviado: 5, observado: 5 });
    expect(esperar).not.toHaveBeenCalled();
  });

  it('re-reads a mismatch once after a pause before calling it divergent', async () => {
    const quantidades = { MLB1: 4, MLB2: 9 };
    const api = apiComEstoque(quantidades);
    esperar.mockImplementationOnce(async () => {
      quantidades.MLB1 = 5; // ML's read side caught up
    });
    const out = await verificarEstoqueNoProvedor({
      api: api as never,
      integracaoId: 'conta',
      listings: [listing('base', 'MLB1', 5), listing('base', 'MLB2', 3)],
      esperar,
      esperaMs: 10,
    });
    expect(out.map((v) => v.resultado)).toEqual(['confirmado', 'divergente-provedor']);
    expect(out[1]).toMatchObject({ enviado: 3, observado: 9 });
    // Only the mismatched listings are read again.
    expect(api.getItemsByIds.mock.calls[1]![0]).toEqual(['MLB1', 'MLB2']);
  });

  it('reads the seller_warehouse location on a User-Products stock conta', async () => {
    vi.stubEnv('MERCADO_LIVRE_STOCK_MULTIORIGEM_ENABLED', '1');
    const api = apiComEstoque({ MLB1: 7 }, ['warehouse_management']);
    const [v] = await verificarEstoqueNoProvedor({
      api: api as never,
      integracaoId: 'conta',
      listings: [listing('base', 'MLB1', 7)],
      esperar,
      esperaMs: 10,
    });
    vi.unstubAllEnvs();
    expect(v).toMatchObject({ resultado: 'confirmado', observado: 7 });
    expect(api.getUserProductStock).toHaveBeenCalledWith('UP-MLB1');
  });

  it('never calls a listing it did not send, or a bulk variations PUT, confirmed', async () => {
    const api = apiComEstoque({});
    const out = await verificarEstoqueNoProvedor({
      api: api as never,
      integracaoId: 'conta',
      listings: [
        { ...listing('base', 'MLB1', 5), outcome: 'falha', motivo: 'ml-4xx', quantidade: null },
        { ...listing('base', 'MLB2', 5), variacoes: 3 },
      ],
      esperar,
      esperaMs: 10,
    });
    expect(out.map((v) => v.resultado)).toEqual(['nao-enviado', 'nao-verificavel']);
    expect(api.getItemsByIds).not.toHaveBeenCalled();
  });

  it('turns an unreadable listing into a failure, and a 429 into a conta-wide stop', async () => {
    const api = apiComEstoque({});
    api.getItemsByIds.mockRejectedValueOnce(new MercadoLivreHttpError('boom', 503, {}));
    const [v] = await verificarEstoqueNoProvedor({
      api: api as never,
      integracaoId: 'conta',
      listings: [listing('base', 'MLB1', 5)],
      esperar,
      esperaMs: 10,
    });
    expect(v).toMatchObject({ resultado: 'falhou', detalhe: 'leitura-indisponivel' });
    api.getItemsByIds.mockRejectedValueOnce(new MercadoLivreHttpError('slow down', 429, {}));
    await expect(
      verificarEstoqueNoProvedor({
        api: api as never,
        integracaoId: 'conta',
        listings: [listing('base', 'MLB1', 5)],
        esperar,
        esperaMs: 10,
      }),
    ).rejects.toBeInstanceOf(ContaLimitadaError);
  });
});

describe('resultadoDoAlvo', () => {
  const v = (resultado: string) => ({ resultado }) as never;
  it('the worst listing decides', () => {
    expect(resultadoDoAlvo([])).toBe('falhou');
    expect(resultadoDoAlvo([v('confirmado'), v('confirmado')])).toBe('confirmado');
    expect(resultadoDoAlvo([v('confirmado'), v('nao-verificavel')])).toBe('nao-verificavel');
    expect(resultadoDoAlvo([v('nao-verificavel'), v('divergente-provedor')])).toBe(
      'divergente-provedor',
    );
    expect(resultadoDoAlvo([v('divergente-provedor'), v('nao-enviado')])).toBe('falhou');
  });
});

describe('targets', () => {
  it('come from repaired units only, merged per (conta, anchor)', () => {
    const familia = { produtoId: 'base', linkDocId: 'fam', familyId: '9' };
    expect(
      alvosDoReparo([
        {
          kind: 'unidade',
          resultado: 'reparado',
          integracaoId: 'c',
          ancora: 'base',
          familias: [familia],
        },
        {
          kind: 'unidade',
          resultado: 'reparado',
          integracaoId: 'c',
          ancora: 'base',
          familias: [familia],
        },
        { kind: 'unidade', resultado: 'divergente', integracaoId: 'c', ancora: 'x' },
        { kind: 'ancora', integracaoId: 'c', produtoId: 'base' },
      ]),
    ).toEqual([{ integracaoId: 'c', produtoId: 'base', familias: [familia] }]);
  });

  it('a retry takes every target that did not end confirmed', () => {
    expect(
      alvosComFalha([
        { kind: 'alvo', integracaoId: 'c', produtoId: 'a', resultado: 'confirmado' },
        { kind: 'alvo', integracaoId: 'c', produtoId: 'b', resultado: 'divergente-provedor' },
        { kind: 'alvo', integracaoId: 'c', produtoId: 'd', resultado: 'falhou' },
      ]).map((a) => a.produtoId),
    ).toEqual(['b', 'd']);
  });
});

describe('executarReenvio', () => {
  const alvo = (produtoId: string): AlvoDeReenvio => ({
    integracaoId: 'conta',
    produtoId,
    familias: [{ produtoId, linkDocId: `fam-${produtoId}`, familyId: '9' }],
  });

  function deps(apply: boolean, extra: Partial<DepsDoReenvio> = {}) {
    const evidencia = new EvidenciaMemoria();
    const api = apiComEstoque({ 'MLB-a': 3, 'MLB-b': 3 });
    const conta = {
      integracaoId: 'conta',
      ctx: {} as never,
      api: api as never,
    } as ContaParaEnvioManual;
    const enviar = vi.fn(
      async (
        _db: unknown,
        _c: unknown,
        args: { produtoIds: string[] },
      ): Promise<PushEstoqueResponse> => ({
        canal: 'mercado-livre' as const,
        integracaoId: 'conta',
        contaNome: null,
        solicitados: args.produtoIds.length,
        familias: args.produtoIds.length,
        resumo: { enviados: 1, pulados: 0, falhas: 0, naoTentados: 0 },
        listings: args.produtoIds.map((p) => listing(p, `MLB-${p}`, 3)),
        produtosSemEnvio: [],
        pausadoAte: null,
      }),
    );
    const reverificar = vi.fn(async () => ({
      estado: 'p',
      status: 'active',
      subStatus: null,
      enviavel: true,
    }));
    const d: DepsDoReenvio = {
      db: {} as Firestore,
      now: () => 1,
      apply,
      evidencia,
      abrirConta: async () => conta,
      enviar: enviar as never,
      reverificar: reverificar as never,
      esperar: async () => {},
      esperaMs: 0,
      paiDe: async () => new Map(),
      ...extra,
    };
    return { d, evidencia, enviar, reverificar, api };
  }

  it('a dry-run lists the targets and calls nothing', async () => {
    const { d, evidencia, enviar, reverificar } = deps(false);
    expect(await executarReenvio(d, [alvo('a')])).toMatchObject({ reenviaria: 1 });
    expect(enviar).not.toHaveBeenCalled();
    expect(reverificar).not.toHaveBeenCalled();
    expect(evidencia.de('alvo')[0]).toMatchObject({ produtoId: 'a', resultado: 'reenviaria' });
  });

  it('re-arms each family BEFORE sending current stock, then confirms it on ML', async () => {
    const { d, evidencia, enviar, reverificar } = deps(true);
    expect(await executarReenvio(d, [alvo('a'), alvo('b')])).toMatchObject({ confirmado: 2 });
    expect(reverificar).toHaveBeenCalledWith(
      d.db,
      'conta',
      { produtoId: 'a', linkDocId: 'fam-a', itemId: '9' },
      expect.anything(),
      1,
    );
    expect(reverificar.mock.invocationCallOrder[1]!).toBeLessThan(
      enviar.mock.invocationCallOrder[0]!,
    );
    expect(enviar).toHaveBeenCalledWith(
      d.db,
      expect.anything(),
      { produtoIds: ['a', 'b'], reenviarComErro: true },
      1,
    );
    expect(evidencia.de('alvo').map((l) => l.resultado)).toEqual(['confirmado', 'confirmado']);
  });

  it('sends at most 50 anchors per push', async () => {
    const { d, enviar } = deps(true);
    const muitos = Array.from({ length: 51 }, (_, i) => alvo(`p${String(i)}`));
    await executarReenvio(d, muitos);
    expect(enviar.mock.calls.map((c) => c[2].produtoIds.length)).toEqual([50, 1]);
  });

  it('a paused conta fails every target with the reason, for a later retry', async () => {
    const { d, evidencia } = deps(true, {
      abrirConta: async () => {
        throw new ManualPushGuardError('ML_CONTA_PAUSADA', 409, 'pausada');
      },
    });
    expect(await executarReenvio(d, [alvo('a')])).toMatchObject({ falhou: 1 });
    expect(evidencia.de('alvo')[0]).toMatchObject({
      resultado: 'falhou',
      motivo: 'ML_CONTA_PAUSADA',
    });
    expect(alvosComFalha(evidencia.linhas)).toHaveLength(1);
  });

  it('a produto the push could not send for is a failure, never a success', async () => {
    const { d, evidencia, enviar } = deps(true);
    enviar.mockImplementationOnce(async () => ({
      canal: 'mercado-livre' as const,
      integracaoId: 'conta',
      contaNome: null,
      solicitados: 1,
      familias: 0,
      resumo: { enviados: 0, pulados: 0, falhas: 0, naoTentados: 0 },
      listings: [],
      produtosSemEnvio: [
        { produtoId: 'a', produtoNome: null, motivo: 'produto-nao-encontrado', mensagem: 'x' },
      ],
      pausadoAte: null,
    }));
    await executarReenvio(d, [alvo('a')]);
    expect(evidencia.de('alvo')[0]).toMatchObject({
      resultado: 'falhou',
      motivo: 'produto-nao-encontrado',
    });
  });

  it('a member skipped under its CHILD id makes the anchor fail, never confirmed', async () => {
    // buildSendTasks records member-level skips under the variation child's
    // produtoId while sent tasks carry the anchor's: one member sent and one
    // skipped is a family that did NOT get its stock.
    const paiDe = vi.fn(async (_db: unknown, ids: string[]) => {
      expect(ids).toEqual(['a-filho']);
      return new Map([['a-filho', 'a']]);
    });
    const { d, evidencia, enviar } = deps(true, { paiDe });
    enviar.mockImplementationOnce(async () => ({
      canal: 'mercado-livre' as const,
      integracaoId: 'conta',
      contaNome: null,
      solicitados: 1,
      familias: 1,
      resumo: { enviados: 1, pulados: 1, falhas: 0, naoTentados: 0 },
      listings: [
        listing('a', 'MLB-a', 3),
        {
          ...listing('a-filho', 'MLB-membro', 0),
          outcome: 'pulado',
          motivo: 'sem-link',
          quantidade: null,
        },
      ],
      produtosSemEnvio: [],
      pausadoAte: null,
    }));
    await executarReenvio(d, [alvo('a')]);
    const linha = evidencia.de('alvo')[0]!;
    expect(linha).toMatchObject({ produtoId: 'a', resultado: 'falhou' });
    expect((linha.anuncios as unknown[]).length).toBe(2);
    expect(alvosComFalha(evidencia.linhas).map((x) => x.produtoId)).toEqual(['a']);
  });

  it('reports a result it cannot attribute to any pushed anchor instead of dropping it', async () => {
    const { d, evidencia, enviar } = deps(true);
    enviar.mockImplementationOnce(async () => ({
      canal: 'mercado-livre' as const,
      integracaoId: 'conta',
      contaNome: null,
      solicitados: 1,
      familias: 1,
      resumo: { enviados: 1, pulados: 1, falhas: 0, naoTentados: 0 },
      listings: [
        listing('a', 'MLB-a', 3),
        {
          ...listing('orfao', 'MLB-x', 0),
          outcome: 'pulado',
          motivo: 'sem-link',
          quantidade: null,
        },
      ],
      produtosSemEnvio: [],
      pausadoAte: null,
    }));
    await executarReenvio(d, [alvo('a')]);
    expect(evidencia.de('anuncio-sem-alvo')).toEqual([
      expect.objectContaining({ produtoId: 'orfao', resultado: 'nao-enviado' }),
    ]);
    expect(evidencia.de('alvo')[0]).toMatchObject({ resultado: 'confirmado' });
  });

  it('a 429 mid-run records every unfinished target as a retry', async () => {
    const { d, evidencia, api } = deps(true);
    api.getMe.mockRejectedValueOnce(new MercadoLivreHttpError('slow', 429, {}));
    await executarReenvio(d, [alvo('a'), alvo('b')]);
    expect(evidencia.de('conta-limitada')).toHaveLength(1);
    expect(alvosComFalha(evidencia.linhas).map((a) => a.produtoId)).toEqual(['a', 'b']);
  });
});
