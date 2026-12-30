import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { tabelaDeMedidasCollection } from '@delfrance/data/admin/collections';
import {
  CAMPOS_DIMENSOES_KIT,
  fotoSchema,
  MCP_EDICAO_AREAS,
  sameCombo,
  varianteFakePath,
  planejarSincronizacaoDoMembroUnico,
  produtoSchema,
  type McpEdicaoArea,
} from '@delfrance/schemas';
import type { Principal } from './auth';
import {
  catalogId,
  catalogTool,
  extraFields,
  filhosProjetados,
  guardFamily,
  MAX_VARIANTS,
  productFields,
  productLink,
  readExtra,
  readFamily,
  validateProduct,
  type Family,
  type Item,
} from './catalogBase';
import { fields, proporAlteracaoProduto } from './catalog';
import { kitInput, proporKit, recipeInput } from './catalogKit';
import { pricing, proporPrecos } from './catalogPrices';
import {
  applyChildren,
  childEditSchema,
  dimensoesDaPrevia,
  previewChild,
  projetaFilhos,
  proporAlteracaoVariacoes,
  proporVariacoes,
  variantSelection,
  variationSchema,
} from './catalogVariants';
import { marketplaceRemote } from './marketplace';
import { mediaTools, organize as organizeMedia, promoteMedia, view } from './media';
import { chartTools, localChartLink, productChart } from './mlCharts';
import { organize as organizePhotos, photoBits, photoTools, promote } from './photos';
import { Problems } from './problems';
import { McpError, type Projetado, type Tool, type ToolContext, type ToolResult } from './types';

const media = organizeMedia.omit({ id: true, tipo: true });
/** `propor_kit`'s input, where a variation this same proposal creates is named by its options. */
const kitDaEdicao = kitInput.omit({ produtoId: true }).extend({
  variacoes: z
    .array(
      z
        .strictObject({
          produtoId: catalogId.optional(),
          opcoes: variantSelection.max(8).optional(),
          componentes: recipeInput,
        })
        .refine(
          (v) => !v.produtoId !== !v.opcoes,
          'Informe produtoId de uma variação que já existe ou opcoes de uma nova.',
        ),
    )
    .max(MAX_VARIANTS)
    .default([]),
});
/** One key per part (`MCP_EDICAO_AREAS`), each with the input of the tool that does only it. */
export const editInput = z.strictObject({
  produtoId: catalogId,
  alteracoes: fields.optional(),
  variacoes: childEditSchema.omit({ produtoId: true }).optional(),
  novasVariacoes: variationSchema.omit({ produtoId: true }).optional(),
  kit: kitDaEdicao.optional(),
  tabelaMedidas: productChart.optional(),
  fotos: organizePhotos
    .omit({ owner: true, id: true })
    .extend({ uploadIds: organizePhotos.shape.uploadIds.default([]) })
    .optional(),
  videos: media.optional(),
  anexos: media.optional(),
  precos: z
    .array(pricing.omit({ produtoIds: true }))
    .min(1)
    .max(10)
    .optional(),
});
type Input = z.infer<typeof editInput>;
type Bag = Record<string, unknown>;
type Passo = { tool: Tool; input: Bag };

const VINCULO = 'propor_vinculo_tabela';
const ROTULO: Record<McpEdicaoArea, string> = {
  novasVariacoes: 'Novas variações',
  kit: 'Composição do kit',
  variacoes: 'Dados das variações',
  alteracoes: 'Dados do produto',
  tabelaMedidas: 'Tabela de medidas',
  fotos: 'Fotos',
  videos: 'Vídeos',
  anexos: 'Anexos',
  precos: 'Preços',
};
/** The parts whose result a part reads: with one refused, its own answer would be noise. */
const DEPENDE: Partial<Record<McpEdicaoArea, readonly McpEdicaoArea[]>> = {
  kit: ['novasVariacoes'],
  variacoes: ['novasVariacoes', 'kit'],
  alteracoes: ['novasVariacoes', 'kit'],
  tabelaMedidas: ['novasVariacoes'],
  fotos: ['novasVariacoes'],
  precos: ['novasVariacoes', 'kit', 'alteracoes'],
};
/** The parts that write variations themselves; prices reach them later, through the ERP. */
const DA_FAMILIA: readonly McpEdicaoArea[] = ['novasVariacoes', 'kit', 'variacoes', 'alteracoes'];

/** The existing tool, and its input, that does each part. */
function passos(area: McpEdicaoArea, input: Omit<Input, 'kit'> & { kit?: Bag }): Passo[] {
  const { produtoId } = input;
  const de = (tool: Tool, parte: Bag | undefined, dono: Bag = { produtoId }): Passo[] =>
    parte ? [{ tool, input: { ...dono, ...parte } }] : [];
  switch (area) {
    case 'novasVariacoes':
      return de(proporVariacoes, input.novasVariacoes);
    case 'kit':
      return de(proporKit, input.kit);
    case 'variacoes':
      return de(proporAlteracaoVariacoes, input.variacoes);
    case 'alteracoes':
      return de(proporAlteracaoProduto, input.alteracoes && { alteracoes: input.alteracoes });
    case 'tabelaMedidas':
      return de(chartTools[VINCULO]!, input.tabelaMedidas);
    case 'fotos':
      return de(photoTools.organizar_fotos!, input.fotos, { owner: 'product', id: produtoId });
    case 'videos':
      return de(mediaTools.organizar_midia!, input.videos, { id: produtoId, tipo: 'video' });
    case 'anexos':
      return de(mediaTools.organizar_midia!, input.anexos, { id: produtoId, tipo: 'anexo' });
    case 'precos':
      return (input.precos ?? []).flatMap((p) => de(proporPrecos, p, { produtoIds: [produtoId] }));
  }
}

/**
 * The kit with every variation named by id. One that this proposal creates has no id the
 * agent could know, so it is found by its options in the family as the earlier part leaves it.
 */
async function comVariacoesNovas(ctx: ToolContext, { produtoId, kit }: Input) {
  const novas = kit ? filhosProjetados(ctx, produtoId) : [];
  if (!kit || (!novas.length && !kit.variacoes.some((v) => v.opcoes))) return kit;
  const { children } = await readFamily(ctx, produtoId);
  const problems = new Problems();
  const variacoes: Bag[] = [];
  for (const [i, { opcoes, ...receita }] of kit.variacoes.entries())
    await problems.run(
      () => {
        const uids = opcoes?.map((o) => varianteFakePath(o.grupoId, o.varianteId));
        const id = uids
          ? children.find((c) => sameCombo(c.data.variacoesUid ?? [], uids))?.id
          : receita.produtoId;
        if (!id)
          throw new McpError(
            'opcoes precisa citar uma opção de cada grupo e formar uma variação deste produto ou de novasVariacoes.',
          );
        variacoes.push({ ...receita, produtoId: id });
      },
      'variacoes[' + String(i) + ']: ',
    );
  problems.done();
  // Every one that is missing, or the agent learns about the existing ones only on the next call.
  const faltando = children.filter((c) => !variacoes.some((v) => v.produtoId === c.id));
  const criada = (id: string) => novas.some((n) => n.id === id);
  if (novas.length && faltando.length)
    throw new McpError(
      'Envie em kit.variacoes a composição de cada variação: as existentes pelo produtoId e as criadas em novasVariacoes pelas opções (opcoes). Faltam: ' +
        faltando
          .map((c) =>
            criada(c.id)
              ? c.data.nome + ' (nova)'
              : (c.data.sku ?? c.data.nome) + ' (' + c.id + ')',
          )
          .join(', ') +
        '.',
    );
  return { ...kit, variacoes };
}

/** Lays one part's result over what the earlier parts of the same proposal left. */
function acumular(projecao: Map<string, Omit<Projetado, 'id'>>, linhas: Projetado[] = []) {
  for (const { id, data, novo } of linhas) {
    const antes = projecao.get(id);
    projecao.set(id, {
      data: { ...antes?.data, ...data },
      ...(novo || antes?.novo ? { novo: true as const } : {}),
    });
  }
}

/** What a new variation is born with: the parent as this proposal leaves it, not as it was. */
function herdados({ alteracoes }: Input): Bag {
  return Object.fromEntries(
    (['nome', 'codPai', ...CAMPOS_DIMENSOES_KIT] as const).flatMap((campo) =>
      alteracoes?.[campo] === undefined ? [] : [[campo, alteracoes[campo]]],
    ),
  );
}

/** An order names the existing variations; the ones created here have no id yet and follow them. */
function comNovasNoFim(ctx: ToolContext, input: Input): Input {
  const { produtoId, variacoes } = input;
  if (!variacoes?.ordem) return input;
  const novas = filhosProjetados(ctx, produtoId)
    .map(({ id }) => id)
    .filter((id) => !variacoes.ordem!.includes(id));
  return { ...input, variacoes: { ...variacoes, ordem: [...variacoes.ordem, ...novas] } };
}

/**
 * The single unit of a simple product, kept as one of its new variations. It mirrored the
 * parent until this proposal, so it also takes what `alteracoes` changes there, as it does
 * when the parent is edited first and the variations are created after. What a combination
 * decides (name, SKU, no GTIN) stays. Nothing repairs it later: `onProdutoChanged` keeps
 * only a unit that is still single in step.
 */
function unidadeReaproveitada(
  ctx: ToolContext,
  { parent, implicit }: Family,
  projecao: ReadonlyMap<string, Omit<Projetado, 'id'>>,
  alteracoes: ToolResult,
): ToolResult[] {
  const depois = alteracoes.projeta?.find(({ id }) => id === parent.id)?.data;
  if (!implicit || !depois) return [];
  const {
    nome: _nome,
    sku: _sku,
    gtin: _gtin,
    ...patch
  } = planejarSincronizacaoDoMembroUnico(
    parent.data,
    produtoSchema.parse({ ...parent.data, ...depois }),
    implicit.data,
  ) ?? {};
  if (!Object.keys(patch).length) return [];
  const { id } = implicit;
  const before: Item = {
    ...implicit,
    data: produtoSchema.parse({ ...implicit.data, ...projecao.get(id)?.data }),
  };
  const after = produtoSchema.parse({ ...before.data, ...patch });
  validateProduct(id, after, after.ehKit);
  const plano = [{ id, before, after, patch }];
  return [
    {
      preview: {},
      apply: () => applyChildren(ctx, plano, Date.now()),
      projeta: projetaFilhos(plano),
    },
  ];
}

type Componente = { produtoId: string };
/** One list for the kit and every price: they read the same components. */
function componentes(resultados: ToolResult[]) {
  const porId = new Map(
    resultados
      .flatMap((r) => (r.preview.componentes as Componente[] | undefined) ?? [])
      .map((c) => [c.produtoId, c]),
  );
  return [...porId.values()].sort((a, b) => a.produtoId.localeCompare(b.produtoId));
}

/**
 * Every change to one existing product, run through the tools that make each change
 * alone, in the order of `MCP_EDICAO_AREAS`. All of it is read before anything is
 * written, and each part reads the family as the earlier ones leave it (`projecao`),
 * so the writes can then be applied one after the other in the same transaction.
 */
async function editar(ctx: ToolContext, input: Input): Promise<ToolResult> {
  const { produtoId } = input;
  const areas = MCP_EDICAO_AREAS.filter((area) => input[area] !== undefined);
  if (!areas.length) throw new McpError('Informe ao menos uma alteração do produto.');
  const listas = (input.precos ?? []).map((p) => p.listaId);
  if (new Set(listas).size !== listas.length) throw new McpError('Lista de preços repetida.');
  const atual = await readFamily(ctx, produtoId);
  guardFamily(atual);

  const problems = new Problems();
  const projecao = new Map<string, Omit<Projetado, 'id'>>();
  const feitas = new Map<McpEdicaoArea, ToolResult[]>();
  const tocadas = new Set<string>();
  for (const area of areas) {
    if (DEPENDE[area]?.some((outra) => areas.includes(outra) && !feitas.has(outra))) continue;
    const visao = new Map(projecao);
    if (area === 'novasVariacoes') acumular(visao, [{ id: produtoId, data: herdados(input) }]);
    const resultados = await problems.run(async () => {
      const prontos: ToolResult[] = [];
      const parte =
        area === 'kit'
          ? { ...input, kit: await comVariacoesNovas({ ...ctx, projecao: visao }, input) }
          : area === 'variacoes'
            ? comNovasNoFim({ ...ctx, projecao: visao }, input)
            : input;
      for (const passo of passos(area, parte)) {
        const r = await passo.tool.run({ ...ctx, projecao: visao }, passo.input);
        acumular(visao, r.projeta);
        prontos.push(r);
        if (area === 'alteracoes' && input.novasVariacoes)
          prontos.push(...unidadeReaproveitada(ctx, atual, visao, r));
      }
      return prontos;
    }, ROTULO[area] + ': ');
    if (!resultados) continue;
    feitas.set(area, resultados);
    for (const { projeta } of resultados) {
      acumular(projecao, projeta);
      if (DA_FAMILIA.includes(area)) projeta?.forEach(({ id }) => tocadas.add(id));
    }
  }
  problems.done();

  const final = await readFamily({ ...ctx, projecao }, produtoId);
  const antes = new Map(atual.children.map((c) => [c.id, c]));
  const filhos = final.children
    .filter((c) => tocadas.has(c.id))
    .map((c) => ({ id: c.id, before: antes.get(c.id) ?? null, after: c.data, patch: null }));
  const dimensoes = await dimensoesDaPrevia(
    ctx,
    { id: produtoId, antes: atual.parent.data, depois: final.parent.data },
    filhos,
  );
  const previa = (area: McpEdicaoArea) => feitas.get(area)?.[0]?.preview;
  const dados = previa('alteracoes');
  const [extraAntes, extraDepois] = [dados?.antes, dados?.depois].map(
    (lado) => (lado as Bag | undefined)?.extraData,
  );
  const ordem = previa('variacoes');
  const tabela = previa('tabelaMedidas');
  const precos = feitas.get('precos');
  const lista = (r: ToolResult) => String(r.preview.nomeLista) + ' — ';
  const textos = (
    pegar: (r: ToolResult) => string[] | undefined,
    prefixo: (area: McpEdicaoArea, r: ToolResult) => string,
  ) => [
    ...new Set(
      [...feitas].flatMap(([area, rs]) =>
        rs.flatMap((r) => (pegar(r) ?? []).map((texto) => prefixo(area, r) + texto)),
      ),
    ),
  ];
  const removidos = (['videos', 'anexos'] as const).filter(
    (area) => (previa(area)?.removidos as unknown[] | undefined)?.length,
  );
  return {
    preview: {
      produtoId,
      nome: atual.parent.data.nome,
      versao: atual.parent.versao,
      antes: {
        ...productFields(atual.parent.data, dimensoes.antes?.get(produtoId)),
        ...(dados ? { extraData: extraAntes } : {}),
      },
      depois: {
        ...productFields(final.parent.data, dimensoes.depois?.get(produtoId)),
        ...(dados ? { extraData: extraDepois } : {}),
      },
      variacoes: filhos.map(previewChild(dimensoes)),
      ...(dados ? { versaoExtra: dados.versaoExtra, categoria: dados.categoria } : {}),
      ...(ordem?.ordemDepois
        ? {
            // As stored, without the variations this proposal creates.
            ordemAntes: atual.children.map((c) => c.data.sku ?? c.id),
            ordemDepois: ordem.ordemDepois,
          }
        : {}),
      ...(previa('novasVariacoes') ? { grupos: previa('novasVariacoes')!.grupos } : {}),
      ...(previa('kit') || precos
        ? { componentes: componentes([...(feitas.get('kit') ?? []), ...(precos ?? [])]) }
        : {}),
      ...(tabela
        ? { tabelaMedidas: { ...tabela, nome: await nomeDaTabela(ctx, input.tabelaMedidas!) } }
        : {}),
      ...(previa('fotos') ? { fotos: previa('fotos') } : {}),
      ...(previa('videos') ? { videos: previa('videos') } : {}),
      ...(previa('anexos') ? { anexos: previa('anexos') } : {}),
      ...(precos
        ? { precos: precos.map(({ preview: { componentes: _, ...linha } }) => linha) }
        : {}),
    },
    warnings: textos(
      (r) => r.warnings,
      (area) => ROTULO[area] + ': ',
    ),
    blocked: textos(
      (r) => r.blocked,
      (area, r) => ROTULO[area] + ': ' + (area === 'precos' ? lista(r) : ''),
    ),
    confirmations: [
      ...textos(
        (r) => r.confirmations,
        (area, r) => (area === 'precos' ? lista(r) : ''),
      ),
      // `onProdutoChanged`'s media step marks for deletion the file of a video or attachment that leaves the
      // product. Photos are archived instead.
      ...removidos.map(
        (area) =>
          'Confirmo a exclusão definitiva dos ' +
          (area === 'videos' ? 'vídeos' : 'anexos') +
          ' removidos.',
      ),
    ],
    links: [productLink(produtoId)],
    apply: () => {
      for (const rs of feitas.values()) for (const r of rs) r.apply?.();
    },
  };
}

/**
 * The product as it is now, in the shape of a complete edit's preview, so a merge can compare
 * what each proposal was made from with what is stored (`merge.ts`).
 */
export async function estadoDoProduto(ctx: ToolContext, produtoId: string): Promise<Bag> {
  const { parent, children } = await readFamily(ctx, produtoId);
  const extra = await readExtra(ctx, produtoId);
  const { data } = parent;
  return {
    antes: {
      ...productFields(data),
      extraData: extra.data ? extraFields.parse(extra.data) : null,
    },
    variacoes: children.map((c) => ({ produtoId: c.id, antes: productFields(c.data) })),
    ordemAntes: children.map((c) => c.data.sku ?? c.id),
    tabelaMedidas: { antes: data.tabelaDeMedidasModaUid },
    fotos: { before: z.array(fotoSchema).parse(data.fotos ?? []) },
    videos: { antes: view(data.videos ?? []) },
    anexos: { antes: view(data.anexos ?? []) },
    precos: Object.entries(data.precos ?? {}).map(([listaId, { valor }]) => ({
      listaId,
      alteracoes: [{ precoAtual: valor }],
    })),
  };
}

async function nomeDaTabela(ctx: ToolContext, { tabMediId }: z.infer<typeof productChart>) {
  const snap = await ctx.tx.get(tabelaDeMedidasCollection.docRef(ctx.db, {}, tabMediId));
  return (snap.get('nome') as unknown) ?? null;
}

export const proporEdicaoProduto: Tool = {
  ...catalogTool(
    'Proponha todas as alterações de UM produto existente em uma única revisão: dados do produto (alteracoes), dados e ordem das variações (variacoes), combinações novas (novasVariacoes), composição (kit), tabela de medidas, fotos, vídeos, anexos e aumentos de preço. Envie só as partes que mudam: cada uma aceita os mesmos campos da ferramenta que faz só aquilo. Prefira esta ferramenta sempre que o pedido tocar mais de uma parte. As partes são aplicadas em ordem fixa (novas variações, kit, variações, dados do produto, tabela, fotos, vídeos, anexos, preços) e cada uma já considera as anteriores: um preço recalculado usa o custo novo. Tudo é aplicado junto ou nada é. Uma recusa lista os problemas por parte. Para um produto novo use propor_produto.',
    editInput,
    'proposal',
    editar,
  ),
  // Read for the proposals list too, so it must accept any stored input.
  inputPermissions: (input) =>
    (input.fotos || input.videos || input.anexos ? photoBits : 0n) |
    (input.precos || (input.tabelaMedidas as Bag | undefined)?.integracaoId
      ? PERM.integracao.read
      : 0n),
  /** The guides of the product's listings, asked of Mercado Livre as the single tool does. */
  async prepare({ db, actor }, raw) {
    const { produtoId, tabelaMedidas } = editInput.parse(raw);
    if (!tabelaMedidas) return;
    const vinculo = { produtoId, ...tabelaMedidas };
    if (await localChartLink(db, VINCULO, vinculo)) return;
    return marketplaceRemote(VINCULO, vinculo, actor.uid);
  },
};

const enviados = (input: Bag) => {
  const { produtoId, fotos, videos, anexos } = editInput.parse(input);
  return {
    produtoId,
    fotos: fotos?.uploadIds ?? [],
    videos: videos?.uploadIds ?? [],
    anexos: anexos?.uploadIds ?? [],
  };
};
/** The record a complete edit copies files to, or null when it carries none. */
export function editOwner(input: Bag): [unknown, unknown] | null {
  const { produtoId, fotos, videos, anexos } = enviados(input);
  return fotos.length || videos.length || anexos.length ? ['product', produtoId] : null;
}
/**
 * Approval's copy of the staged files, through the same promoters as `organizar_fotos` and
 * `organizar_midia`. Outside any transaction, under the review's lock on the product.
 */
export async function promoteEdit(db: Firestore, actor: Principal, input: Bag) {
  const { produtoId: id, fotos, videos, anexos } = enviados(input);
  if (fotos.length) await promote(db, actor, { owner: 'product', id, uploadIds: fotos });
  if (videos.length) await promoteMedia(db, actor, { id, tipo: 'video', uploadIds: videos });
  if (anexos.length) await promoteMedia(db, actor, { id, tipo: 'anexo', uploadIds: anexos });
}
