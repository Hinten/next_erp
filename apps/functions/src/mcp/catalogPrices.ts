import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { centavosDeReais } from '@delfrance/core/money';
import {
  listaDePrecosCollection,
  integracaoCollection,
  produtoCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  calcularPrecoEstrategia,
  computeRecalculoRow,
  custoEfetivo,
  idFromRefOrNull,
  INTEGRACAO_TIPO,
  integracaoTipoSchema,
  listaDePrecosSchema,
  pesoEfetivoOuRecusa,
  precoSchema,
  samePrecos,
  type KitResolucao,
  type KitResolucaoComDimensoes,
  type Produto,
} from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  composicaoFaltandoNaFamilia,
  dimensoesNaTransacao,
  novoMapaDimensoes,
  readFamily,
  guardFamily,
  productRef,
  version,
  type Family,
  type MapaDimensoes,
} from './catalogBase';
import { loadComponents, componentInfo, validateStoredRecipes } from './catalogKit';
import { McpError, type Projetado, type ToolContext } from './types';

export const pricing = z.strictObject({
  produtoIds: z.array(catalogId).min(1).max(50),
  listaId: catalogId,
  regra: z.discriminatedUnion('tipo', [
    z.strictObject({ tipo: z.literal('recalcular') }),
    z.strictObject({
      tipo: z.literal('percentual'),
      percentual: z
        .number()
        .positive()
        .max(100)
        .describe('Percentual de aumento: 5 representa 5%.'),
    }),
    z.strictObject({ tipo: z.literal('acrescimo'), reais: z.number().positive().max(99999999) }),
    z.strictObject({
      tipo: z.literal('valorFixo'),
      novoPreco: precoSchema.shape.valor.max(99999999),
    }),
  ]),
});

async function loadList(ctx: ToolContext, id: string) {
  const snap = await ctx.tx.get(listaDePrecosCollection.docRef(ctx.db, {}, id));
  const parsed = listaDePrecosSchema.safeParse(snap.data());
  if (!parsed.success || !parsed.data.ativo)
    throw new McpError('A lista de preços está ausente, inválida ou inativa.');
  return { data: parsed.data, versao: version(snap) };
}

const priceRow = (id: string, product: Produto) => ({
  ...product,
  id,
  categoriaId: idFromRefOrNull(product.categoriaProdutoOuterRef),
});

/**
 * `resolved` (the COST maps) plus the kit reader's map for `raizes` (#2358): a
 * kit is weighed from its components exactly as every send path weighs it — a
 * nested sub-kit by its own recipe, never its stored copy — and anything that
 * cannot be read is refused, never the crude 0.25 kg. `cache` is what this
 * transaction already read (`loadComponents`' `measurements`); the reader only
 * adds what is still missing, with masked `getAll`s, and the gained reads stay
 * in it for later callers. Transaction reads: call it before any staged write.
 */
async function comDimensoes(
  ctx: ToolContext,
  raizes: readonly { id: string; data: Produto }[],
  resolved: KitResolucao,
  cache: MapaDimensoes,
): Promise<KitResolucaoComDimensoes> {
  await dimensoesNaTransacao(ctx, raizes, cache);
  return { ...resolved, dimensoesByProdutoId: cache };
}

/**
 * Initial prices for a NEW produto (`propor_produto`). `measurements` = the
 * component reads `loadComponents` already made; without it the kit reader
 * reads the recipe's components again (still masked, still in the transaction).
 * A kit whose weight the reader refuses gets no price — the McpError carries
 * `computeRecalculoRow`'s message naming the kit and why.
 */
export async function initialPrices(
  ctx: ToolContext,
  id: string,
  product: Produto,
  lists: string[],
  resolved: KitResolucao,
  measurements: MapaDimensoes = novoMapaDimensoes(),
) {
  if (new Set(lists).size !== lists.length) throw new McpError('Lista de preços repetida.');
  if (!lists.length) return { precos: null, detalhes: [] };
  const precos: NonNullable<Produto['precos']> = {};
  const detalhes = [];
  const comPeso = await comDimensoes(ctx, [{ id, data: product }], resolved, measurements);
  for (const listaId of lists) {
    const { data, versao } = await loadList(ctx, listaId);
    const result = computeRecalculoRow(priceRow(id, product), comPeso, listaId, data);
    if (result.precoNovo === null || result.precoNovo <= 0 || result.precoNovo > 99999999)
      throw new McpError(result.erro ?? 'Sem fórmula válida para o preço inicial.');
    precos[listaId] = precoSchema.parse({ valor: result.precoNovo });
    detalhes.push({
      listaId,
      nome: data.nome,
      versao,
      preco: result.precoNovo,
      custo: result.custo,
    });
  }
  return { precos, detalhes };
}

// Loja Integrada-linked produtos are held, conservatively. This guard was written for the
// automatic price trigger (`gatilhoPreco.ts`), whose event could queue a decrease even when
// the ERP price went UP. That trigger was REMOVED (a Loja Integrada price now goes out only
// through an operator's click), but an operator's "Enviar preços" with the lowering box ticked
// still may lower, so the hold stays until someone decides to relax it. Hold even links not
// reflected in an anchor yet.
async function riskyAccounts(ctx: ToolContext, families: Family[]) {
  const ids = [
    ...new Set(
      families.flatMap((f) =>
        [f.parent, ...f.children].flatMap((p) => p.data.integracoesComProduto),
      ),
    ),
  ].sort();
  const risks = new Set<string>();
  const accounts: { integracaoId: string; versao: string | null }[] = [];
  const links = new Set<string>();
  const products = families.flatMap((f) => [f.parent, ...f.children]);
  for (let start = 0; start < products.length; start += 10) {
    await Promise.all(
      products.slice(start, start + 10).map(async ({ id }) => {
        const result = await ctx.tx.get(
          produtoLojaIntegradaLinkCollection.ref(ctx.db, { produtoId: id }).select().limit(1),
        );
        if (!result.empty) links.add(id);
      }),
    );
  }
  if (!ids.length) return { risks, accounts, links };
  if (ids.length > 100) throw new McpError('Separe o lote por conta para conferir as integrações.');
  const snaps = await ctx.tx.getAll(
    ...ids.map((id) => integracaoCollection.docRef(ctx.db, {}, catalogId.parse(id))),
    { fieldMask: ['tipo'] },
  );
  for (const snap of snaps) {
    const data = snap.data();
    accounts.push({ integracaoId: snap.id, versao: version(snap) });
    if (!data || !integracaoTipoSchema.safeParse(data.tipo).success) {
      risks.add(snap.id);
      continue;
    }
    if (data.tipo === INTEGRACAO_TIPO.lojaIntegrada) risks.add(snap.id);
  }
  return { risks, accounts, links };
}

export function priceGuard(current: number | null, next: number | null) {
  if (current === null || current <= 0) return 'O produto ainda não tem preço nesta lista.';
  if (next === null || !Number.isFinite(next) || next <= 0 || next > 99999999)
    return 'Não foi possível calcular um preço válido.';
  if (centavosDeReais(next) <= centavosDeReais(current)) return 'Somente aumentos são permitidos.';
  return null;
}

function prices(proposal: boolean) {
  return catalogTool(
    (proposal ? 'Proponha' : 'Simule') +
      ' somente aumentos em uma lista ativa, para até 50 IDs de produtos pai. O percentual 5 equivale a 5%. Confira os efeitos nas variações.',
    pricing,
    proposal ? 'proposal' : 'read',
    async (ctx, { produtoIds, listaId, regra }) => {
      if (new Set(produtoIds).size !== produtoIds.length)
        throw new McpError('Remova os produtos repetidos.');
      const { data: lista, versao } = await loadList(ctx, listaId);
      const families: Family[] = [];
      let members = 0;
      for (const id of produtoIds) {
        const family = await readFamily(ctx, id);
        guardFamily(family);
        members += family.children.length;
        if (members > 250) throw new McpError('Separe a seleção em lotes com até 250 variações.');
        families.push(family);
      }
      const { risks: risky, accounts, links } = await riskyAccounts(ctx, families);
      const inputs = await loadComponents(
        ctx,
        families.flatMap((f) =>
          [f.parent, ...f.children].flatMap((row) => Object.keys(row.data.componentesKit ?? {})),
        ),
      );
      // A kit's weight is computed from its components (#2358), reusing the
      // component reads above. Before any staged write: these are tx reads.
      const resolved = await comDimensoes(
        ctx,
        families.map((f) => f.parent),
        inputs.resolved,
        inputs.measurements,
      );
      const blocked: string[] = [];
      const confirmations: string[] = [];
      const warnings: string[] = [];
      const writes: { id: string; precos: Produto['precos'] }[] = [];
      const projeta: Projetado[] = [];
      const alteracoes = families.map(({ parent, children }) => {
        // An incomplete kit blocks its own row, never the other products of the batch.
        const incompleto = composicaoFaltandoNaFamilia({ parent, children });
        if (!incompleto) validateStoredRecipes([parent, ...children], inputs);
        const { id, data } = parent;
        const p = priceRow(id, data);
        const current = data.precos?.[listaId]?.valor ?? null;
        const cost = custoEfetivo(p, resolved).custo;
        const peso = pesoEfetivoOuRecusa(p, resolved);
        // Only `recalcular` prices by weight (and its error row already names the
        // kit); the other rules still must not SHOW a number nobody computed.
        if ('recusa' in peso && regra.tipo !== 'recalcular')
          warnings.push(
            'Peso do kit ' +
              (data.sku || id) +
              ' (' +
              id +
              ') não calculado (' +
              peso.recusa.motivo +
              ': ' +
              peso.recusa.ids.join(' → ') +
              '). Revise a composição no ERP.',
          );
        let next: number | null;
        let error: string | null = null;
        if (regra.tipo === 'recalcular') {
          const result = computeRecalculoRow(p, resolved, listaId, lista);
          next = result.precoNovo;
          error = result.erro;
        } else {
          const bounds = { valorMinimo: 0.01, valorMaximo: 99999999 };
          const result = calcularPrecoEstrategia(
            regra.tipo === 'valorFixo'
              ? { ...bounds, ...regra }
              : {
                  tipo: 'precoAtual',
                  ...bounds,
                  percentual: regra.tipo === 'percentual' ? regra.percentual / 100 : 0,
                  valorFixo: regra.tipo === 'acrescimo' ? regra.reais : 0,
                },
            { custo: cost, precoAtual: current, precoOutraTabela: null },
          );
          next = result.novo;
          error = result.erro;
        }
        error = incompleto ?? error ?? priceGuard(current, next);
        const propagates = data.propagatePriceToChildren;
        if (propagates && children.some((c) => !samePrecos(c.data.precos, data.precos)))
          error ??=
            'Os preços das variações divergem. A propagação sobrescreveria a tabela de alguma variação.';
        if (
          [parent, ...children].some(
            (row) =>
              links.has(row.id) ||
              row.data.integracoesComProduto.some((account) => risky.has(account)),
          )
        )
          error ??= 'Não é possível descartar uma redução na Loja Integrada. Use o fluxo manual.';
        if (error || next === null || current === null)
          blocked.push(id + ' — ' + (error ?? 'Preço inválido.'));
        else {
          if (centavosDeReais(next) * 5 > centavosDeReais(current) * 6)
            confirmations.push(
              'Confirmo o aumento acima de 20% em ' + (data.sku || id) + ' (' + id + ').',
            );
          const precos = { ...data.precos, [listaId]: { valor: next } };
          writes.push({ id, precos });
          // The ERP copies the table to the variations after the save (`onProdutoChanged`),
          // so a second list in the same edit must read them as already copied.
          for (const row of propagates ? [parent, ...children] : [parent])
            projeta.push({ id: row.id, data: { precos } });
        }
        if (!propagates) warnings.push(id + ' mantém os preços independentes das variações.');
        return {
          produtoId: id,
          versao: parent.versao,
          nome: data.nome,
          sku: data.sku,
          custo: cost,
          pesoKg: 'recusa' in peso ? null : peso.pesoKg,
          precoAtual: current,
          precoNovo: next,
          erro: error,
          propaga: propagates,
          variacoes: children.map((c) => ({
            produtoId: c.id,
            versao: c.versao,
            sku: c.data.sku,
            precoAtual: c.data.precos?.[listaId]?.valor ?? null,
            precoNovo: propagates ? next : (c.data.precos?.[listaId]?.valor ?? null),
          })),
        };
      });
      warnings.push('Os canais vinculados podem sincronizar os novos preços após a aprovação.');
      if (families.some((f) => f.parent.data.propagatePriceToChildren))
        warnings.push(
          'O ERP replica a tabela completa nas variações de forma assíncrona. Evite edições de preço concorrentes até concluir a sincronização.',
        );
      return {
        preview: {
          listaId,
          nomeLista: lista.nome,
          versao,
          regra,
          alteracoes,
          contas: accounts,
          componentes: componentInfo(inputs),
        },
        blocked,
        confirmations,
        warnings,
        ...(!proposal || blocked.length
          ? {}
          : {
              apply: () => {
                const now = Date.now();
                for (const write of writes)
                  ctx.tx.update(
                    productRef(ctx, write.id),
                    produtoCollection.parseMerge({ precos: write.precos, ultimaModificacao: now }),
                  );
              },
              projeta,
            }),
      };
    },
    PERM.integracao.read,
  );
}

export const simularPrecos = prices(false);
export const proporPrecos = prices(true);
