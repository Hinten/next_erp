import { FieldPath } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  grupoDeVariacoesCollection,
  mlChartSyncCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import { contaRefForms } from '@delfrance/data/admin/produtos';
import {
  grupoOuterRef,
  idFromRefOrNull,
  mlSizeChartWriteSchema,
  mlSizeChartsForConta,
  resolveSizeChart,
  TIPO_VARIACAO,
  toOuterRef,
  varianteFakePath,
  type MlSizeChart,
} from '@delfrance/schemas';
import {
  duplicateChart,
  chartMatchingAttributes,
  findChartRow,
  mlChartFilters,
  mlChartId,
  mlDocumentId,
  mlDomain,
  mlStrictChart,
  type MlPreflight,
  type MlPreflightResult,
} from '@delfrance/schemas/mercado-livre';
import { edit, productFamily, readTable, see, verifiedAccount } from './mlCommon';
import { checkSent, validateGuide } from './mlChartValidation';
import { McpError, type Tool, type ToolContext, type ToolResult } from './types';

const chartIndex = z.number().int().min(0).max(200);
const account = z.strictObject({ integracaoId: mlDocumentId });
const lookup = account.extend({ tabMediId: mlDocumentId.nullish(), chartId: mlChartId.nullish() });
const search = account.extend({
  origem: z.enum(['erp', 'ml', 'especificacoes']).default('erp'),
  nome: z.string().trim().min(1).max(255).nullish(),
  codigo: z.string().trim().min(1).max(255).nullish(),
  dominio: mlDomain.nullish(),
  atributos: mlChartFilters.default([]),
  medida: mlStrictChart.shape.tipo.nullish(),
  offset: z.number().int().min(0).max(5000).default(0),
  limite: z.number().int().min(1).max(10).default(10),
});
const reviewed = account.extend({
  fonte: z.string().trim().min(1).max(4000).nullish(),
  uploadId: z.uuid().nullish(),
});
const prepare = reviewed.extend({ tabMediId: mlDocumentId, chartIndex });
const create = reviewed.extend({
  grupoId: mlDocumentId,
  nome: z.string().trim().min(1).max(255),
  codigo: z.string().trim().min(1).max(255).nullish(),
  descricao: z.string().trim().min(1).max(1000).nullish(),
  guia: mlStrictChart.nullish(),
  importarChartId: mlChartId.nullish(),
  mapeamento: z
    .array(z.strictObject({ rowId: z.string().regex(/^\d+:\d+$/), varianteId: mlDocumentId }))
    .min(1)
    .max(100)
    .nullish(),
});
const change = prepare.extend({
  grupoId: mlDocumentId,
  guia: mlStrictChart,
  modo: z.enum(['automatico', 'copiar', 'alterar']).default('automatico'),
});
const link = account.extend({
  produtoId: mlDocumentId,
  tabMediId: mlDocumentId,
  chartIndex: chartIndex.nullish(),
});
type Edit = z.infer<typeof create> | z.infer<typeof change>;

export function chartRead(
  name: string,
  input: Record<string, unknown>,
): MlPreflight['consulta'] | undefined {
  if (name === 'buscar_tabelas_medidas') {
    const r = search.parse(input);
    if (r.origem === 'erp') return;
    if (!r.dominio || r.nome || r.codigo)
      throw new McpError(
        'Para consultar o Mercado Livre, use um domínio MLB em vez de nome ou código.',
      );
    const fields = { dominio: r.dominio, atributos: r.atributos };
    return r.origem === 'ml'
      ? { tipo: 'buscar', ...fields, offset: r.offset, limite: r.limite }
      : { tipo: 'grade', ...fields, medida: r.medida ?? null };
  }
  if (name === 'obter_tabela_medidas') {
    const r = lookup.parse(input);
    if (r.chartId) return { tipo: 'guia', chartId: r.chartId };
  }
  if (name === 'propor_tabela_medidas' || name === 'propor_alteracao_tabela') {
    const r = name === 'propor_tabela_medidas' ? create.parse(input) : change.parse(input);
    if ('importarChartId' in r && r.importarChartId)
      return { tipo: 'guia', chartId: r.importarChartId };
    if (!r.guia) throw new McpError('Informe uma guia ou um identificador de importação.');
    return {
      tipo: 'grade',
      dominio: r.guia.domain_id,
      atributos: r.guia.attributes,
      medida: r.guia.tipo,
    };
  }
  if (name === 'preparar_envio_tabela_ml') {
    const { tabMediId, chartIndex } = prepare.parse(input);
    return { tipo: 'envio', tabMediId, chartIndex };
  }
  return;
}

async function sizes(ctx: ToolContext, grupoId: string) {
  const row = await ctx.tx.get(
    grupoDeVariacoesCollection.docRef(ctx.db, {}, mlDocumentId.parse(grupoId)),
  );
  const grupo = grupoDeVariacoesCollection.parse(row.data());
  if (grupo.tipo !== TIPO_VARIACAO.tamanho || !grupo.variacoes?.length)
    throw new McpError('Selecione um grupo de tamanhos com variações.');
  return grupo.variacoes.map(({ id, nome }) => ({ id, nome }));
}

async function unlocked(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  const control = await ctx.tx.get(
    mlChartSyncCollection.docRef(ctx.db, { tabMediId }, integracaoId),
  );
  if (control.exists && mlChartSyncCollection.parse(control.data()).activeId)
    throw new McpError('Há um envio pendente nesta conta. Retome a operação na tela Medidas.');
}

// Only these two ref spellings are written/read by the ERP. Caps stop a popular table from
// turning an on-demand review into an unbounded scan. A truncated preview cannot authorize edits.
async function impact(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  const path = 'tabMedi/' + tabMediId;
  const impacto = [];
  let incompleto = false;
  const rows = await ctx.tx.get(
    produtoCollection
      .ref(ctx.db, {})
      .where('tabelaDeMedidasModaUid', 'in', [path, toOuterRef(path)])
      .orderBy(FieldPath.documentId())
      .select('nome')
      .limit(21),
  );
  for (const row of rows.docs.slice(0, 20)) {
    const links = await ctx.tx.get(
      produtoMercadoLivreLinkCollection
        .ref(ctx.db, { produtoId: row.id })
        .where('contaOuterRef', 'in', contaRefForms(integracaoId))
        .select('id')
        .limit(11),
    );
    incompleto ||= links.size > 10;
    impacto.push({
      produtoId: row.id,
      nome: row.get('nome') ?? null,
      anuncios: links.docs
        .slice(0, 10)
        .map((l) => String(l.get('id') || l.id))
        .sort(),
    });
  }
  return { impacto, incompleto: incompleto || rows.size > 20 };
}

function source(r: z.infer<typeof reviewed>) {
  return { uploadId: r.uploadId ?? null, evidencias: r.fonte ? [{ texto: r.fonte }] : [] };
}
export function importedGuide(
  raw: MlSizeChart,
  mapping: NonNullable<z.infer<typeof create>['mapeamento']>,
  grupoId: string,
) {
  const map = new Map(mapping.map(({ rowId, varianteId }) => [rowId, varianteId]));
  if (
    map.size !== mapping.length ||
    map.size !== raw.rows?.length ||
    new Set(map.values()).size !== map.size
  )
    throw new McpError('Mapeie cada linha da guia a um tamanho distinto.');
  return {
    ...raw,
    grupoDeVariacoesUid: grupoOuterRef(grupoId),
    rows: raw.rows.map((row) => {
      const variante = row.id ? map.get(row.id) : null;
      if (!variante) throw new McpError('Linha sem correspondência explícita.');
      return { ...row, varianteUid: varianteFakePath(grupoId, variante) };
    }),
  };
}

export function editedGuide(
  guia: z.infer<typeof mlStrictChart>,
  grupoId: string,
  before: MlSizeChart | null,
  copy: boolean,
) {
  const base = copy && before ? duplicateChart(before) : before;
  const chart = mlSizeChartWriteSchema.parse({
    ...base,
    ...guia,
    id: base?.id ?? null,
    grupoDeVariacoesUid: grupoOuterRef(grupoId),
    main_attribute: copy ? [] : (base?.main_attribute ?? []),
    rows: guia.rows.map(({ varianteId, attributes }) => {
      const varianteUid = varianteFakePath(grupoId, varianteId);
      const row = base?.rows?.find((r) => r.varianteUid === varianteUid);
      return {
        ...row,
        id: row?.id ?? null,
        varianteUid,
        attributes,
        sizeCalculado: row?.sizeCalculado ?? null,
      };
    }),
  });
  if (base?.id) checkSent(base, chart);
  return chart;
}

function validation(
  chart: MlSizeChart,
  remote: MlPreflightResult | null,
  variantes: Awaited<ReturnType<typeof sizes>>,
  grupoId: string,
) {
  if (!remote?.grade)
    throw new McpError('Consulte a especificação atual do domínio no Mercado Livre.');
  return validateGuide(chart, remote.grade, new Set(variantes.map((v) => v.id)), grupoId);
}
const unsafe =
  'O impacto excede vinte produtos ou dez anúncios por produto. Duplique a tabela para continuar.';
const sharedWarning = 'Conferi os produtos e anúncios que compartilham esta tabela.';
const providerWarning = 'Uma guia enviada pode afetar anúncios já ativos, inclusive fora do ERP.';
async function proposal(ctx: ToolContext, r: Edit): Promise<ToolResult> {
  const { integracaoId, grupoId } = r;
  const remote = await verifiedAccount(ctx, integracaoId);
  const variantes = await sizes(ctx, grupoId);
  const origin = 'tabMediId' in r ? r : null;
  const table = origin ? await readTable(ctx, origin.tabMediId, integracaoId) : null;
  const before = origin ? (table?.charts[origin.chartIndex] ?? null) : null;
  if (origin && (!before || before.exclusaoSolicitadaEm != null))
    throw new McpError('Guia inexistente ou em exclusão.');
  const { impacto, incompleto } = origin
    ? await impact(ctx, origin.tabMediId, integracaoId)
    : { impacto: [], incompleto: false };
  const shared = incompleto || impacto.length > 1 || impacto.some((p) => p.anuncios.length > 1);
  const copy =
    !!origin &&
    (origin.modo === 'copiar' || (origin.modo === 'automatico' && (shared || !!before?.id)));
  const update = origin && !copy ? origin : null;
  const tabMediId = update?.tabMediId ?? ctx.id;
  const index = update?.chartIndex ?? 0;
  const ref = tabelaDeMedidasCollection.docRef(ctx.db, {}, tabMediId);
  if (update) await unlocked(ctx, tabMediId, integracaoId);
  else if ((await ctx.tx.get(ref)).exists)
    throw new McpError('Já existe uma tabela com este identificador.');
  const confirmations: string[] = [];
  const importing = 'importarChartId' in r && !!r.importarChartId;
  let chart: MlSizeChart;
  if (importing) {
    if (r.guia || !r.mapeamento || !remote?.guia || remote.guia.id !== r.importarChartId)
      throw new McpError(
        'Importe a guia original com todas as linhas mapeadas, sem alterar os dados do ML.',
      );
    chart = importedGuide(remote.guia, r.mapeamento, grupoId);
    confirmations.push(
      'Conferi os vínculos entre todas as linhas do Mercado Livre e os tamanhos do ERP.',
    );
  } else {
    if (!r.guia || ('mapeamento' in r && r.mapeamento))
      throw new McpError('Informe a guia da tabela.');
    chart = editedGuide(r.guia, grupoId, before, copy);
  }
  const {
    warnings,
    blocked,
    confirmations: progress,
  } = validation(chart, remote, variantes, grupoId);
  if (!importing && !r.fonte && !r.uploadId)
    blocked.push('Anexe a foto ou transcreva a fonte das medidas. Não estime valores.');
  if (incompleto && update) blocked.push(unsafe);
  if (shared && update) confirmations.push(sharedWarning);
  confirmations.push(...progress);
  if (copy)
    warnings.push(
      'Será criada uma tabela independente, sem copiar fotos, IDs publicados ou vínculos de produtos.',
    );
  if (chart.id) warnings.push(providerWarning);
  if (!importing) confirmations.push('Verifiquei cada medida com a fonte fornecida.');
  const data = tabelaDeMedidasCollection.parse({
    nome: 'nome' in r ? r.nome : chart.nome,
    codigo: 'codigo' in r ? (r.codigo ?? null) : null,
    descricao: 'descricao' in r ? (r.descricao ?? null) : null,
    tabelasDeMedidasMercadoLivre: { [integracaoId]: { tabelas: [chart] } },
    dataCadastro: ctx.now,
    ultimaModificacao: ctx.now,
  });
  const preview = {
    tabMediId,
    integracaoId,
    sellerId: remote?.sellerId,
    chartIndex: index,
    antes: before,
    depois: chart,
    ...source(r),
    impacto,
    incompleto,
    variantes,
    cadastro: update ? null : { nome: data.nome, codigo: data.codigo, descricao: data.descricao },
    copiarDe: copy ? origin?.tabMediId : null,
    versao: remote?.versao ?? null,
  };
  return {
    preview,
    confirmations,
    warnings,
    blocked,
    links: ['/medidas/' + tabMediId],
    apply: () => {
      const now = Date.now();
      if (update && table) {
        const charts = table.charts.slice();
        charts[index] = chart;
        ctx.tx.update(
          ref,
          new FieldPath('tabelasDeMedidasMercadoLivre', integracaoId, 'tabelas'),
          charts,
          'ultimaModificacao',
          now,
        );
      } else ctx.tx.create(ref, { ...data, ultimaModificacao: now, dataCadastro: now });
    },
  };
}

async function prepareSend(ctx: ToolContext, r: z.infer<typeof prepare>): Promise<ToolResult> {
  const { tabMediId, chartIndex, integracaoId } = r;
  const remote = await verifiedAccount(ctx, integracaoId);
  const { charts } = await readTable(ctx, tabMediId, integracaoId);
  await unlocked(ctx, tabMediId, integracaoId);
  const chart = mlSizeChartWriteSchema.parse(charts[chartIndex]);
  const grupoId = idFromRefOrNull(chart.grupoDeVariacoesUid);
  if (chart.exclusaoSolicitadaEm != null || !grupoId)
    throw new McpError('Guia em exclusão ou sem grupo de tamanhos.');
  if ((remote?.guia?.id ?? null) !== (chart.id ?? null) || (chart.id && !remote?.versao))
    throw new McpError('Guia alterada durante a consulta.');
  if (remote?.guia) checkSent(remote.guia, chart, true);
  const variantes = await sizes(ctx, grupoId);
  const {
    warnings,
    blocked,
    confirmations: progress,
  } = validation(chart, remote, variantes, grupoId);
  const { impacto, incompleto } = await impact(ctx, tabMediId, integracaoId);
  if (incompleto) blocked.push(unsafe);
  const confirmations = ['Revisei todas as linhas e autorizo o envio desta guia ao Mercado Livre.'];
  confirmations.push(...progress);
  if (impacto.length || chart.id) confirmations.push(sharedWarning);
  if (chart.id) warnings.push(providerWarning);
  return {
    preview: {
      tabMediId,
      integracaoId,
      sellerId: remote?.sellerId,
      chartIndex,
      antes: remote?.guia ?? null,
      depois: chart,
      ...source(r),
      impacto,
      incompleto,
      variantes,
    },
    blocked,
    warnings,
    confirmations,
    links: ['/medidas/' + tabMediId],
    send: {
      tabMediId,
      integracaoId,
      chartIndex,
      chart,
      operationId: ctx.id,
      reviewedBaseline: remote?.versao ?? null,
    },
  };
}

async function compatibility(
  ctx: ToolContext,
  r: z.infer<typeof link>,
  propose: boolean,
): Promise<ToolResult> {
  const { tabMediId, integracaoId, produtoId } = r;
  const remote = await verifiedAccount(ctx, integracaoId);
  const { charts } = await readTable(ctx, tabMediId, integracaoId);
  const { parent, produto, links, children } = await productFamily(ctx, produtoId, integracaoId);
  const blocked: string[] = [];
  if (!links.length)
    blocked.push('Produto sem anúncio nesta conta. Cadastre um rascunho com categoria.');
  if (!children.length) blocked.push('Produto sem variações para conferir os tamanhos.');
  const compatibilidade = links.map(({ linkDocId, link }) => {
    const meta = remote?.categorias?.find((c) => c.category_id === link.category_id);
    const result = resolveSizeChart(charts, meta?.dominio ?? null, link.attributes);
    const chart = result.chart;
    const candidatas = charts
      .flatMap((candidate, index) => {
        if (!candidate.id || candidate.domain_id !== meta?.dominio) return [];
        const correspondencias = chartMatchingAttributes(candidate, link.attributes);
        const cobertas = children.filter((child) =>
          findChartRow(candidate, child.produto.variacoesUid ?? []),
        ).length;
        return [
          {
            chartIndex: index,
            guia: candidate.id,
            correspondencias,
            cobertas,
            total: children.length,
            exclusao: candidate.exclusaoSolicitadaEm != null,
          },
        ];
      })
      .sort((a, b) => b.correspondencias - a.correspondencias);
    const checked = remote?.guiasVinculo?.find((v) => v.guia.id === chart?.id);
    if (!meta?.leaf || !meta.usaGuia || !chart || chart.exclusaoSolicitadaEm != null)
      blocked.push(linkDocId + ' · ' + (result.motivo ?? 'categoria ou guia incompatível'));
    if (
      chart &&
      (!checked ||
        checked.guia.domain_id !== chart.domain_id ||
        checked.guia.main_attribute_id !== chart.main_attribute_id)
    )
      blocked.push(linkDocId + ' · guia não confirmada no Mercado Livre.');
    if (
      chart &&
      r.chartIndex == null &&
      candidatas.length > 1 &&
      candidatas[0]!.correspondencias === candidatas[1]!.correspondencias
    )
      blocked.push(
        linkDocId + ' · há empate. Confira e indique o índice da guia selecionada pelo ERP.',
      );
    if (chart && r.chartIndex != null && chart !== charts[r.chartIndex])
      blocked.push(linkDocId + ' · o ERP selecionaria outra guia.');
    const cobertura = children.map((child) => {
      const refs = child.produto.variacoesUid ?? [];
      const matching = chart?.rows?.filter((row) => findChartRow({ rows: [row] }, refs)) ?? [];
      const row = chart ? findChartRow(chart, refs) : null;
      const actual = checked?.guia.rows?.find((v) => v.id === row?.rowId);
      const size = actual?.sizeCalculado ?? actual?.attributes?.find((a) => a.id === 'SIZE');
      if (
        !row ||
        !row.size ||
        !row.rowId.startsWith(chart?.id + ':') ||
        matching.length !== 1 ||
        !size ||
        (row.size.value_id
          ? row.size.value_id !== size.value_id
          : !row.size.value_name || row.size.value_name !== size.value_name)
      )
        blocked.push(linkDocId + ' · confira a linha da variação ' + child.id);
      return { produtoId: child.id, variacoes: refs, linha: row };
    });
    return {
      linkDocId,
      id: link.id ?? null,
      categoria: link.category_id ?? null,
      dominio: meta?.dominio ?? null,
      guia: chart?.id ?? null,
      versaoML: checked?.versao ?? null,
      versaoERP: chart ? createHash('sha256').update(JSON.stringify(chart)).digest('hex') : null,
      candidatas,
      cobertura,
    };
  });
  const depois = toOuterRef('tabMedi/' + tabMediId);
  const antes = produto.tabelaDeMedidasModaUid ?? null;
  if (propose) {
    await unlocked(ctx, tabMediId, integracaoId);
    if (antes === depois) blocked.push('O produto já usa esta tabela.');
  }
  return {
    preview: {
      produtoId,
      tabMediId,
      integracaoId,
      sellerId: remote?.sellerId,
      antes,
      depois,
      compatibilidade,
    },
    blocked,
    confirmations: propose
      ? ['A tabela vale para todo o produto, inclusive nas outras contas e canais.']
      : [],
    warnings: ['O vínculo não republica anúncios. Só esta conta foi verificada.'],
    links: ['/produtos/' + produtoId, '/medidas/' + tabMediId],
    ...(propose
      ? {
          apply: () => {
            ctx.tx.update(parent.ref, {
              tabelaDeMedidasModaUid: depois,
              ultimaModificacao: Date.now(),
            });
          },
        }
      : {}),
  };
}

export const chartTools: Record<string, Tool> = {
  buscar_tabelas_medidas: {
    kind: 'read',
    permissions: see,
    schema: search,
    description:
      'Pesquise primeiro no ERP por prefixo de nome, código ou últimas alterações. Use origem ml para guias próprias ou especificacoes para descobrir filtros e colunas do domínio.',
    async run(ctx, raw) {
      const r = search.parse(raw);
      const remote = await verifiedAccount(ctx, r.integracaoId);
      if (r.origem !== 'erp') {
        const result = r.origem === 'ml' ? remote?.busca : remote?.grade;
        if (!result) throw new McpError('Consulta do Mercado Livre indisponível.');
        return { preview: { origem: r.origem, ...result } };
      }
      if ((r.nome && r.codigo) || r.offset || r.dominio || r.medida || r.atributos.length)
        throw new McpError('No ERP filtre pelo código ou prefixo do nome.');
      const ref = tabelaDeMedidasCollection.ref(ctx.db, {});
      const query = r.nome
        ? ref
            .orderBy('nome')
            .startAt(r.nome)
            .endAt(r.nome + '\uf8ff')
        : r.codigo
          ? ref.where('codigo', '==', r.codigo)
          : ref.orderBy('ultimaModificacao', 'desc');
      const rows = await ctx.tx.get(
        query.select('nome', 'codigo', 'tabelasDeMedidasMercadoLivre').limit(r.limite + 1),
      );
      return {
        preview: {
          origem: r.origem,
          mais: rows.size > r.limite,
          tabelas: rows.docs.slice(0, r.limite).map((doc) => ({
            tabMediId: doc.id,
            nome: doc.get('nome') ?? null,
            codigo: doc.get('codigo') ?? null,
            guias: mlSizeChartsForConta(
              doc.get('tabelasDeMedidasMercadoLivre'),
              r.integracaoId,
            ).map((g, index) => ({
              chartIndex: index,
              nome: g.nome ?? null,
              id: g.id ?? null,
              dominio: g.domain_id ?? null,
            })),
          })),
        },
      };
    },
  },
  obter_tabela_medidas: {
    kind: 'read',
    permissions: see,
    schema: lookup,
    description:
      'Leia uma tabela do ERP (tabMediId) ou uma guia própria do Mercado Livre (chartId) para conferir as medidas e mapear os tamanhos.',
    async run(ctx, raw) {
      const { integracaoId, tabMediId, chartId } = lookup.parse(raw);
      if (!!tabMediId === !!chartId)
        throw new McpError('Informe um identificador do ERP ou do Mercado Livre.');
      const remote = await verifiedAccount(ctx, integracaoId);
      if (tabMediId) {
        const { tabela, charts } = await readTable(ctx, tabMediId, integracaoId);
        return {
          preview: {
            tabMediId,
            integracaoId,
            nome: tabela.nome,
            codigo: tabela.codigo,
            descricao: tabela.descricao,
            guias: charts,
            ...(await impact(ctx, tabMediId, integracaoId)),
          },
        };
      }
      if (remote?.guia?.id !== chartId) throw new McpError('Guia indisponível.');
      return { preview: { integracaoId, guia: remote?.guia, grade: remote?.grade } };
    },
  },
  avaliar_compatibilidade_tabela: {
    kind: 'read',
    permissions: see,
    schema: link,
    description: 'Confira a seleção do ERP e o vínculo por variação de todos os anúncios da conta.',
    run: (ctx, raw) => compatibility(ctx, link.parse(raw), false),
  },
  propor_vinculo_tabela: {
    kind: 'proposal',
    permissions: edit,
    schema: link,
    description:
      'Proponha associar ao produto uma tabela com guias enviadas e cobertura completa dos anúncios da conta.',
    run: (ctx, raw) => compatibility(ctx, link.parse(raw), true),
  },
  propor_tabela_medidas: {
    kind: 'proposal',
    permissions: edit,
    schema: create,
    description:
      'Proponha uma tabela com medidas transcritas de uma fonte, ou importe uma guia própria com importarChartId e mapeamento explícito de cada rowId a varianteId. Sem envio.',
    run: (ctx, raw) => proposal(ctx, create.parse(raw)),
  },
  propor_alteracao_tabela: {
    kind: 'proposal',
    permissions: edit,
    schema: change,
    description:
      'Proponha a grade completa com evidência. Copia por padrão tabelas compartilhadas ou enviadas. Use modo alterar apenas para edições intencionais e compatíveis.',
    run: (ctx, raw) => proposal(ctx, change.parse(raw)),
  },
  preparar_envio_tabela_ml: {
    kind: 'proposal',
    permissions: edit | PERM.integracao.write,
    schema: prepare,
    description:
      'Confira uma guia local salva e prepare o envio. Somente a revisão humana no ERP pode enviar. Não publique anúncios.',
    run: (ctx, raw) => prepareSend(ctx, prepare.parse(raw)),
  },
};
