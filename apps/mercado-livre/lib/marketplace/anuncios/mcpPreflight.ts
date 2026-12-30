import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import { wireInt, wireNumber } from '@delfrance/core/wire';
import {
  INTEGRACAO_TIPO,
  mlSizeChartWriteSchema,
  mlSizeChartsForConta,
  type MlSizeChart,
  type MlAttributeWire,
  refMatchesIntegracao,
  resolveSizeChart,
  toOuterRef,
} from '@delfrance/schemas';
import {
  chartLevelAttributes,
  detectMeasureTypes,
  extractColumns,
  extractGridTemplates,
  mainAttributeCandidates,
  maxRows,
  mlCategory,
  mlChartId,
  mlDomain,
  mlPreflightResult,
  type MlPreflight,
  type MlPreflightResult,
} from '@delfrance/schemas/mercado-livre';
import {
  integracaoCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import { contaRefForms } from '@delfrance/data/admin/produtos';
import {
  groupingFromFamily,
  itemSchema,
  MercadoLivreHttpError,
  ML_MULTIGET_MAX_IDS,
  type MercadoLivreApi,
  type MlItem,
  type MlSizeChartApi,
} from '@delfrance/integrations-mercado-livre';
import {
  getCategoriaAtributosCached,
  getCategoriaCached,
  getCategoriasRaizCached,
} from '../categorias/mlMetadataCache';
import { sugerirCategorias } from '../categorias/sugestoes';
import {
  categoriaUsaGuiaDeTamanhos,
  isLeafCategory,
  projectCategoriaAtributos,
} from '../categorias/categoriaAtributos';
import { chartFingerprint } from '../size-charts/sizeChartSync';
import { readUptinPreview } from '../importacao/importMigration';
import { familyMemberQuery } from './upMemberLink';
import { consultarModeracoes } from './moderacoes';
import { publishModeIssues, resolveListingModel } from './publishCore';

export class ConsultaInvalida extends Error {}
type Consulta = MlPreflight['consulta'];
// Deliberately no item, chart, media or stock mutation in this port.
type Reader = Pick<
  MercadoLivreApi,
  | 'getMe'
  | 'getItem'
  | 'validateUptin'
  | 'getSizeChart'
  | 'searchSizeCharts'
  | 'getDomainTechnicalSpecs'
  | 'getGridTechnicalSpecs'
  | 'getCategory'
  | 'getCategoryAttributes'
  | 'suggestCategories'
  | 'listSiteCategories'
  | 'getItemsByIds'
  | 'getUserProductFamilyDetail'
  | 'getLastModeration'
>;

const valueSchema = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  name: z.union([z.string(), z.number()]).nullish(),
  struct: z.object({ number: z.union([z.string(), z.number()]), unit: z.string() }).nullish(),
});
const attributesSchema = z.array(z.object({ id: z.string().min(1), values: z.array(valueSchema) }));
function unpack(raw: unknown): MlAttributeWire[] {
  return attributesSchema
    .parse(raw ?? [])
    .filter((a) => a.values.length)
    .map((a) => {
      const values = a.values.map((v) => ({
        value_id: v.id == null ? null : String(v.id),
        value_name: v.struct ? String(v.struct.number) : v.name == null ? null : String(v.name),
      }));
      return {
        id: a.id,
        ...(values.length > 1 ? { valueList: values } : values[0]),
        unit_id: a.values[0]?.struct?.unit ?? null,
      };
    });
}

/** Only account-owned Brazilian guides can be imported. No passthrough of provider records. */
export function projectOwnedChart(raw: MlSizeChartApi, sellerId: number, id: string): MlSizeChart {
  if (
    String(raw.id) !== id ||
    raw.site_id !== 'MLB' ||
    wireInt().safeParse(raw.seller_id).data !== sellerId ||
    raw.chart_status === 'INACTIVE' ||
    (raw.type != null && raw.type !== 'SPECIFIC') ||
    !raw.domain_id ||
    !raw.names?.MLB ||
    !raw.main_attribute_id ||
    !raw.rows?.length ||
    raw.rows.length > 100
  ) {
    throw new ConsultaInvalida();
  }
  const main = raw.main_attribute_id;
  const rows = raw.rows.map((row) => {
    if (row.id == null) throw new ConsultaInvalida();
    const full = String(row.id).includes(':') ? String(row.id) : id + ':' + String(row.id);
    if (!full.startsWith(id + ':') || !/^\d+:\d+$/.test(full)) throw new ConsultaInvalida();
    const attrs = unpack(row.attributes);
    return {
      id: full,
      varianteUid: null,
      attributes: attrs.filter((attr) => attr.id !== 'SIZE' || main === 'SIZE'),
      sizeCalculado: attrs.find((attr) => attr.id === 'SIZE') ?? null,
    };
  });
  if (new Set(rows.map((r) => r.id)).size !== rows.length) throw new ConsultaInvalida();
  return {
    id,
    nome: raw.names.MLB,
    domain_id: mlDomain.parse('MLB-' + raw.domain_id.replace(/^MLB-/, '')),
    main_attribute_id: main,
    attributes: unpack(raw.attributes),
    tipo: raw.measure_type ?? null,
    rows,
  };
}

async function grade(api: Reader, chart: MlSizeChart) {
  const dominio = mlDomain.parse(chart.domain_id);
  const domain = await api.getDomainTechnicalSpecs(dominio);
  const templates = extractGridTemplates(domain);
  const values = templates.flatMap((t) => {
    const a = chart.attributes?.find((entry) => entry.id === t.id);
    if (!a || (!a.value_id && !a.value_name)) return [];
    return [
      {
        id: t.id,
        value_id: a.value_id ?? '',
        value_name: a.value_name ?? '',
        values: [{ id: a.value_id ?? '', name: a.value_name ?? '' }],
      },
    ];
  });
  const grid =
    templates.length && values.length === templates.length
      ? await api.getGridTechnicalSpecs(dominio, values)
      : null;
  const tipo =
    chart.tipo === 'BODY_MEASURE' || chart.tipo === 'CLOTHING_MEASURE' ? chart.tipo : null;
  return {
    dominio,
    filtros: chartLevelAttributes(domain, grid),
    tipos: detectMeasureTypes(grid),
    maximo: maxRows(grid),
    principais: mainAttributeCandidates(grid).map((v) => v.id),
    colunas: extractColumns(grid, tipo),
  };
}

/** Names root-first, or null when ML sent no path. */
const nomes = (path: readonly { id: string; name?: string | null }[] | null | undefined) =>
  path?.length ? path.map((c) => c.name ?? c.id) : null;

/** What one category asks of a listing. ML serves attributes for a leaf only. */
async function categoryFacts(api: Reader, category_id: string) {
  const category = await getCategoriaCached(api, category_id);
  const leaf = isLeafCategory(category.children_categories);
  const attrs = leaf ? await getCategoriaAtributosCached(api, category_id) : [];
  return {
    category_id,
    leaf,
    caminho: nomes(category.path_from_root),
    dominio:
      typeof category.settings?.catalog_domain === 'string'
        ? category.settings.catalog_domain
        : null,
    usaGuia: categoriaUsaGuiaDeTamanhos(attrs),
    ...projectCategoriaAtributos(attrs, 'item'),
  };
}

/** Category research, with no product and no listing involved. */
async function findCategories(
  api: Reader,
  q: Extract<Consulta, { tipo: 'categorias' }>,
): Promise<Pick<MlPreflightResult, 'categorias' | 'navegacao'>> {
  if (q.termo) {
    const found = await sugerirCategorias(api, q.termo);
    return {
      navegacao: {
        caminho: null,
        itens: found.map((s) => ({
          category_id: s.categoryId,
          nome: s.categoryName,
          caminho: nomes(s.pathFromRoot),
          leaf: s.isLeaf,
        })),
      },
    };
  }
  // ML does not say here whether a listed node is a leaf, and one read each would tell.
  const itens = (list: readonly { id: string; name?: string | null }[]) =>
    list.map((c) => ({ category_id: c.id, nome: c.name ?? null, caminho: null, leaf: null }));
  if (!q.categoria)
    return { navegacao: { caminho: null, itens: itens(await getCategoriasRaizCached(api)) } };
  const node = await getCategoriaCached(api, q.categoria);
  if (isLeafCategory(node.children_categories))
    return { categorias: [await categoryFacts(api, q.categoria)] };
  return {
    navegacao: {
      caminho: nomes(node.path_from_root),
      itens: itens(node.children_categories ?? []),
    },
  };
}

const memberSchema = z.object({
  family_id: z.union([z.string(), z.number()]).nullish(),
  attributes: z
    .array(
      z.object({
        id: z.string().nullish(),
        value_id: z.string().nullish(),
        value_name: z.string().nullish(),
      }),
    )
    .nullish(),
});

/**
 * What ML holds for the attributes that define a family. One member answers for
 * all: they share every PARENT_PK. The CHILD_PKs differ between members and are
 * edited on the product, so they stay out. Null when there is nothing to read.
 */
async function familyAttributes(api: Reader, body: unknown) {
  const member = memberSchema.safeParse(body).data;
  if (member?.family_id == null || member.family_id === '') return null;
  const family = await api.getUserProductFamilyDetail(String(member.family_id));
  return [...groupingFromFamily(family).parentIds].map((id) => {
    const held = member.attributes?.find((a) => a.id === id);
    return { id, value_id: held?.value_id ?? null, value_name: held?.value_name ?? null };
  });
}

async function listingAudit(
  db: Firestore,
  api: Reader,
  integracaoId: string,
  q: Extract<Consulta, { tipo: 'anuncios' }>,
  sellerId: number,
  modeloUP: boolean,
) {
  const { produtoId, linkDocId } = q;
  const ref = produtoMercadoLivreLinkCollection.ref(db, { produtoId });
  const links = linkDocId
    ? [await produtoMercadoLivreLinkCollection.docRef(db, { produtoId }, linkDocId).get()]
    : (await ref.where('contaOuterRef', 'in', contaRefForms(integracaoId)).limit(11).get()).docs;
  if (links.length > 10) throw new ConsultaInvalida();
  const children = await produtoCollection
    .ref(db, {})
    .where('paiId', '==', produtoId)
    .select('paiId')
    .limit(101)
    .get();
  const categories = new Set<string>(q.categoria ? [q.categoria] : []);
  const anuncios: NonNullable<MlPreflightResult['anuncios']> = [];
  let budget = 50;
  for (const snap of links) {
    const link = snap.data();
    if (!link || !refMatchesIntegracao(link.contaOuterRef, integracaoId))
      throw new ConsultaInvalida();
    if (link.category_id) categories.add(mlCategory.parse(link.category_id));
    const model = resolveListingModel(
      { docId: snap.id, id: link.id || null, isUserProductModel: link.isUserProductModel },
      modeloUP,
    );
    const pendencias = publishModeIssues({
      estado: link.estado,
      model,
      linkId: link.id || null,
      childrenCount: children.size,
    });
    const itens: NonNullable<MlPreflightResult['anuncios']>[number]['itens'] = [];
    const checkMigration = !!(
      q.checarUptin &&
      link.isUserProductModel !== true &&
      link.id &&
      /^MLB\d{1,24}$/.test(link.id)
    );
    let observed: MlItem | undefined;
    let member: unknown;
    let agrupamento: NonNullable<MlPreflightResult['anuncios']>[number]['agrupamento'];
    if (link.id) {
      const members = await familyMemberQuery(db, toOuterRef(snap.ref.path)).limit(101).get();
      if (members.size > 100) throw new ConsultaInvalida();
      const ids = members.docs.flatMap((d) => {
        const value: unknown = d.get('itemId');
        return typeof value === 'string' && value ? [value] : [];
      });
      if (!ids.length && /^MLB\d+$/.test(link.id)) ids.push(link.id);
      if (!ids.length) pendencias.push('Família sem membros confirmados no ERP.');
      if (model === 'user-products' && ids.length !== children.size)
        pendencias.push('Quantidade de anúncios diferente da quantidade de variações.');
      budget -= ids.length;
      if (budget < 0 || ids.some((id) => !/^MLB\d+$/.test(id))) throw new ConsultaInvalida();
      for (let i = 0; i < ids.length; i += ML_MULTIGET_MAX_IDS) {
        const batch = ids.slice(i, i + ML_MULTIGET_MAX_IDS);
        const received = await api.getItemsByIds(batch, [
          'id',
          'seller_id',
          'status',
          'sub_status',
          'price',
          'sold_quantity',
          'category_id',
          ...(checkMigration && batch.includes(link.id)
            ? ['variations', 'tags', 'title', 'family_name']
            : []),
          ...(model === 'user-products' ? ['family_id', 'attributes'] : []),
        ]);
        for (const id of batch) {
          const entry = received.find((row) => row.code === 200 && row.body?.id === id);
          if (checkMigration && id === link.id) observed = itemSchema.safeParse(entry?.body).data;
          const item = z
            .object({
              seller_id: wireInt(),
              status: z.string().nullish(),
              sub_status: z.array(z.string()).nullish(),
              price: wireNumber().nullish(),
              sold_quantity: wireInt().nullish(),
              category_id: z.string().nullish(),
            })
            .safeParse(entry?.body);
          if (!item.success || item.data.seller_id !== sellerId) {
            pendencias.push('Não foi possível confirmar o item ' + id + ' nesta conta.');
            continue;
          }
          const v = item.data;
          member ??= entry?.body;
          if (v.category_id && v.category_id !== link.category_id)
            pendencias.push('A categoria de ' + id + ' no ML é diferente da categoria local.');
          const moderacoes = await consultarModeracoes(api, id, v.status, v.sub_status);
          itens.push({
            id,
            estado: v.status ?? null,
            motivos: moderacoes.flatMap((m) =>
              [m.motivo ?? m.nome, m.remedio].filter((t): t is string => !!t),
            ),
            preco: v.price ?? null,
            vendas: v.sold_quantity ?? null,
          });
        }
      }
    }
    if (model === 'user-products' && member) {
      try {
        agrupamento = await familyAttributes(api, member);
      } catch (err) {
        // ML dropped the family: say so, and keep the rest of the audit.
        if (!(err instanceof MercadoLivreHttpError && err.status === 404)) throw err;
        pendencias.push('O Mercado Livre não encontrou a família deste anúncio.');
      }
    }
    const uptin =
      checkMigration && link.id
        ? await readUptinPreview(
            { db, api, integracaoId, sellerUserId: sellerId },
            link.id,
            { produtoId, linkDocId: snap.id },
            observed,
          )
        : null;
    anuncios.push({
      linkDocId: snap.id,
      id: link.id ?? null,
      pendencias,
      itens,
      ...(uptin && { uptin }),
      ...(agrupamento && { agrupamento }),
    });
  }
  const categorias = [];
  for (const category_id of categories) categorias.push(await categoryFacts(api, category_id));
  if (!q.tabMediId) return { categorias, anuncios };
  const tabela = (await tabelaDeMedidasCollection.docRef(db, {}, q.tabMediId).get()).data();
  const saved = mlSizeChartsForConta(tabela?.tabelasDeMedidasMercadoLivre, integracaoId);
  const guiasVinculo: NonNullable<MlPreflightResult['guiasVinculo']> = [];
  for (const doc of links) {
    const link = doc.data();
    const meta = categorias.find((c) => c.category_id === link?.category_id);
    if (!link || !meta?.usaGuia) continue;
    const { chart } = resolveSizeChart(saved, meta.dominio, link.attributes);
    if (
      !chart?.id ||
      chart.exclusaoSolicitadaEm != null ||
      guiasVinculo.some((v) => v.guia.id === chart.id)
    )
      continue;
    const current = await api.getSizeChart(mlChartId.parse(chart.id));
    const guia = mlSizeChartWriteSchema.parse(projectOwnedChart(current, sellerId, chart.id));
    guiasVinculo.push({ guia, versao: chartFingerprint(current) });
  }
  return { categorias, anuncios, guiasVinculo };
}

export async function readMlPreflight(
  db: Firestore,
  api: Reader,
  { integracaoId, consulta: q }: MlPreflight,
): Promise<MlPreflightResult> {
  const account = (await integracaoCollection.docRef(db, {}, integracaoId).get()).data();
  if (!account?.ativo || account.tipo !== INTEGRACAO_TIPO.mercadoLivre)
    throw new ConsultaInvalida();
  const me = await api.getMe();
  if (me.id !== account.user_id) throw new ConsultaInvalida();
  const sellerId = me.id;
  const modeloUP = !!me.tags?.includes('user_product_seller');
  const result: MlPreflightResult = { sellerId, modeloUP };
  if (q.tipo === 'uptin') {
    const link = (
      await produtoMercadoLivreLinkCollection
        .docRef(db, { produtoId: q.produtoId }, q.linkDocId)
        .get()
    ).data();
    if (
      !link ||
      !refMatchesIntegracao(link.contaOuterRef, integracaoId) ||
      link.isUserProductModel === true ||
      !link.id ||
      !/^MLB\d{1,24}$/.test(link.id)
    )
      throw new ConsultaInvalida();
    result.uptin = await readUptinPreview(
      { db, api, integracaoId, sellerUserId: sellerId },
      link.id,
      q,
    );
  }
  if (q.tipo === 'anuncios')
    Object.assign(result, await listingAudit(db, api, integracaoId, q, sellerId, modeloUP));
  if (q.tipo === 'categorias') Object.assign(result, await findCategories(api, q));
  if (q.tipo === 'buscar') {
    const found = await api.searchSizeCharts({
      sellerId,
      domainId: q.dominio,
      offset: q.offset,
      limit: q.limite,
      attributes: q.atributos.map((a) => ({
        id: a.id,
        values: [{ id: a.value_id ?? undefined, name: a.value_name ?? undefined }],
      })),
    });
    const guias = [];
    for (const row of found.charts.slice(0, q.limite)) {
      if (row.type != null && row.type !== 'SPECIFIC') continue;
      const id = mlChartId.parse(String(row.id));
      const owned = row.seller_id == null ? await api.getSizeChart(id) : row;
      if (
        String(owned.id) !== id ||
        (owned.type != null && owned.type !== 'SPECIFIC') ||
        wireInt().safeParse(owned.seller_id).data !== sellerId ||
        owned.site_id !== 'MLB' ||
        owned.chart_status === 'INACTIVE' ||
        owned.domain_id?.replace(/^MLB-/, '') !== q.dominio.slice(4)
      )
        continue;
      guias.push({ id, nome: owned.names?.MLB ?? null, dominio: q.dominio });
    }
    const next = q.offset + q.limite;
    result.busca = {
      guias,
      proximo:
        found.charts.length < q.limite ||
        next > 5000 ||
        (found.paging && next >= found.paging.total)
          ? null
          : next,
    };
  }
  if (q.tipo === 'grade') {
    result.grade = await grade(api, {
      domain_id: q.dominio,
      attributes: q.atributos,
      tipo: q.medida,
    });
  }
  if (q.tipo === 'guia' || q.tipo === 'envio') {
    let chart: MlSizeChart;
    if (q.tipo === 'envio') {
      const tabela = (await tabelaDeMedidasCollection.docRef(db, {}, q.tabMediId).get()).data();
      const saved = mlSizeChartsForConta(tabela?.tabelasDeMedidasMercadoLivre, integracaoId)[
        q.chartIndex
      ];
      if (!saved || saved.exclusaoSolicitadaEm) throw new ConsultaInvalida();
      chart = saved;
    } else chart = { id: q.chartId };
    if (chart.id) {
      const remote = await api.getSizeChart(mlChartId.parse(chart.id));
      result.guia = mlSizeChartWriteSchema.parse(projectOwnedChart(remote, sellerId, chart.id));
      result.versao = chartFingerprint(remote);
      if (q.tipo === 'guia') chart = result.guia;
    }
    result.grade = await grade(api, chart);
  }
  return mlPreflightResult.parse(result);
}
