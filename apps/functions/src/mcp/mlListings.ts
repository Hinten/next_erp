import { z } from 'zod';
import { valuesEqual } from '@delfrance/core/equality';
import {
  ESTADO_PUBLICACAO_ML,
  lerRefTabelaDeMedidas,
  resolveSizeChart,
  type ProdutoMercadoLivreLink,
} from '@delfrance/schemas';
import {
  TITLE_MAX_LENGTH,
  LISTING_TYPE_OPTIONS,
  DEFAULT_LISTING_TYPE,
  OPERATOR_OWNED_KEYS,
  listingFormSchema,
  toFormValues,
  toPatchValues,
  buildListingDraft,
  draftDocId,
  titleEditability,
  widgetKind,
  attributesForSave,
  seedRows,
  validateAttr,
  unitOptions,
  naRow,
  rowFromSelect,
  selectOptions,
  mlDocumentId,
  isEligibleUptin,
  mlCategory,
  mlAttrInput,
  findChartRow,
  mesmoValorDeAtributoMl,
  nomeEnviadoAoMl,
  textoDoValorMl,
  type MlPreflight,
  type MlPreflightResult,
  type AttrRow,
  type AttrWire,
} from '@delfrance/schemas/mercado-livre';
import { produtoMercadoLivreLinkCollection } from '@delfrance/data/admin/collections';
import { McpError, type Tool, type ToolContext } from './types';
import { edit, see, productFamily, readTable, verifiedAccount } from './mlCommon';
import { canEdit, categoryView, productSource, type Category } from './mlCategories';
import { sameUptinTarget } from './mlUptin';
import { Problems } from './problems';

const target = z.strictObject({
  integracaoId: mlDocumentId,
  produtoId: mlDocumentId,
  linkDocId: mlDocumentId.nullish(),
});
const audit = target.extend({ online: z.boolean().default(true), categoria: mlCategory.nullish() });
const propose = target.extend({
  novo: z.boolean().default(false),
  motivo: z.string().trim().min(1).max(800),
  title: z.string().trim().min(1).max(TITLE_MAX_LENGTH).optional(),
  descricao: listingFormSchema.shape.descricao.optional(),
  category_id: mlCategory.optional(),
  listing_type_id: z.enum(LISTING_TYPE_OPTIONS.map((t) => t.value)).optional(),
  attributes: z.array(mlAttrInput).max(64).optional(),
});
type Audit = z.infer<typeof audit>;

export function listingRead(
  name: string,
  input: Record<string, unknown>,
): MlPreflight['consulta'] | undefined {
  if (name === 'auditar_anuncios') {
    const r = audit.parse(input);
    if (r.online)
      return {
        tipo: 'anuncios',
        produtoId: r.produtoId,
        linkDocId: r.linkDocId ?? null,
        categoria: r.categoria ?? null,
        checarUptin: true,
      };
  }
  if (
    name === 'propor_anuncio' ||
    name === 'avaliar_compatibilidade_tabela' ||
    name === 'propor_vinculo_tabela'
  ) {
    const r = target.parse({
      produtoId: input.produtoId,
      integracaoId: input.integracaoId,
      linkDocId: input.linkDocId,
    });
    return {
      tipo: 'anuncios',
      produtoId: r.produtoId,
      linkDocId: r.linkDocId ?? null,
      categoria: input.category_id ? mlCategory.parse(input.category_id) : null,
      ...(input.tabMediId ? { tabMediId: mlDocumentId.parse(input.tabMediId) } : {}),
    };
  }
  return undefined;
}

/** The row one change saves, or why it is refused. */
function attributeRow(
  attr: Category['atributos'][number],
  c: z.infer<typeof mlAttrInput>,
): AttrRow | string {
  if (c.value_id === '-1') return naRow(attr.id);
  const name = c.value_name ?? null;
  const kind = widgetKind(attr);
  if (kind === 'select' || kind === 'multiselect' || c.value_id) {
    const selected = c.value_id ?? name;
    return selectOptions(attr).some((o) => o.value === selected)
      ? rowFromSelect(attr, selected)
      : 'Opção inválida em ' + attr.id + '. Use em value_id o id de uma das opções da categoria.';
  }
  if (!name || (attr.valueMaxLength != null && name.length > attr.valueMaxLength))
    return 'Valor inválido em ' + attr.id;
  if ((kind === 'number_unit' || attr.valueType === 'number') && !/^\d+(?:[.,]\d+)?$/.test(name))
    return (
      'Número inválido em ' +
      attr.id +
      (kind === 'number_unit'
        ? '. Envie só o número em value_name e a unidade em unit_id, ou o id de uma opção em value_id.'
        : '. Envie só o número em value_name.')
    );
  if (
    kind === 'number_unit'
      ? !unitOptions(attr).some((u) => u.value === c.unit_id)
      : c.unit_id != null
  )
    return 'Unidade inválida em ' + attr.id;
  return { id: c.id, value_name: name, value_id: null, unit_id: c.unit_id ?? null };
}
/** Refuses with every wrong attribute at once, so the agent fixes them in one go. */
export function applyAttributes(
  existing: AttrWire[] | null,
  changes: z.infer<typeof mlAttrInput>[],
  metadata: Category,
) {
  const problems = new Problems();
  const ids = new Set<string>();
  const attrs: Category['atributos'] = [];
  const rows: AttrRow[] = [];
  for (const c of changes) {
    const attr = metadata.atributos.find((a) => a.id === c.id);
    const source = productSource(c.id);
    if (ids.has(c.id)) problems.add('Atributo repetido: ' + c.id);
    else if (source) problems.add('Não envie ' + c.id + ' no anúncio. ' + source);
    else if (!attr || !canEdit(attr))
      problems.add('Atributo não editável nesta categoria: ' + c.id);
    else {
      const row = attributeRow(attr, c);
      if (typeof row === 'string') problems.add(row);
      else {
        attrs.push(attr);
        rows.push(row);
      }
    }
    ids.add(c.id);
  }
  problems.done();
  // Only the explicitly edited rows participate. Keep values unknown to this version intact.
  return attributesForSave(attrs, rows, existing);
}
type Live = NonNullable<MlPreflightResult['anuncios']>[number];
/**
 * Mercado Livre refuses, on a republish, a new value for an attribute that defines
 * a published family, so saving one here only blocks the listing. ML's own value is
 * accepted: that is how an ERP that already diverged is put back.
 */
function checkFamilyAttributes(
  live: Live | undefined,
  changed: string[],
  attributes: AttrWire[],
  metadata: Category,
) {
  const problems = new Problems();
  for (const held of live?.agrupamento ?? []) {
    const wanted = changed.includes(held.id) && attributes.find((a) => a.id === held.id);
    if (!wanted) continue;
    const sent = { value_id: wanted.value_id, value_name: nomeEnviadoAoMl(wanted) };
    if (mesmoValorDeAtributoMl(sent, held)) continue;
    const name = metadata.atributos.find((a) => a.id === held.id)?.name ?? held.id;
    const now = textoDoValorMl(held);
    problems.add(
      name +
        ' (' +
        held.id +
        ') não muda em um anúncio já publicado: ele define a família no Mercado Livre, que hoje tem ' +
        (now ? '"' + now + '"' : 'nenhum valor') +
        ' e recusaria a republicação. ' +
        (now ? 'Envie esse mesmo valor ou deixe' : 'Deixe') +
        ' o atributo fora da proposta.',
    );
  }
  problems.done();
}
function pending(link: ProdutoMercadoLivreLink, meta?: Category) {
  const issues: string[] = [];
  if (!link.category_id) issues.push('Selecione a categoria do Mercado Livre.');
  if (!link.listing_type_id) issues.push('Selecione o tipo de anúncio.');
  if (!link.title?.trim()) issues.push('Preencha o título.');
  if (meta) {
    if (!meta.leaf) issues.push('A categoria não é uma folha.');
    const rows = seedRows(meta.atributos, link.attributes);
    meta.atributos.forEach((attr, i) => {
      if (validateAttr(attr, rows[i])) issues.push('Atributo obrigatório: ' + attr.id);
    });
  }
  return issues;
}
const editView = (link: ProdutoMercadoLivreLink) =>
  Object.fromEntries(OPERATOR_OWNED_KEYS.map((k) => [k, link[k] ?? null]));

async function readListings(ctx: ToolContext, r: Audit, diagnose: boolean) {
  const remote = await verifiedAccount(ctx, r.integracaoId);
  const { produto, links, children } = await productFamily(ctx, r.produtoId, r.integracaoId);
  const selected = links.filter((l) => !r.linkDocId || l.linkDocId === r.linkDocId);
  if (r.linkDocId && !selected.length)
    throw new McpError('Anúncio não encontrado neste produto e conta.');
  const tr = lerRefTabelaDeMedidas(produto.tabelaDeMedidasModaUid);
  const table =
    diagnose && tr.tipo === 'tabela' ? await readTable(ctx, tr.id, r.integracaoId) : null;
  const anuncios = selected.map(({ linkDocId, link }) => {
    const item = remote?.anuncios?.find(
      (a) => a.linkDocId === linkDocId && a.id === (link.id ?? null),
    );
    if (remote && !item) throw new McpError('O anúncio mudou durante a consulta.');
    const legado = !!link.id && /^MLB\d+$/.test(link.id) && !link.isUserProductModel;
    const uptin = item?.uptin;
    if (
      uptin &&
      (!remote ||
        !legado ||
        !sameUptinTarget(uptin, { ...r, linkDocId }, link.id ?? null, remote.sellerId))
    )
      throw new McpError('A avaliação UPtin não corresponde ao anúncio.');
    const meta = remote?.categorias?.find((c) => c.category_id === link.category_id);
    const pendencias = pending(link, meta);
    if (!produto.fotos?.length) pendencias.push('Produto sem foto.');
    if (tr.tipo === 'ref-invalida') pendencias.push('Referência de tabela inválida.');
    if (meta?.usaGuia) {
      const chart = resolveSizeChart(table?.charts ?? [], meta.dominio, link.attributes);
      if (chart.motivo) pendencias.push('Tabela: ' + chart.motivo);
      else
        for (const child of children)
          if (!findChartRow(chart.chart, child.produto.variacoesUid ?? []))
            pendencias.push('Variação sem linha na guia: ' + child.id);
    }
    return {
      linkDocId,
      id: link.id ?? null,
      ...editView(link),
      estado: link.estado ?? null,
      status: link.status ?? null,
      precoPublicado: link.precoPublicado ?? null,
      errors: link.errors ?? null,
      causas: link.causas ?? null,
      moderacoes: link.moderacoes ?? null,
      dadosFiscaisEstado: link.dadosFiscaisEstado ?? null,
      ...(diagnose
        ? {
            pendencias: [...pendencias, ...(item?.pendencias ?? [])],
            itens: item?.itens ?? null,
            agrupamento: item?.agrupamento ?? null,
            legado,
            uptin: uptin ?? null,
            recomendacaoUptin:
              uptin &&
              isEligibleUptin(uptin) &&
              link.status !== 'closed' &&
              link.estado !== ESTADO_PUBLICACAO_ML.aguardandoMigracao
                ? 'Prepare a migração com preparar_migracao_uptin para revisão no ERP.'
                : null,
          }
        : {}),
    };
  });
  return {
    preview: {
      produtoId: r.produtoId,
      integracaoId: r.integracaoId,
      anuncios,
      ...(diagnose
        ? {
            consulta: remote ? 'Mercado Livre e ERP' : 'Apenas ERP',
            categorias: (remote?.categorias ?? []).map(categoryView),
          }
        : {}),
    },
    links: ['/produtos/' + r.produtoId],
    warnings: [
      ...(diagnose
        ? ['Diagnóstico sem publicação. A validação final ocorre no envio pelo ERP.']
        : []),
      ...(anuncios.length
        ? []
        : [
            'Este produto não tem anúncio nesta conta. Para criar um, escolha a categoria com buscar_categorias_ml e use propor_anuncio com novo = true.',
          ]),
    ],
  };
}

export const listingTools: Record<string, Tool> = {
  consultar_anuncios: {
    kind: 'read',
    permissions: see,
    description:
      'Consulte os dados e diagnósticos locais dos anúncios de um produto e conta, sem perguntar ao Mercado Livre. Para revisar atributos e pendências, use auditar_anuncios.',
    schema: target,
    run: (ctx, raw) => readListings(ctx, { ...target.parse(raw), online: false }, false),
  },
  auditar_anuncios: {
    kind: 'read',
    permissions: see,
    description:
      'Revise até dez anúncios e cinquenta itens por família: pendências, atributos da categoria e elegibilidade UPtin de anúncios legados. Leia antes de propor_anuncio. Sem gravações em anúncios.',
    schema: audit,
    run: (ctx, raw) => readListings(ctx, audit.parse(raw), true),
  },
  propor_anuncio: {
    kind: 'proposal',
    permissions: edit,
    description:
      'Proponha uma correção em um link exato ou prepare um novo rascunho (novo=true), com a categoria e os atributos de buscar_categorias_ml. Sem publicação, exclusão ou alterações em estoque e preços.',
    schema: propose,
    async run(ctx, raw) {
      const r = propose.parse(raw);
      if (!!r.linkDocId === r.novo)
        throw new McpError('Informe o vínculo existente ou peça explicitamente um novo anúncio.');
      const remote = await verifiedAccount(ctx, r.integracaoId);
      if (!remote) throw new McpError('Confirme os metadados do Mercado Livre.');
      const { produto, links } = await productFamily(ctx, r.produtoId, r.integracaoId);
      const found = links.find((l) => l.linkDocId === r.linkDocId);
      if (!r.novo && !found) throw new McpError('Vínculo ausente ou de outra conta.');
      const linkDocId =
        found?.linkDocId ?? (links.length === 0 ? draftDocId(r.integracaoId) : ctx.id);
      const ref = produtoMercadoLivreLinkCollection.docRef(
        ctx.db,
        { produtoId: r.produtoId },
        linkDocId,
      );
      if (!found && (await ctx.tx.get(ref)).exists)
        throw new McpError('O identificador deste anúncio já está em uso.');
      const base =
        found?.link ??
        buildListingDraft({
          integracaoId: r.integracaoId,
          produtoNome: produto.nome,
          listingTypeId: r.listing_type_id ?? DEFAULT_LISTING_TYPE,
          nowMs: ctx.now,
          modo: links.length ? 'adicional' : 'primeiro',
        });
      const live = remote.anuncios?.find(
        (l) => l.linkDocId === linkDocId && l.id === (base.id ?? null),
      );
      if (found && !live) throw new McpError('O anúncio mudou durante a consulta.');
      if (
        base.estado === ESTADO_PUBLICACAO_ML.aguardandoMigracao ||
        base.estado === ESTADO_PUBLICACAO_ML.removidoPorModeracao ||
        base.status === 'closed'
      )
        throw new McpError('O anúncio exige intervenção manual.');
      if (base.id != null && (r.category_id !== undefined || r.listing_type_id !== undefined))
        throw new McpError('Categoria e tipo são definidos apenas antes de publicar.');
      if (r.title !== undefined) {
        const rule = titleEditability(base);
        if (!rule.editable) throw new McpError(rule.reason ?? 'Título bloqueado.');
        if (
          base.id &&
          (!live?.itens.length ||
            live.pendencias.length ||
            live.itens.some((i) => i.vendas !== 0 || i.estado === 'closed'))
        )
          throw new McpError('Não foi possível confirmar que o título pode ser editado.');
      }
      const values = listingFormSchema.parse({ ...toFormValues(base), ...r });
      const edited = toPatchValues(values);
      const category = remote.categorias?.find((c) => c.category_id === values.category_id);
      if (r.category_id && !category?.leaf)
        throw new McpError(
          'Escolha uma categoria final do Mercado Livre com buscar_categorias_ml.',
        );
      if (r.attributes) {
        if (!category?.leaf)
          throw new McpError(
            'Os atributos dependem de uma categoria final. Escolha uma com buscar_categorias_ml e envie category_id.',
          );
        const attributes = applyAttributes(base.attributes, r.attributes, category);
        if (base.id != null)
          checkFamilyAttributes(
            live,
            r.attributes.map((a) => a.id),
            attributes,
            category,
          );
        edited.attributes = attributes;
      }
      const patch: Record<string, unknown> = {};
      for (const key of OPERATOR_OWNED_KEYS)
        if (r[key] !== undefined && !valuesEqual(base[key], edited[key])) patch[key] = edited[key];
      if (found && !Object.keys(patch).length) throw new McpError('Nenhuma alteração no anúncio.');
      const after = produtoMercadoLivreLinkCollection.parse({
        ...base,
        ...patch,
        ultimaModificacao: ctx.now,
      });
      return {
        preview: {
          produtoId: r.produtoId,
          integracaoId: r.integracaoId,
          linkDocId,
          itemId: base.id,
          sellerId: remote.sellerId,
          estado: base.estado ?? null,
          status: base.status ?? null,
          motivo: r.motivo,
          antes: found ? editView(base) : null,
          depois: editView(after),
          pendencias: pending(after, category),
        },
        warnings: ['A aprovação salva no ERP. A publicação permanece manual.'],
        confirmations:
          r.novo && links.length ? ['Criar mais um anúncio para este produto na mesma conta.'] : [],
        links: ['/produtos/' + r.produtoId],
        apply: () => {
          const now = Date.now();
          if (found) ctx.tx.update(ref, { ...patch, ultimaModificacao: now });
          else ctx.tx.create(ref, { ...after, dataCadastro: now, ultimaModificacao: now });
        },
      };
    },
  },
};
