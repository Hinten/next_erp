import { describe, expect, it } from 'vitest';

import { MigrationArgError } from '../runner';
import {
  FLAG_SEM_OUTROS_CANAIS,
  leituraDeOutrosCanais,
  linhaDeOutrosCanaisPulados,
  parseArgsDoCenso,
} from './opcoes';
import { CLASSE, censar, type EntradaDoCenso, type VinculosDeOutrosCanais } from './transform';

describe('parseArgsDoCenso — the census flag, before anything exists', () => {
  it('takes --sem-outros-canais out and hands the rest to the shared parser', () => {
    const r = parseArgsDoCenso(['--project', 'x', FLAG_SEM_OUTROS_CANAIS, '--report-only']);
    expect(r.semOutrosCanais).toBe(true);
    expect(r.resto).toEqual(['--project', 'x', '--report-only']);
    expect(r.args).toMatchObject({ projectId: 'x', reportOnly: true, apply: false });
  });

  it('⚠️ NEAR-MISS: without the flag nothing is taken out and read 4 stays on', () => {
    const r = parseArgsDoCenso(['--project', 'x']);
    expect(r.semOutrosCanais).toBe(false);
    expect(r.resto).toEqual(['--project', 'x']);
  });

  it('keeps the shared contract: --project required, unknown flags and value forms refused', () => {
    expect(() => parseArgsDoCenso([FLAG_SEM_OUTROS_CANAIS])).toThrow(/--project <id> is required/);
    expect(() => parseArgsDoCenso(['--project', 'x', `${FLAG_SEM_OUTROS_CANAIS}=1`])).toThrow(
      MigrationArgError,
    );
    expect(() => parseArgsDoCenso(['--project', 'x', '--sem-outros'])).toThrow(/Unknown argument/);
    // The flag never swallows the next token as a value.
    expect(parseArgsDoCenso([FLAG_SEM_OUTROS_CANAIS, '--project', 'x']).args.projectId).toBe('x');
  });
});

describe('leituraDeOutrosCanais — which runs pay for read 4', () => {
  it.each([
    [{ apply: false, semOutrosCanais: false }, { ler: true }],
    [
      { apply: false, semOutrosCanais: true },
      { ler: false, motivo: 'sem-outros-canais' },
    ],
    [
      { apply: true, semOutrosCanais: false },
      { ler: false, motivo: 'apply' },
    ],
    [
      { apply: true, semOutrosCanais: true },
      { ler: false, motivo: 'apply' },
    ],
  ])('%j → %j', (modo, esperado) => {
    expect(leituraDeOutrosCanais(modo)).toEqual(esperado);
  });

  it('the skip line says NAO-AVALIADO and why, never a zero', () => {
    for (const motivo of ['apply', 'sem-outros-canais'] as const) {
      const linha = linhaDeOutrosCanaisPulados(motivo);
      expect(linha).toMatch(/^OUTROS-CANAIS ml\/shopee: NAO-AVALIADO \(/);
      expect(linha).not.toMatch(/=0\b/);
    }
    expect(linhaDeOutrosCanaisPulados('apply')).toContain('--apply');
    expect(linhaDeOutrosCanaisPulados('sem-outros-canais')).toContain(FLAG_SEM_OUTROS_CANAIS);
  });
});

describe('a skipped read 4 changes nothing Loja Integrada decides', () => {
  /** p1 misses LI conta A and holds a live ML link and a live Shopee link whose contas it lacks. */
  const outrosDeP1: VinculosDeOutrosCanais = {
    produtoMercadoLivre: [
      {
        caminho: 'produtos/p1/produtoMercadoLivre/x',
        dados: { contaOuterRef: 'documents/integracao/M', id: 'MLB1', estado: 'a' },
      },
    ],
    variacaoMercadoLivre: [],
    prodshopee: [
      {
        caminho: 'produtos/p1/prodshopee/y',
        dados: { contaProdutoShopeeOuterRef: 'documents/integracao/S', item_id: 12 },
      },
    ],
  };
  const base: Omit<EntradaDoCenso, 'outrosCanais'> = {
    contas: [
      { id: 'A', tipo: 3 },
      { id: 'M', tipo: 1 },
      { id: 'S', tipo: 5 },
    ],
    vinculosLi: [
      {
        caminho: 'produtos/p1/produtolojaintegrada/1',
        dados: { contaLojaIntegrada: 'documents/integracao/A', id: 1 },
      },
      {
        caminho: 'produtos/p2/produtolojaintegrada/2',
        dados: { contaLojaIntegrada: 'documents/integracao/A', id: 2 },
      },
    ],
    produtos: new Map([
      ['p1', { existe: true, integracoesComProduto: undefined, paiId: null }],
      ['p2', { existe: true, integracoesComProduto: { A: true }, paiId: null }],
    ]),
  };
  const lido = censar({ ...base, outrosCanais: new Map([['p1', outrosDeP1]]) });
  const pulado = censar({ ...base, outrosCanais: new Map() });
  const ehOutroCanal = (canal: string) => canal === 'ml' || canal === 'shopee';

  it('the gate, the plan and every li-* row are identical', () => {
    expect(pulado.gate).toEqual(lido.gate);
    expect(pulado.plano).toEqual(lido.plano);
    expect(pulado.plano).toEqual([{ produtoId: 'p1', contaId: 'A' }]);
    expect(pulado.gate).toMatchObject({ ausente: 1, campoInvalido: 1 });
    expect(pulado.achados.filter((a) => !ehOutroCanal(a.canal))).toEqual(
      lido.achados.filter((a) => !ehOutroCanal(a.canal)),
    );
  });

  it('⚠️ NEAR-MISS: the ml-*/shopee-* rows exist when read, and are absent only when skipped', () => {
    expect(lido.achados.filter((a) => ehOutroCanal(a.canal)).map((a) => a.classe)).toEqual([
      CLASSE.mlAusente,
      CLASSE.shopeeAusente,
    ]);
    expect(pulado.achados.filter((a) => ehOutroCanal(a.canal))).toEqual([]);
  });
});
