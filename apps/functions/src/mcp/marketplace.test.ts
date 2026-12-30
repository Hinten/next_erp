import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  INTEGRACAO_TIPO,
  TIPO_VARIACAO,
  varianteFakePath,
  mlSizeChartSyncRequestSchema,
  type MlSizeChart,
} from '@delfrance/schemas';
import {
  buildListingDraft,
  mlStrictChart,
  UPTIN_CONFIRMATION,
  type MlUptinPreview,
  type MlPreflightResult,
} from '@delfrance/schemas/mercado-livre';
import { validateGuide } from './mlChartValidation';
import { chartRead, editedGuide, importedGuide } from './mlCharts';
import { categoryRead, type categoryView } from './mlCategories';
import { applyAttributes, listingRead } from './mlListings';
import { marketplaceTools } from './marketplace';
import { prepareUptin, uptinRead, uptinReceipt } from './mlUptin';
import { digest } from './auth';
import type { Proposal } from './review';
import type { ToolContext } from './types';

const integracaoId = 'acc';
const grupoId = 'T';
const categoria = {
  category_id: 'MLB1234',
  usaGuia: true,
  dominio: 'MLB-T_SHIRTS',
  leaf: true,
  omitidos: [],
  atributos: [
    {
      id: 'GENDER',
      name: 'Gênero',
      valueType: 'list',
      values: [{ id: '1', name: 'Adulto' }],
      hint: null,
      valueMaxLength: null,
      allowedUnits: [],
      defaultUnit: null,
      groupId: null,
      groupName: null,
      required: true,
      multivalued: false,
      readOnly: false,
      relevance: null,
    },
  ],
};
const grade = {
  dominio: 'MLB-T_SHIRTS',
  tipos: ['BODY_MEASURE'],
  maximo: 3,
  principais: ['SIZE'],
  filtros: [
    { id: 'GENDER', kind: 'select', required: true, values: [{ id: '1', name: 'Adulto' }] },
  ],
  colunas: ['SIZE', 'CHEST'].map((key) => ({
    key,
    required: true,
    sizeEquivalence: false,
    unit: { default: key === 'SIZE' ? null : 'cm', options: [] },
    parts: [{ attributeId: key, kind: key === 'SIZE' ? 'text' : 'number', values: [] }],
  })),
};
const guia = mlStrictChart.parse({
  domain_id: grade.dominio,
  nome: 'Blusa',
  tipo: 'BODY_MEASURE',
  main_attribute_id: 'SIZE',
  attributes: [{ id: 'GENDER', value_id: '1', value_name: 'Adulto' }],
  rows: [
    {
      varianteId: 'P',
      attributes: [
        { id: 'SIZE', value_name: 'P' },
        { id: 'CHEST', value_name: '90,5', unit_id: 'cm' },
      ],
    },
    {
      varianteId: 'G',
      attributes: [
        { id: 'SIZE', value_name: 'G' },
        { id: 'CHEST', value_name: '99', unit_id: 'cm' },
      ],
    },
  ],
});
const local = editedGuide(guia, grupoId, null, false);
const sent = {
  ...local,
  id: '501',
  rows: local.rows!.map((row, i) => ({ ...row, id: '501:' + String(i + 1) })),
};
const link = {
  ...buildListingDraft({
    integracaoId,
    produtoNome: 'Blusa',
    listingTypeId: 'gold_pro',
    nowMs: 1,
    modo: 'primeiro',
  }),
  category_id: categoria.category_id,
  attributes: guia.attributes,
};
const remote: MlPreflightResult = {
  sellerId: 7,
  modeloUP: false,
  grade,
  categorias: [categoria],
  guiasVinculo: [{ guia: sent, versao: 'f'.repeat(64) }],
  anuncios: [{ linkDocId: 'a', id: null, pendencias: [], itens: [] }],
};

function fixture() {
  const docs: Record<string, Record<string, unknown>> = {
    'integracao/acc': { ativo: true, tipo: INTEGRACAO_TIPO.mercadoLivre, user_id: 7 },
    'grupoDeVariacoes/T': {
      nome: 'Tamanho',
      tipo: TIPO_VARIACAO.tamanho,
      variacoes: ['P', 'G'].map((id) => ({ id, nome: id })),
    },
    'tabMedi/base': {
      nome: 'Base',
      codigo: null,
      descricao: null,
      tabelasDeMedidasMercadoLivre: { acc: { tabelas: [sent] } },
    },
    'produtos/p': { nome: 'Blusa' },
    'produtos/p/produtoMercadoLivre/a': link,
    'produtos/c': { paiId: 'p', nome: 'Blusa P', variacoesUid: [varianteFakePath('T', 'P')] },
  };
  function snap(path: string) {
    return {
      exists: !!docs[path],
      id: path.split('/').pop(),
      ref: { path },
      data: () => docs[path],
      get: (key: string) => docs[path]?.[key],
    };
  }
  const db = {
    collection: (collection: string) => ({
      doc: (id: string) => ({ path: collection + '/' + id }),
      orderBy() {
        return { collection, select: () => ({ collection, limit: () => ({ collection }) }) };
      },
      where: (field: string, _op: string, values: unknown) => ({
        collection,
        field,
        values,
        select() {
          return this;
        },
        orderBy() {
          return this;
        },
        limit() {
          return this;
        },
      }),
    }),
  };
  const tx = {
    create: vi.fn(),
    update: vi.fn(),
    get: async ({
      path,
      collection,
      field,
      values,
    }: {
      path?: string;
      collection: string;
      field?: string;
      values: unknown;
    }) => {
      if (path) return snap(path);
      const docsInQuery = Object.keys(docs)
        .filter(
          (ref) =>
            ref.substring(0, ref.lastIndexOf('/')) === collection &&
            (!field || [values].flat().includes(docs[ref]![field])),
        )
        .map(snap);
      return { size: docsInQuery.length, docs: docsInQuery };
    },
  };
  const ctx = {
    db,
    tx,
    remote,
    id: randomUUID(),
    now: 1,
    uid: 'operator',
    applying: false,
    bits: 0n,
  } as unknown as ToolContext;
  return {
    docs,
    ctx,
    tx,
    call: (name: string, fields: Record<string, unknown>) =>
      marketplaceTools[name]!.run(ctx, { integracaoId, ...fields }),
  };
}

describe('UPtin at the proposal boundary', () => {
  const target = { integracaoId, produtoId: 'p', linkDocId: 'a' };
  const input = { ...target, motivo: 'Preço por variação' };
  const item: MlUptinPreview = {
    ...target,
    sellerId: 7,
    itemId: 'MLB101',
    status: 'active',
    estado: 'elegivel',
    variacoes: [{ id: '101', produtoId: 'c', linkDocId: 'v', sku: 'CAM-P' }],
    versao: 'd'.repeat(64),
    bloqueios: [],
  };
  function legacy(uptin: MlUptinPreview = item) {
    const f = fixture();
    f.docs['produtos/p/produtoMercadoLivre/a'] = { ...link, id: item.itemId, status: 'active' };
    f.ctx.remote = {
      ...remote,
      uptin,
      anuncios: [{ linkDocId: 'a', id: item.itemId, uptin, pendencias: [], itens: [] }],
    };
    return f;
  }
  it('requires a single local link and refuses arbitrary item IDs, actions or batches', () => {
    for (const extra of [
      { itemId: 'MLB101' },
      { acao: 'reverificar' },
      { linkDocId: ['a'] },
      { linkDocId: null },
    ]) {
      expect(() => uptinRead(prepareUptin, { ...input, ...extra })).toThrow();
    }
    expect(uptinRead(prepareUptin, input)).toEqual({
      tipo: 'uptin',
      produtoId: 'p',
      linkDocId: 'a',
    });
    expect(uptinRead('consultar_migracao_uptin', { id: randomUUID() })).toBeUndefined();
    expect(listingRead('auditar_anuncios', target)).toMatchObject({ checarUptin: true });
  });
  it('recommends an eligible listing online and never creates a claim from a tool', async () => {
    const { call, ctx, tx } = legacy();
    expect(await call('auditar_anuncios', target)).toMatchObject({
      preview: {
        anuncios: [
          { legado: true, uptin: item, recomendacaoUptin: expect.stringContaining(prepareUptin) },
        ],
      },
    });
    const assessment = await call('avaliar_migracao_uptin', target);
    expect(assessment.preview.uptin).toEqual(item);
    expect(assessment.send).toBeUndefined();
    const proposal = await call(prepareUptin, input);
    expect(proposal).toMatchObject({
      blocked: [],
      confirmations: [UPTIN_CONFIRMATION],
      send: { uptin: item, attempt: ctx.id },
    });
    ctx.applying = true;
    expect(await call(prepareUptin, input)).toEqual(proposal);
    expect(proposal.apply).toBeUndefined();
    expect(tx.create).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    ctx.remote = undefined;
    expect(await call('auditar_anuncios', { ...target, online: false })).toMatchObject({
      preview: { anuncios: [{ legado: true, uptin: null, recomendacaoUptin: null }] },
    });
    await expect(call(prepareUptin, input)).rejects.toThrow();
  });
  it('blocks partial or ambiguous mappings and never accepts another seller or item', async () => {
    const [v] = item.variacoes;
    for (const change of [
      { bloqueios: ['Vínculo ausente'] },
      { estado: 'pendente' as const },
      { variacoes: [] },
      { variacoes: [v!, v!] },
      { status: 'closed' },
    ]) {
      const { call } = legacy({ ...item, ...change });
      const result = await call(prepareUptin, input);
      expect(result.blocked).toHaveLength(1);
      expect(result.send).toBeUndefined();
      expect(await call('auditar_anuncios', target)).toMatchObject({
        preview: { anuncios: [{ recomendacaoUptin: null }] },
      });
    }
    for (const change of [
      { sellerId: 8 },
      { itemId: 'MLB100' },
      { produtoId: 'p2' },
      { integracaoId: 'another' },
      { linkDocId: 'b' },
    ]) {
      const { call } = legacy({ ...item, ...change });
      await expect(call(prepareUptin, input)).rejects.toThrow();
      await expect(call('auditar_anuncios', target)).rejects.toThrow();
    }
  });
  it('reads progress after the source disappears, validating attempt, account and every destination', async () => {
    const { docs, ctx, call } = legacy();
    const result = await call(prepareUptin, input);
    const row: Proposal = {
      id: ctx.id,
      tool: prepareUptin,
      status: 'sending',
      revision: 2,
      input,
      preview: result.preview,
      send: result.send,
      blocked: [],
      warnings: [],
      confirmations: [UPTIN_CONFIRMATION],
      links: [],
      createdAt: 0,
      updatedAt: 0,
    };
    delete docs['produtos/p/produtoMercadoLivre/a'];
    const path = 'migracoesUptinMercadoLivre/' + digest('acc|MLB101');
    const op = {
      produtoId: 'p',
      linkDocId: 'a',
      attempt: ctx.id,
      sellerUserId: 7,
      previousState: null,
      dispatching: true,
      claimedAt: 0,
      variations: [],
      completed: true,
      destinos: [{ id: '101', itemId: 'MLB202' }],
    };
    docs[path] = op;
    expect((await uptinReceipt(ctx, row, 'consult')).status).toBe('conflict');
    row.updatedAt = Date.now();
    expect((await uptinReceipt(ctx, row, 'consult')).status).toBe('sending');
    expect((await uptinReceipt(ctx, row, 'record')).status).toBe('conflict');
    row.send = { ...result.send, consumed: true };
    expect(await uptinReceipt(ctx, row, 'record')).toMatchObject({
      status: 'applied',
      destinos: op.destinos,
    });
    for (const change of [
      { attempt: randomUUID() },
      { sellerUserId: 42 },
      { produtoId: 'c' },
      { linkDocId: 'other' },
      { destinos: [] },
      { destinos: [{ id: '102', itemId: 'MLB202' }] },
      { destinos: [{ id: '101', itemId: item.itemId }] },
    ]) {
      docs[path] = { ...op, ...change };
      expect(await uptinReceipt(ctx, row, 'record')).toMatchObject({
        status: 'conflict',
        destinos: [],
      });
    }
    docs[path] = { ...op, completed: false, providerConfirmed: true };
    expect(await uptinReceipt(ctx, row, 'record')).toMatchObject({
      status: 'unconfirmed',
      destinos: [],
    });
    delete docs[path];
    expect((await uptinReceipt(ctx, row, 'record')).status).toBe('unconfirmed');
    row.send.erro = 'Migração recusada';
    expect(await uptinReceipt(ctx, row, 'record')).toMatchObject({
      status: 'validation',
      situacao: 'Migração recusada',
    });
    docs['integracao/acc']!.user_id = 42;
    expect((await uptinReceipt(ctx, row, 'record')).status).toBe('conflict');
  });
});

describe('size guides through the ERP proposal boundary', () => {
  const base = { grupoId, nome: 'Blusa', guia, fonte: 'Ficha do fabricante' };
  it('produces a stable preview and saves only a new account draft after review', async () => {
    const { call, tx, ctx } = fixture();
    const result = await call('propor_tabela_medidas', base);
    expect(result.blocked).toEqual([]);
    expect(result.preview).toMatchObject({ antes: null, depois: local, tabMediId: ctx.id });
    expect((await call('propor_tabela_medidas', base)).preview).toEqual(result.preview);
    expect(tx.create).not.toHaveBeenCalled();
    result.apply!();
    expect(tx.create).toHaveBeenCalledWith(
      { path: 'tabMedi/' + ctx.id },
      expect.objectContaining({ tabelasDeMedidasMercadoLivre: { acc: { tabelas: [local] } } }),
    );
    expect(tx.create.mock.calls[0]![1].ultimaModificacao).toBeGreaterThan(ctx.now);
  });
  it('requires measurements from a source, accepts photo evidence, rejects spoofed provider ids and other accounts', async () => {
    const { call, ctx } = fixture();
    expect((await call('propor_tabela_medidas', { ...base, fonte: null })).blocked).toHaveLength(1);
    expect(
      (await call('propor_tabela_medidas', { ...base, fonte: null, uploadId: randomUUID() }))
        .blocked,
    ).toEqual([]);
    expect(() =>
      call('propor_tabela_medidas', { ...base, guia: { ...guia, id: '501' } }),
    ).toThrow();
    ctx.remote = { ...remote, sellerId: 999 };
    await expect(call('propor_tabela_medidas', base)).rejects.toThrow(/conta mudou/);
  });
  it('rejects missing dimensions, out-of-domain filters, repeated sizes and disallowed units, and warns on suspicious progression', () => {
    const check = (chart: MlSizeChart) => validateGuide(chart, grade, new Set(['P', 'G']), grupoId);
    expect(check({ ...local, attributes: [] }).blocked).toContain('Filtro obrigatório: GENDER');
    expect(
      check({ ...local, rows: [local.rows![0]!, local.rows![0]!] }).blocked.length,
    ).toBeGreaterThan(0);
    expect(check({ ...local, rows: [...local.rows!].reverse() }).warnings).toHaveLength(1);
    const bad = structuredClone(local);
    bad.rows![0]!.attributes![1]!.unit_id = 'in';
    bad.rows![1]!.attributes!.pop();
    expect(check(bad).blocked).toHaveLength(2);
  });
  it('requires exact row correspondence, disallows sent structural changes and detaches copied provider identities', () => {
    const rows = sent.rows.map((row, i) => ({ rowId: row.id, varianteId: i ? 'G' : 'P' }));
    expect(importedGuide(sent, rows, grupoId)).toEqual(sent);
    expect(() => importedGuide(sent, rows.slice(0, 1), grupoId)).toThrow();
    expect(() => importedGuide(sent, [rows[0]!, rows[0]!], grupoId)).toThrow();
    expect(() =>
      editedGuide({ ...guia, rows: guia.rows.slice(0, 1) }, grupoId, sent, false),
    ).toThrow();
    expect(() => editedGuide({ ...guia, domain_id: 'MLB-PANTS' }, grupoId, sent, false)).toThrow();
    const copy = editedGuide({ ...guia, domain_id: 'MLB-PANTS' }, grupoId, sent, true);
    expect(copy.id).toBeNull();
    expect(copy.rows!.every((r) => !r.id && !r.sizeCalculado)).toBe(true);
  });
  it('blocks equal measurement tuples independent of size and decimal spelling without nudging the source', () => {
    const repeated = structuredClone(local);
    repeated.rows![1]!.attributes![1]!.value_name = '90.50';
    const check = () => validateGuide(repeated, grade, new Set(['P', 'G']), grupoId);
    expect(check().blocked.join(' ')).toContain('conjunto de medidas idêntico');
    expect(repeated.rows![1]!.attributes![1]!.value_name).toBe('90.50');
    repeated.rows![1]!.attributes![1]!.value_name = '90.51';
    expect(check().blocked).toEqual([]);
  });
  it('blocks repeated standard sizes across multiselect cells', () => {
    const chart = structuredClone(local);
    const values = [
      { id: '1', name: 'P' },
      { id: '2', name: 'M' },
    ];
    const column = {
      key: 'SIZES',
      sizeEquivalence: true,
      required: true,
      unit: { default: null, options: [] },
      parts: [{ attributeId: 'SIZES', kind: 'multiselect', values }],
    };
    const check = () =>
      validateGuide(
        chart,
        { ...grade, colunas: [...grade.colunas, column] },
        new Set(['P', 'G']),
        grupoId,
      );
    chart.rows!.forEach((row, i) =>
      row.attributes!.push({ id: 'SIZES', valueList: [{ value_id: values[i]!.id }] }),
    );
    expect(check().blocked).toEqual([]);
    chart.rows![1]!.attributes![2]!.valueList = [{ value_id: '2' }, { value_id: '1' }];
    expect(check().blocked.join(' ')).toContain('equivalência de tamanho repetida');
  });
  it('requires a separate confirmation for each questionable progression row', async () => {
    const { call } = fixture();
    const result = await call('propor_tabela_medidas', {
      ...base,
      guia: { ...guia, rows: [...guia.rows].reverse() },
    });
    expect(result.blocked).toEqual([]);
    expect(result.confirmations).toContainEqual(expect.stringContaining('Linha 2'));
    expect(result.warnings).toContainEqual(expect.stringContaining('CHEST'));
  });
  it('defaults to copying, demands explicit shared edits and blocks incomplete impact and active sends', async () => {
    const { docs, call, ctx } = fixture();
    const fields = {
      tabMediId: 'base',
      chartIndex: 0,
      guia: { ...guia, nome: 'Nova' },
      grupoId,
      fonte: 'Original',
    };
    docs['produtos/p']!.tabelaDeMedidasModaUid = 'documents/tabMedi/base';
    docs['produtos/p2'] = { nome: 'Outra', tabelaDeMedidasModaUid: 'tabMedi/base' };
    const copy = await call('propor_alteracao_tabela', fields);
    expect(copy.preview).toMatchObject({
      tabMediId: ctx.id,
      copiarDe: 'base',
      depois: { id: null },
    });
    const edit = await call('propor_alteracao_tabela', { ...fields, modo: 'alterar' });
    expect(edit.preview.impacto).toHaveLength(2);
    expect(edit.confirmations!.some((x) => x.includes('compartilham'))).toBe(true);
    for (let i = 0; i < 20; i++)
      docs['produtos/more' + i] = { nome: 'Outra', tabelaDeMedidasModaUid: 'tabMedi/base' };
    expect(
      (await call('propor_alteracao_tabela', { ...fields, modo: 'alterar' })).blocked,
    ).toHaveLength(1);
    docs['tabMedi/base/mlChartSync/acc'] = { activeId: 'other', lastId: 'other' };
    await expect(
      call('preparar_envio_tabela_ml', { tabMediId: 'base', chartIndex: 0 }),
    ).rejects.toThrow(/pendente/);
  });
  it('prepares exactly one version-bound command without any side effects', async () => {
    const { ctx, call, tx } = fixture();
    ctx.remote = { ...remote, guia: sent, versao: 'a'.repeat(64) };
    const result = await call('preparar_envio_tabela_ml', { tabMediId: 'base', chartIndex: 0 });
    expect(result.apply).toBeUndefined();
    expect(result.blocked).toEqual([]);
    expect(mlSizeChartSyncRequestSchema.parse(result.send)).toMatchObject({
      operationId: ctx.id,
      chart: sent,
      reviewedSellerId: 7,
      reviewedBaseline: 'a'.repeat(64),
    });
    expect(tx.create).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });
  it('ranks candidates by the ERP rule, surfaces ties, and refuses a missing provider row', async () => {
    const { call, docs, ctx } = fixture();
    const target = { produtoId: 'p', tabMediId: 'base' };
    docs['tabMedi/base']!.tabelasDeMedidasMercadoLivre = {
      acc: { tabelas: [{ ...sent, id: '10', attributes: [] }, sent, { ...sent, id: '79' }] },
    };
    const ranking = await call('avaliar_compatibilidade_tabela', target);
    expect(ranking.blocked?.[0]).toContain('empate');
    expect(ranking.preview.compatibilidade).toMatchObject([
      { guia: '501', candidatas: [{ chartIndex: 1 }, { chartIndex: 2 }, { chartIndex: 0 }] },
    ]);
    expect((await call('propor_vinculo_tabela', { ...target, chartIndex: 1 })).blocked).toEqual([]);
    ctx.remote = {
      ...remote,
      guiasVinculo: [{ guia: { ...sent, rows: [] }, versao: 'a'.repeat(64) }],
    };
    expect(
      (await call('propor_vinculo_tabela', { ...target, chartIndex: 1 })).blocked,
    ).toHaveLength(1);
  });
  it('checks all sizes and rejects another selected guide', async () => {
    const { call, docs } = fixture();
    const target = { produtoId: 'p', tabMediId: 'base' };
    expect((await call('propor_vinculo_tabela', target)).blocked).toEqual([]);
    expect(
      (await call('propor_vinculo_tabela', { ...target, chartIndex: 1 })).blocked,
    ).toHaveLength(1);
    docs['produtos/c']!.variacoesUid = [varianteFakePath('T', 'GG')];
    expect((await call('avaliar_compatibilidade_tabela', target)).blocked).toHaveLength(1);
  });
  it('links a product with no listing in the account by its size rows alone', async () => {
    const { call, docs, ctx, tx } = fixture();
    delete docs['produtos/p/produtoMercadoLivre/a'];
    // Without a listing nothing is asked of ML, so no preflight is needed either.
    ctx.remote = undefined;
    const target = { produtoId: 'p', tabMediId: 'base' };
    const result = await call('propor_vinculo_tabela', target);
    expect(result.blocked).toEqual([]);
    expect(result.preview).toMatchObject({
      compatibilidade: [],
      guias: [{ chartIndex: 0, cobertura: [{ produtoId: 'c', linha: 1, tamanho: 'P' }] }],
    });
    result.apply!();
    expect(tx.update).toHaveBeenCalledWith(
      { path: 'produtos/p' },
      { tabelaDeMedidasModaUid: 'documents/tabMedi/base', ultimaModificacao: expect.any(Number) },
    );
    docs['produtos/c']!.variacoesUid = [varianteFakePath('T', 'GG')];
    expect((await call('propor_vinculo_tabela', target)).blocked).toEqual([
      expect.stringMatching(/Nenhuma guia/),
    ]);
    delete docs['produtos/c'];
    expect((await call('propor_vinculo_tabela', target)).blocked).toEqual([
      expect.stringMatching(/variações de tamanho/),
    ]);
  });
});

describe('size charts without a Mercado Livre account', () => {
  const target = { integracaoId: undefined, produtoId: 'p', tabMediId: 'base' };
  function unlisted() {
    const f = fixture();
    delete f.docs['produtos/p/produtoMercadoLivre/a'];
    // Neither an account nor an answer from Mercado Livre exists here.
    delete f.docs['integracao/acc'];
    f.ctx.remote = undefined;
    return f;
  }
  it('lists and reads the ERP charts with the guides of every account', async () => {
    const { call, docs } = unlisted();
    docs['tabMedi/base']!.tabelasDeMedidasMercadoLivre = {
      zeta: { tabelas: [local] },
      acc: { tabelas: [sent] },
      broken: { tabelas: 'x' },
    };
    const found = await call('buscar_tabelas_medidas', { integracaoId: undefined });
    expect(found.preview.tabelas).toEqual([
      {
        tabMediId: 'base',
        nome: 'Base',
        codigo: null,
        guias: [
          {
            integracaoId: 'acc',
            chartIndex: 0,
            nome: 'Blusa',
            id: '501',
            dominio: 'MLB-T_SHIRTS',
          },
          { integracaoId: 'zeta', chartIndex: 0, nome: 'Blusa', id: null, dominio: 'MLB-T_SHIRTS' },
        ],
      },
    ]);
    const table = await call('obter_tabela_medidas', { integracaoId: null, tabMediId: 'base' });
    expect(table.preview).toMatchObject({
      integracaoId: null,
      fotos: 0,
      guias: [
        { integracaoId: 'acc', chartIndex: 0, rows: sent.rows },
        { integracaoId: 'zeta', chartIndex: 0, rows: local.rows },
      ],
    });
    expect(table.warnings).toEqual([expect.stringContaining('broken')]);
  });
  it('asks for the account wherever Mercado Livre is consulted', async () => {
    const { call } = unlisted();
    for (const [name, fields] of [
      ['buscar_tabelas_medidas', { origem: 'ml', dominio: 'MLB-T_SHIRTS' }],
      ['buscar_tabelas_medidas', { origem: 'especificacoes', dominio: 'MLB-T_SHIRTS' }],
      ['obter_tabela_medidas', { chartId: '501' }],
    ] as const) {
      expect(() => chartRead(name, fields)).toThrow(/Informe integracaoId/);
      await expect(call(name, { integracaoId: undefined, ...fields })).rejects.toThrow(
        /Informe integracaoId/,
      );
    }
    expect(chartRead('buscar_tabelas_medidas', {})).toBeUndefined();
    expect(chartRead('obter_tabela_medidas', { tabMediId: 'base' })).toBeUndefined();
    // An unusable account says how to go on without it.
    await expect(call('buscar_tabelas_medidas', {})).rejects.toThrow(/inativa.*omita integracaoId/);
    for (const name of [
      'propor_tabela_medidas',
      'propor_alteracao_tabela',
      'preparar_envio_tabela_ml',
    ])
      expect(marketplaceTools[name]!.schema.shape.integracaoId.safeParse(undefined).success).toBe(
        false,
      );
  });
  it('links an unlisted product by its size rows and says what was not checked', async () => {
    const { call, docs, tx } = unlisted();
    const result = await call('propor_vinculo_tabela', target);
    expect(result.blocked).toEqual([]);
    expect(result.warnings).toEqual([
      'O vínculo não republica anúncios.',
      expect.stringMatching(/sem consultar o Mercado Livre/),
    ]);
    expect(result.preview).toMatchObject({
      integracaoId: null,
      guias: [{ integracaoId: 'acc', cobertura: [{ produtoId: 'c', linha: 1, tamanho: 'P' }] }],
    });
    result.apply!();
    expect(tx.update).toHaveBeenCalledWith(
      { path: 'produtos/p' },
      { tabelaDeMedidasModaUid: 'documents/tabMedi/base', ultimaModificacao: expect.any(Number) },
    );
    await expect(call('propor_vinculo_tabela', { ...target, chartIndex: 0 })).rejects.toThrow(
      /Informe também integracaoId/,
    );
    docs['produtos/p']!.tabelaDeMedidasModaUid = 'documents/tabMedi/base';
    expect((await call('propor_vinculo_tabela', target)).blocked).toEqual([
      'O produto já usa esta tabela.',
    ]);
    // Near miss: the same option id under another size group is not this size.
    docs['produtos/p']!.tabelaDeMedidasModaUid = null;
    docs['produtos/c']!.variacoesUid = [varianteFakePath('OUTRO', 'P')];
    expect((await call('propor_vinculo_tabela', target)).blocked).toEqual([
      expect.stringMatching(/Nenhuma guia da tabela/),
    ]);
  });
  it('keeps blocking a product listed in any account', async () => {
    const { call, docs } = unlisted();
    docs['produtos/p/produtoMercadoLivre/a'] = { contaOuterRef: 'documents/integracao/outra' };
    for (const name of ['propor_vinculo_tabela', 'avaliar_compatibilidade_tabela'])
      expect((await call(name, target)).blocked).toEqual([
        expect.stringMatching(/tem anúncio no Mercado Livre \(conta outra\)/),
      ]);
    // A listing with no account is still a listing.
    docs['produtos/p/produtoMercadoLivre/a'] = {};
    expect((await call('propor_vinculo_tabela', target)).blocked).toHaveLength(1);
  });
});

describe('ML listing audit and edits', () => {
  it('uses local reads by default for discovery and allows scoped online checks only', () => {
    expect(chartRead('buscar_tabelas_medidas', { integracaoId })).toBeUndefined();
    expect(
      listingRead('auditar_anuncios', { integracaoId, produtoId: 'p', online: false }),
    ).toBeUndefined();
    expect(listingRead('propor_anuncio', { integracaoId, produtoId: 'p' })).toMatchObject({
      tipo: 'anuncios',
      produtoId: 'p',
    });
    expect(() =>
      chartRead('buscar_tabelas_medidas', { integracaoId, origem: 'ml', dominio: '../evil' }),
    ).toThrow();
  });
  it('rejects protected fields, invalid or read-only attributes and preserves untouched data', () => {
    const schema = marketplaceTools.propor_anuncio!.schema;
    expect(() =>
      schema.parse({ integracaoId, produtoId: 'p', motivo: 'fix', status: 'active' }),
    ).toThrow();
    expect(() => applyAttributes(null, [{ id: 'GENDER', value_id: 'x' }], categoria)).toThrow();
    expect(() =>
      applyAttributes(null, [{ id: 'GENDER', value_id: '1' }], {
        ...categoria,
        atributos: [{ ...categoria.atributos[0]!, readOnly: true }],
      }),
    ).toThrow();
    const old = { id: 'OLD', value_name: 'old' };
    expect(applyAttributes([old], [{ id: 'GENDER', value_id: '1' }], categoria)).toEqual([
      old,
      { id: 'GENDER', value_id: '1', value_name: 'Adulto' },
    ]);
  });
  it('stages an exact edit without changing status, item id, price or published information', async () => {
    const { tx, call } = fixture();
    const result = await call('propor_anuncio', {
      produtoId: 'p',
      linkDocId: 'a',
      motivo: 'Correção',
      title: 'Blusa feminina',
    });
    expect(tx.update).not.toHaveBeenCalled();
    result.apply!();
    expect(tx.update).toHaveBeenCalledWith(
      { path: 'produtos/p/produtoMercadoLivre/a' },
      { title: 'Blusa feminina', ultimaModificacao: expect.any(Number) },
    );
  });
  it('refuses changing a published title when sales are unverified', async () => {
    const { call, ctx, docs } = fixture();
    docs['produtos/p/produtoMercadoLivre/a'] = { ...link, id: 'MLB100' };
    ctx.remote = {
      ...remote,
      anuncios: [{ linkDocId: 'a', id: 'MLB100', pendencias: [], itens: [] }],
    };
    await expect(
      call('propor_anuncio', { produtoId: 'p', linkDocId: 'a', motivo: 'Correção', title: 'Nova' }),
    ).rejects.toThrow(/título/);
  });
  describe('attributes that define a published family', () => {
    const text = (id: string, name: string) => ({
      ...categoria.atributos[0]!,
      id,
      name,
      valueType: 'string',
      values: [],
      required: false,
    });
    const held = [{ id: 'MODEL', value_id: null, value_name: 'Conjunto Escolar' }];
    function family(id: string | null, agrupamento?: typeof held | null) {
      const f = fixture();
      f.docs['produtos/p/produtoMercadoLivre/a'] = {
        ...link,
        id,
        isUserProductModel: true,
        attributes: [...link.attributes!, { id: 'MODEL', value_name: 'Kit de 10 peças' }],
      };
      f.ctx.remote = {
        ...remote,
        categorias: [
          {
            ...categoria,
            atributos: [
              ...categoria.atributos,
              text('MODEL', 'Modelo'),
              text('MATERIAL', 'Material'),
            ],
          },
        ],
        anuncios: [{ linkDocId: 'a', id, pendencias: [], itens: [], agrupamento }],
      };
      const propose = (...attributes: { id: string; value_name: string }[]) =>
        f.call('propor_anuncio', {
          produtoId: 'p',
          linkDocId: 'a',
          motivo: 'Correção',
          attributes,
        });
      return { ...f, propose };
    }
    it('refuses a value Mercado Livre would not take, naming the one it holds', async () => {
      const { propose } = family('99', held);
      await expect(propose({ id: 'MODEL', value_name: 'Conjunto-Escolar' })).rejects.toThrow(
        /Modelo \(MODEL\).*"Conjunto Escolar"/,
      );
      await expect(
        family('99', [{ ...held[0]!, value_name: null as unknown as string }]).propose({
          id: 'MODEL',
          value_name: 'Novo',
        }),
      ).rejects.toThrow(/nenhum valor/);
    });
    it("takes ML's own value back, and any other attribute while the ERP still differs", async () => {
      expect(
        (await family('99', held).propose({ id: 'MODEL', value_name: 'Conjunto Escolar' })).preview,
      ).toMatchObject({
        depois: {
          attributes: expect.arrayContaining([
            expect.objectContaining({ id: 'MODEL', value_name: 'Conjunto Escolar' }),
          ]),
        },
      });
      await expect(
        family('99', held).propose({ id: 'MATERIAL', value_name: 'Algodão' }),
      ).resolves.toBeDefined();
    });
    it('does not restrict a draft, nor a backend that does not send the list yet', async () => {
      const novo = { id: 'MODEL', value_name: 'Outro' };
      await expect(family(null, held).propose(novo)).resolves.toBeDefined();
      await expect(family('99').propose(novo)).resolves.toBeDefined();
    });
    it('shows the list in the audit', async () => {
      expect(
        (await family('99', held).call('auditar_anuncios', { produtoId: 'p' })).preview,
      ).toMatchObject({ anuncios: [{ agrupamento: held }] });
    });
  });
});

describe('ML category research', () => {
  const base = categoria.atributos[0]!;
  const option = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: prefix + String(i),
      name: 'Valor ' + String(i),
    }));
  const full: NonNullable<MlPreflightResult['categorias']>[number] = {
    ...categoria,
    caminho: ['Roupas', 'Camisetas'],
    omitidos: [
      { id: 'COLOR', motivo: 'bloqueado' },
      { id: 'SIZE', motivo: 'bloqueado' },
      { id: 'GTIN', motivo: 'bloqueado' },
      { id: 'SELLER_SKU', motivo: 'derivado' },
      { id: 'SIZE_GRID_ID', motivo: 'tabela-de-medidas' },
      { id: 'INTERNAL_FLAG', motivo: 'oculto' },
    ],
    atributos: [
      base,
      { ...base, id: 'LANGUAGE', required: false, values: option('l', 103) },
      { ...base, id: 'MODEL', valueType: 'string', values: option('m', 60) },
      {
        ...base,
        id: 'CAPACITY',
        required: false,
        valueType: 'number_unit',
        values: [],
        allowedUnits: [{ id: 'mL', name: 'mL' }],
        defaultUnit: 'mL',
      },
      { ...base, id: 'LOCKED', readOnly: true },
    ],
  };
  const research = (f: ReturnType<typeof fixture>, extra: Partial<MlPreflightResult>) => {
    f.ctx.remote = { sellerId: 7, modeloUP: false, ...extra };
    return f;
  };

  it('asks for a text, one category or the roots, with no product, never both filters', () => {
    const read = (fields: Record<string, unknown>) =>
      categoryRead('buscar_categorias_ml', { integracaoId, ...fields });
    expect(read({})).toEqual({ tipo: 'categorias', termo: null, categoria: null });
    expect(read({ termo: ' vestido ' })).toMatchObject({ termo: 'vestido', categoria: null });
    expect(read({ categoria: 'MLB2' })).toMatchObject({ termo: null, categoria: 'MLB2' });
    for (const wrong of [
      { termo: 'vestido', categoria: 'MLB2' },
      { termo: 'v' },
      { categoria: '../evil' },
      { produtoId: 'p' },
    ])
      expect(() => read(wrong), JSON.stringify(wrong)).toThrow();
    expect(categoryRead('auditar_anuncios', { integracaoId })).toBeUndefined();
  });
  it('shows each suggestion with its full path, and only says final when it is known', async () => {
    const f = research(fixture(), {
      navegacao: {
        caminho: null,
        itens: [
          {
            category_id: 'MLB2',
            nome: 'Camisetas',
            caminho: ['Roupas', 'Camisetas'],
            leaf: true,
          },
          { category_id: 'MLB3', nome: 'Camisetas', caminho: null, leaf: null },
        ],
      },
    });
    const { preview } = await f.call('buscar_categorias_ml', { termo: 'camiseta' });
    expect(preview.categorias).toEqual([
      { category_id: 'MLB2', nome: 'Camisetas', caminho: 'Roupas > Camisetas', final: true },
      { category_id: 'MLB3', nome: 'Camisetas' },
    ]);
    expect(preview.aviso).toMatch(/caminho completo/);
    research(f, { navegacao: { caminho: null, itens: [] } });
    expect((await f.call('buscar_categorias_ml', { termo: 'xyz' })).preview.aviso).toMatch(
      /Nenhuma sugestão/,
    );
  });
  it('refuses another seller, an inactive account and an answer with no metadata', async () => {
    const f = research(fixture(), { sellerId: 8, categorias: [full] });
    await expect(f.call('buscar_categorias_ml', { categoria: 'MLB1234' })).rejects.toThrow(/conta/);
    research(f, { categorias: [full] });
    f.docs['integracao/acc'] = { ...f.docs['integracao/acc'], ativo: false };
    await expect(f.call('buscar_categorias_ml', { categoria: 'MLB1234' })).rejects.toThrow(
      /inativa/,
    );
    await expect(research(fixture(), {}).call('buscar_categorias_ml', {})).rejects.toThrow(
      /metadados/,
    );
  });
  it('keeps a closed list whole, cuts a long free-text list and says where the rest is edited', async () => {
    const f = research(fixture(), { categorias: [full] });
    const { preview } = await f.call('buscar_categorias_ml', { categoria: 'MLB1234' });
    const view = preview.categoria as ReturnType<typeof categoryView>;
    expect(view).toMatchObject({ caminho: 'Roupas > Camisetas', final: true, usaGuia: true });
    const by = new Map(view.atributos.map((a) => [a.id, a]));
    expect([...by.keys()]).toEqual(['GENDER', 'LANGUAGE', 'MODEL', 'CAPACITY']);
    expect(by.get('GENDER')).toEqual({
      id: 'GENDER',
      nome: 'Gênero',
      obrigatorio: true,
      tipo: 'lista',
      opcoes: [{ id: '1', nome: 'Adulto' }],
    });
    expect(by.get('LANGUAGE')?.opcoes).toHaveLength(103);
    expect(by.get('LANGUAGE')).not.toHaveProperty('totalOpcoes');
    expect(by.get('MODEL')).toMatchObject({ tipo: 'texto', totalOpcoes: 60 });
    expect(by.get('MODEL')?.opcoes).toHaveLength(50);
    expect(by.get('CAPACITY')).toMatchObject({ tipo: 'numeroComUnidade', unidades: ['mL'] });
    expect(view.naoEditaveis).toEqual([{ id: 'LOCKED', nome: 'Gênero', obrigatorio: true }]);
    // Hidden attributes are ML's business. BRAND is in neither list ML's projection gives.
    expect(JSON.stringify(view)).not.toContain('INTERNAL_FLAG');
    const where = (id: string) => view.preenchidosPeloErp.find((g) => g.ids.includes(id))?.onde;
    expect(where('COLOR')).toBe(where('SIZE'));
    expect(where('COLOR')).toMatch(/variações/);
    expect(where('GTIN')).toMatch(/GTIN/);
    expect(where('SELLER_SKU')).toMatch(/SKU/);
    expect(where('BRAND')).toMatch(/extraData\.marca/);
    expect(where('SIZE_GRID_ID')).toMatch(/propor_vinculo_tabela/);
  });
  it('accepts by name an option left out of the shown list, storing the ML value', () => {
    expect(applyAttributes(null, [{ id: 'MODEL', value_name: 'valor 59' }], full)).toEqual([
      expect.objectContaining({ id: 'MODEL', value_id: 'm59', value_name: 'Valor 59' }),
    ]);
  });
  it('takes a number with a unit as number plus unit or as an option id, never as the option name', () => {
    const base = full.atributos.find((x) => x.id === 'CAPACITY')!;
    const option = { ...base.values?.[0], id: '3681798', name: '355 mL' };
    const category = { ...full, atributos: [{ ...base, values: [option] }] };
    const save = (value: object) =>
      applyAttributes(null, [{ id: 'CAPACITY', ...value }], category as typeof full);
    expect(() => save({ value_name: '355 mL' })).toThrow(
      /Número inválido em CAPACITY\. Envie só o número em value_name e a unidade em unit_id, ou o id/,
    );
    expect(save({ value_id: '3681798' })).toEqual([
      expect.objectContaining({ id: 'CAPACITY', value_id: '3681798' }),
    ]);
    expect(save({ value_name: '355', unit_id: 'mL' })).toHaveLength(1);
  });
  it('refuses with every wrong attribute at once, naming where the product ones are edited', () => {
    const attempt = () =>
      applyAttributes(
        null,
        [
          { id: 'GENDER', value_id: 'x' },
          { id: 'COLOR', value_name: 'Azul' },
          { id: 'BRAND', value_name: 'Marca' },
          { id: 'INTERNAL_FLAG', value_name: 'x' },
          { id: 'LOCKED', value_id: '1' },
          { id: 'CAPACITY', value_name: '325', unit_id: 'kg' },
          { id: 'MODEL', value_name: 'Liso' },
          { id: 'MODEL', value_name: 'Outro' },
        ],
        full,
      );
    for (const text of [
      /Corrija os 7 problemas/,
      /Opção inválida em GENDER/,
      /Não envie COLOR no anúncio\. Vem das variações/,
      /Não envie BRAND no anúncio\. Vem da marca/,
      /não editável nesta categoria: INTERNAL_FLAG/,
      /não editável nesta categoria: LOCKED/,
      /Unidade inválida em CAPACITY/,
      /Atributo repetido: MODEL/,
    ])
      expect(attempt).toThrow(text);
    // One wrong attribute keeps its own message.
    expect(() => applyAttributes(null, [{ id: 'GENDER', value_id: 'x' }], full)).toThrow(
      /^Opção inválida em GENDER/,
    );
  });
  it('reads a category for a product with no listing and proposes a draft with it', async () => {
    const f = research(fixture(), { categorias: [full], anuncios: [] });
    delete f.docs['produtos/p/produtoMercadoLivre/a'];
    const audit = await f.call('auditar_anuncios', { produtoId: 'p', categoria: 'MLB1234' });
    expect(audit.preview).toMatchObject({
      anuncios: [],
      categorias: [{ category_id: 'MLB1234', final: true }],
    });
    expect(audit.warnings?.join(' ')).toMatch(/buscar_categorias_ml.*novo = true/);
    const proposal = {
      produtoId: 'p',
      novo: true,
      motivo: 'Novo anúncio',
      category_id: 'MLB1234',
      attributes: [{ id: 'GENDER', value_id: '1' }],
    };
    const result = await f.call('propor_anuncio', proposal);
    // ⚠️ Stored in the proposal and compared at approval: a new wording would turn
    // every open listing proposal into a conflict.
    expect(result.preview.pendencias).toEqual([
      'Atributo obrigatório: MODEL',
      'Atributo obrigatório: LOCKED',
    ]);
    expect(result.preview.depois).toMatchObject({ category_id: 'MLB1234' });
    expect(f.tx.create).not.toHaveBeenCalled();
    research(f, { categorias: [{ ...full, leaf: false, atributos: [] }], anuncios: [] });
    await expect(f.call('propor_anuncio', proposal)).rejects.toThrow(/buscar_categorias_ml/);
  });
});
