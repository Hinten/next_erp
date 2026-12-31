import { FieldPath, type DocumentReference, type Firestore } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { lerTabelaDeMedidas } from '@delfrance/data/admin/catalogo';
import {
  grupoDeVariacoesCollection,
  mlChartSyncCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import { readChartImpact as impact } from '@delfrance/data/admin/produtos';
import {
  grupoOuterRef,
  idFromRefOrNull,
  mlSizeChartWriteSchema,
  mlSizeChartsForConta,
  mlSizeChartsForContaSchema,
  parseFakePath,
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
import {
  edit,
  listedInAccount,
  listingAccounts,
  parentAndChildren,
  productFamily,
  readTable,
  verifiedAccount,
} from './mlCommon';
import { McpError, type Tool, type ToolContext, type ToolResult } from './types';
import { checkSent, validateGuide } from './mlChartValidation';

const chartIndex = z.number().int().min(0).max(200);
const account = z.strictObject({ integracaoId: mlDocumentId });
/**
 * A size chart is an ERP record, and the product screen picks one without any
 * account. An account only narrows a read or a link to its guides and listings.
 */
const optionalAccount = z.strictObject({ integracaoId: mlDocumentId.nullish() });
const lookup = optionalAccount.extend({
  tabMediId: mlDocumentId.nullish(),
  chartId: mlChartId.nullish(),
});
const search = optionalAccount.extend({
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
const link = optionalAccount.extend({
  produtoId: mlDocumentId,
  tabMediId: mlDocumentId,
  chartIndex: chartIndex.nullish(),
});
/** The size chart a NEW product is created with (`propor_produto.tabelaMedidas`). */
export const productChart = optionalAccount.extend({
  tabMediId: mlDocumentId,
  chartIndex: chartIndex.nullish(),
});
type Edit = z.infer<typeof create> | z.infer<typeof change>;

const semConta = ' Para usar só os dados do ERP, omita integracaoId.';
function requireAccountId(integracaoId: string | null | undefined) {
  if (!integracaoId)
    throw new McpError(
      'Informe integracaoId: esta consulta é feita no Mercado Livre. Sem conta, use as tabelas do ERP (origem erp ou tabMediId).',
    );
  return integracaoId;
}

export function chartRead(
  name: string,
  input: Record<string, unknown>,
): MlPreflight['consulta'] | undefined {
  if (name === 'buscar_tabelas_medidas') {
    const r = search.parse(input);
    if (r.origem === 'erp') return;
    requireAccountId(r.integracaoId);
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
    if (r.chartId) {
      requireAccountId(r.integracaoId);
      return { tipo: 'guia', chartId: r.chartId };
    }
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

async function sendPending(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  const control = await ctx.tx.get(
    mlChartSyncCollection.docRef(ctx.db, { tabMediId }, integracaoId),
  );
  return control.exists && !!mlChartSyncCollection.parse(control.data()).activeId;
}
async function unlocked(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  if (await sendPending(ctx, tabMediId, integracaoId))
    throw new McpError('Há um envio pendente nesta conta. Retome a operação na tela Medidas.');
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
    ? await impact(ctx, origin.tabMediId, integracaoId, FieldPath.documentId())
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
  if (!remote) throw new McpError('Não foi possível confirmar o vendedor da guia.');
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
  const { impacto, incompleto } = await impact(
    ctx,
    tabMediId,
    integracaoId,
    FieldPath.documentId(),
  );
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
      reviewedSellerId: remote.sellerId,
      reviewedBaseline: remote?.versao ?? null,
    },
  };
}

/** Content hash of one stored guide, so a review notices any edit to it. */
const chartVersion = (chart: MlSizeChart) =>
  createHash('sha256').update(JSON.stringify(chart)).digest('hex');
const wholeProduct = 'A tabela vale para todo o produto, inclusive nas outras contas e canais.';
type Member = { id: string; variacoesUid?: readonly string[] | null };

const sizelessProduct = 'Cadastre as variações de tamanho do produto para vincular a tabela.';
function memberSizes(members: readonly Member[]) {
  const sizes = members.map((m) => ({
    id: m.id,
    paths: (m.variacoesUid ?? []).flatMap((uid) => parseFakePath(uid) ?? []),
  }));
  return { sizes, sizeless: !sizes.length || sizes.some((s) => !s.paths.length) };
}
const usableGuides = (charts: readonly MlSizeChart[]) =>
  charts.flatMap((c, i) => (c.exclusaoSolicitadaEm == null ? [i] : []));

/** The row of one guide each member matches, by size group and option. */
function guideCoverage(
  chart: MlSizeChart,
  chartIndex: number,
  sizes: ReturnType<typeof memberSizes>['sizes'],
) {
  const main = chart.main_attribute_id ?? 'SIZE';
  const cobertura = sizes.map(({ id, paths }) => {
    const matches = (chart.rows ?? []).flatMap((row, n) => {
      const at = row.varianteUid ? parseFakePath(row.varianteUid) : null;
      return at && paths.some((p) => p.grupoId === at.grupoId && p.varianteId === at.varianteId)
        ? [{ row, n }]
        : [];
    });
    const hit = matches.length === 1 ? matches[0]! : null;
    const cell =
      hit?.row.attributes?.find((a) => a.id === main) ??
      hit?.row.sizeCalculado ??
      hit?.row.attributes?.find((a) => a.id === 'SIZE');
    return {
      produtoId: id,
      linha: hit ? hit.n + 1 : null,
      tamanho: cell?.value_name ?? cell?.value_id ?? null,
    };
  });
  return {
    chartIndex,
    nome: chart.nome ?? null,
    guia: chart.id ?? null,
    dominio: chart.domain_id ?? null,
    enviada: !!chart.id,
    cobertura,
    completa: cobertura.every((c) => c.linha != null),
    // Rows and sizes alone hide a changed measurement: approval compares this too.
    versaoERP: chartVersion(chart),
  };
}

/**
 * Size coverage of a product with no listing in the account (a new product, or one
 * not yet listed). Without a listing there is no category domain to pick a guide,
 * no ML confirmation and no sent row to compare, so only the stored rows apply:
 * every member must match exactly one row of the guide by size group and option.
 * Row ids are not required, so a guide not yet sent still counts (with a warning).
 */
export function sizeCoverage(
  charts: readonly MlSizeChart[],
  index: number | null | undefined,
  members: readonly Member[],
) {
  const blocked: string[] = [];
  const warnings: string[] = [];
  const { sizes, sizeless } = memberSizes(members);
  if (sizeless) blocked.push(sizelessProduct);
  const chosen = index != null ? charts[index] : null;
  if (index != null && (!chosen || chosen.exclusaoSolicitadaEm != null))
    blocked.push('Guia inexistente ou em exclusão.');
  const indexes =
    index != null
      ? chosen && chosen.exclusaoSolicitadaEm == null
        ? [index]
        : []
      : usableGuides(charts);
  if (index == null && !indexes.length) blocked.push('A tabela não tem guias nesta conta.');
  const guias = indexes.map((i) => {
    const chart = charts[i]!;
    const guia = guideCoverage(chart, i, sizes);
    const missing = guia.cobertura.filter((c) => c.linha == null).map((c) => c.produtoId);
    const nome = chart.nome ?? 'guia ' + String(i);
    // A sizeless product was already reported once above.
    if (missing.length && !sizeless) {
      if (index != null)
        blocked.push(
          'A guia ' + nome + ' não tem exatamente uma linha para: ' + missing.join(', ') + '.',
        );
      else
        warnings.push(
          'A guia ' +
            nome +
            ' não cobre todas as variações. O domínio da categoria do anúncio decide qual guia o Mercado Livre usa.',
        );
    }
    if (!chart.id)
      warnings.push(
        'A guia ' + nome + ' ainda não foi enviada ao Mercado Livre. Envie-a antes de publicar.',
      );
    return guia;
  });
  if (!sizeless && index == null && guias.length && !guias.some((g) => g.completa))
    blocked.push('Nenhuma guia desta conta tem uma linha para cada variação.');
  return { guias, blocked, warnings };
}

/**
 * Every account's stored guides, sorted by account: approval compares the output,
 * and the order of a Firestore map's keys is not part of what the operator reviewed.
 */
function storedGuides(map: Record<string, unknown> | null | undefined) {
  const contas: { integracaoId: string; charts: MlSizeChart[] }[] = [];
  const ilegiveis: string[] = [];
  for (const integracaoId of Object.keys(map ?? {}).sort()) {
    const parsed = mlSizeChartsForContaSchema.safeParse(map?.[integracaoId] ?? {});
    if (parsed.success) contas.push({ integracaoId, charts: parsed.data.tabelas ?? [] });
    else ilegiveis.push(integracaoId);
  }
  return { contas, ilegiveis };
}

/**
 * Size coverage when no account was given. No account is picked: every stored guide
 * is checked and shown under its own account. One complete guide in any account is
 * enough, because the sizes are then known to fit the table; accounts it does not
 * fit are warned about. A table with no guide has no rows to check, so it is
 * accepted as the product screen accepts it, and the warning says so.
 */
export function storedCoverage(
  map: Record<string, unknown> | null | undefined,
  members: readonly Member[],
) {
  const { sizes, sizeless } = memberSizes(members);
  const { contas, ilegiveis } = storedGuides(map);
  const blocked = sizeless ? [sizelessProduct] : [];
  const guias = contas.flatMap(({ integracaoId, charts }) =>
    usableGuides(charts).map((i) => ({
      integracaoId,
      ...guideCoverage(charts[i]!, i, sizes),
    })),
  );
  const warnings = [
    guias.length
      ? 'Nenhuma conta do Mercado Livre foi informada: conferi só as linhas das guias salvas no ERP, sem consultar o Mercado Livre. Antes de publicar, confira a guia da conta do anúncio.'
      : 'Não conferi os tamanhos: a tabela não tem guias de tamanhos em uso no ERP. Confira se ela serve para todas as variações.',
    ...ilegiveis.map(
      (id) => 'As guias da conta ' + id + ' precisam de revisão manual e não foram conferidas.',
    ),
  ];
  if (guias.length && !sizeless) {
    const covered = new Set(guias.filter((g) => g.completa).map((g) => g.integracaoId));
    if (!covered.size)
      blocked.push('Nenhuma guia da tabela tem exatamente uma linha para cada variação.');
    else
      for (const id of new Set(guias.map((g) => g.integracaoId)))
        if (!covered.has(id))
          warnings.push('Na conta ' + id + ', nenhuma guia cobre todas as variações.');
  }
  return { guias, blocked, warnings };
}

/**
 * Reads one table and checks it with no account. A pending send only warns here: it
 * changes one account's guides, never this link, and without that account nobody
 * could finish it. If it lands before approval, the guide's version changes.
 */
async function tableWithoutAccount(
  ctx: ToolContext,
  r: { tabMediId: string; chartIndex?: number | null },
  members: readonly Member[],
) {
  if (r.chartIndex != null)
    throw new McpError(
      'chartIndex é a posição da guia dentro de uma conta. Informe também integracaoId, ou omita os dois para usar a tabela inteira.',
    );
  const { tabela } = await lerTabelaDeMedidas(ctx, r.tabMediId);
  const coverage = storedCoverage(tabela.tabelasDeMedidasMercadoLivre, members);
  for (const id of new Set(coverage.guias.map((g) => g.integracaoId)))
    if (await sendPending(ctx, r.tabMediId, id))
      coverage.warnings.push('Há um envio de guia pendente na conta ' + id + '.');
  return { tabela, coverage };
}

/** Reads and checks the chart a new product is proposed with. Writes nothing. */
export async function chartForNewProduct(
  ctx: ToolContext,
  r: z.infer<typeof productChart>,
  members: readonly Member[],
) {
  const { integracaoId, tabMediId } = r;
  const ref = toOuterRef('tabMedi/' + tabMediId);
  if (!integracaoId) {
    const { tabela, coverage } = await tableWithoutAccount(ctx, r, members);
    const { guias, blocked, warnings } = coverage;
    return {
      ref,
      preview: { tabMediId, integracaoId: null, nome: tabela.nome, codigo: tabela.codigo, guias },
      blocked,
      warnings,
      confirmations: [wholeProduct],
    };
  }
  await verifiedAccount(ctx, integracaoId, semConta);
  const { tabela, charts } = await readTable(ctx, tabMediId, integracaoId);
  await unlocked(ctx, tabMediId, integracaoId);
  const { guias, blocked, warnings } = sizeCoverage(charts, r.chartIndex, members);
  return {
    ref,
    preview: { tabMediId, integracaoId, nome: tabela.nome, codigo: tabela.codigo, guias },
    blocked,
    warnings,
    confirmations: [wholeProduct],
  };
}

/** The one write of a chart link, whichever way it was checked. */
const applyLink = (ctx: ToolContext, ref: DocumentReference, tabela: string) => ({
  apply: () => {
    ctx.tx.update(ref, { tabelaDeMedidasModaUid: tabela, ultimaModificacao: Date.now() });
  },
  projeta: [{ id: ref.id, data: { tabelaDeMedidasModaUid: tabela } }],
});

/**
 * A link checked from ERP data alone. A product already listed on Mercado Livre is
 * refused: which guide each listing would get depends on its category domain and on
 * the guide as sent, which only the account can confirm. Omitting integracaoId must
 * not turn a check that blocks into a warning.
 */
async function linkWithoutAccount(
  ctx: ToolContext,
  r: z.infer<typeof link>,
  propose: boolean,
): Promise<ToolResult> {
  const { tabMediId, produtoId } = r;
  const { parent, produto, children } = await parentAndChildren(ctx, produtoId);
  const { coverage } = await tableWithoutAccount(
    ctx,
    r,
    children.map((c) => ({ id: c.id, variacoesUid: c.produto.variacoesUid })),
  );
  const accounts = await listingAccounts(ctx, produtoId);
  const blocked = [...coverage.blocked];
  if (accounts)
    blocked.push(
      'O produto tem anúncio no Mercado Livre' +
        (accounts.length ? ' (conta ' + accounts.join(', ') + ')' : '') +
        '. Informe integracaoId para conferir a guia de cada anúncio, ou peça ao operador para escolher a tabela na tela do produto.',
    );
  const depois = toOuterRef('tabMedi/' + tabMediId);
  const antes = produto.tabelaDeMedidasModaUid ?? null;
  if (propose && antes === depois) blocked.push('O produto já usa esta tabela.');
  return {
    preview: {
      produtoId,
      tabMediId,
      integracaoId: null,
      antes,
      depois,
      compatibilidade: [],
      guias: coverage.guias,
    },
    blocked,
    confirmations: propose ? [wholeProduct] : [],
    warnings: ['O vínculo não republica anúncios.', ...coverage.warnings],
    links: ['/produtos/' + produtoId, '/medidas/' + tabMediId],
    ...(propose ? applyLink(ctx, parent.ref, depois) : {}),
  };
}

async function compatibility(
  ctx: ToolContext,
  r: z.infer<typeof link>,
  propose: boolean,
): Promise<ToolResult> {
  const { tabMediId, integracaoId, produtoId } = r;
  if (!integracaoId) return linkWithoutAccount(ctx, r, propose);
  const remote = await verifiedAccount(ctx, integracaoId, semConta);
  const { charts } = await readTable(ctx, tabMediId, integracaoId);
  const { parent, produto, links, children } = await productFamily(ctx, produtoId, integracaoId);
  // Not listed in this account yet: only the stored rows can be checked.
  const local = links.length
    ? null
    : sizeCoverage(
        charts,
        r.chartIndex,
        children.map((c) => ({ id: c.id, variacoesUid: c.produto.variacoesUid })),
      );
  const blocked: string[] = [...(local?.blocked ?? [])];
  if (links.length && !children.length)
    blocked.push('Produto sem variações para conferir os tamanhos.');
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
      versaoERP: chart ? chartVersion(chart) : null,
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
      ...(local ? { guias: local.guias } : {}),
    },
    blocked,
    confirmations: propose ? [wholeProduct] : [],
    warnings: [
      'O vínculo não republica anúncios. Só esta conta foi verificada.',
      ...(local?.warnings ?? []),
    ],
    links: ['/produtos/' + produtoId, '/medidas/' + tabMediId],
    ...(propose ? applyLink(ctx, parent.ref, depois) : {}),
  };
}

/**
 * A chart link for a product with no listing in the account is checked from the
 * stored rows alone, so it must not depend on Mercado Livre being reachable. If a
 * listing appears before the tool runs, it has no preflight and is blocked there.
 * Without an account there is no one to ask, and the tool itself refuses a listing.
 */
export async function localChartLink(db: Firestore, name: string, input: Record<string, unknown>) {
  if (name !== 'propor_vinculo_tabela' && name !== 'avaliar_compatibilidade_tabela') return false;
  const { produtoId, integracaoId } = link.parse(input);
  return !integracaoId || !(await listedInAccount(db, produtoId, integracaoId));
}

export const chartTools: Record<string, Tool> = {
  buscar_tabelas_medidas: {
    kind: 'read',
    permissions: PERM.produto.read,
    accountPermissions: PERM.integracao.read,
    schema: search,
    description:
      'Pesquise as tabelas de medidas do ERP por prefixo de nome, código ou últimas alterações, sem precisar de conta. Com integracaoId, mostra só as guias dessa conta. As origens ml (guias próprias) e especificacoes (filtros e colunas do domínio) consultam o Mercado Livre e exigem integracaoId.',
    async run(ctx, raw) {
      const r = search.parse(raw);
      const { integracaoId } = r;
      if (r.origem !== 'erp') {
        const remote = await verifiedAccount(ctx, requireAccountId(integracaoId));
        const result = r.origem === 'ml' ? remote?.busca : remote?.grade;
        if (!result) throw new McpError('Consulta do Mercado Livre indisponível.');
        return { preview: { origem: r.origem, ...result } };
      }
      if ((r.nome && r.codigo) || r.offset || r.dominio || r.medida || r.atributos.length)
        throw new McpError('No ERP filtre pelo código ou prefixo do nome.');
      if (integracaoId) await verifiedAccount(ctx, integracaoId, semConta);
      const guide = (g: MlSizeChart, chartIndex: number) => ({
        chartIndex,
        nome: g.nome ?? null,
        id: g.id ?? null,
        dominio: g.domain_id ?? null,
      });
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
            guias: integracaoId
              ? mlSizeChartsForConta(doc.get('tabelasDeMedidasMercadoLivre'), integracaoId).map(
                  guide,
                )
              : storedGuides(doc.get('tabelasDeMedidasMercadoLivre')).contas.flatMap((c) =>
                  c.charts.map((g, i) => ({ integracaoId: c.integracaoId, ...guide(g, i) })),
                ),
          })),
        },
      };
    },
  },
  obter_tabela_medidas: {
    kind: 'read',
    permissions: PERM.produto.read,
    accountPermissions: PERM.integracao.read,
    schema: lookup,
    description:
      'Leia uma tabela do ERP (tabMediId) para conferir os tamanhos e as medidas de cada linha, sem precisar de conta. Com integracaoId, mostra só as guias dessa conta e os produtos e anúncios que usam a tabela. Uma guia própria do Mercado Livre (chartId) exige integracaoId.',
    async run(ctx, raw) {
      const { integracaoId, tabMediId, chartId } = lookup.parse(raw);
      if (!!tabMediId === !!chartId)
        throw new McpError('Informe um identificador do ERP ou do Mercado Livre.');
      if (tabMediId && !integracaoId) {
        const { tabela } = await lerTabelaDeMedidas(ctx, tabMediId);
        const { contas, ilegiveis } = storedGuides(tabela.tabelasDeMedidasMercadoLivre);
        return {
          preview: {
            tabMediId,
            integracaoId: null,
            nome: tabela.nome,
            codigo: tabela.codigo,
            descricao: tabela.descricao,
            fotos: tabela.fotos?.length ?? 0,
            guias: contas.flatMap((c) =>
              c.charts.map((g, chartIndex) => ({
                ...g,
                integracaoId: c.integracaoId,
                chartIndex,
              })),
            ),
          },
          warnings: ilegiveis.map(
            (id) => 'As guias da conta ' + id + ' precisam de revisão manual e não são mostradas.',
          ),
        };
      }
      const conta = requireAccountId(integracaoId);
      const remote = await verifiedAccount(ctx, conta, tabMediId ? semConta : '');
      if (tabMediId) {
        const { tabela, charts } = await readTable(ctx, tabMediId, conta);
        return {
          preview: {
            tabMediId,
            integracaoId,
            nome: tabela.nome,
            codigo: tabela.codigo,
            descricao: tabela.descricao,
            guias: charts,
            ...(await impact(ctx, tabMediId, conta, FieldPath.documentId())),
          },
        };
      }
      if (remote?.guia?.id !== chartId) throw new McpError('Guia indisponível.');
      return { preview: { integracaoId, guia: remote?.guia, grade: remote?.grade } };
    },
  },
  avaliar_compatibilidade_tabela: {
    kind: 'read',
    permissions: PERM.produto.read,
    accountPermissions: PERM.integracao.read,
    schema: link,
    description:
      'Confira se cada variação de um produto tem uma linha na tabela. Sem integracaoId, usa só os dados do ERP e recusa um produto com anúncio no Mercado Livre. Com integracaoId, confere também a guia de todos os anúncios da conta.',
    run: (ctx, raw) => compatibility(ctx, link.parse(raw), false),
  },
  propor_vinculo_tabela: {
    kind: 'proposal',
    permissions: PERM.produto.read | PERM.produto.write,
    accountPermissions: PERM.integracao.read,
    schema: link,
    description:
      'Proponha associar uma tabela de medidas a um produto existente. Para um produto sem anúncio no Mercado Livre, omita integracaoId: basta cada variação ter uma linha na tabela. Se o produto já tem anúncio, informe integracaoId: a guia de cada anúncio da conta é conferida. Para um produto novo, envie a tabela em tabelaMedidas de propor_produto.',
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
