import {
  componentesQueLimitamEstoque,
  estoqueNoDeposito,
  formasDoDeposito,
  makeEstoqueUid,
  reapontarComponentesKit,
  unidadeVendavel,
} from '@delfrance/schemas';
import { estoqueCollection } from '../collections';
import {
  disponivelByProdutoIdFrom,
  quantidadeParaEnvioCore,
  type OpcoesDeQuantidade,
} from '../estoque';
import { catalogId, readProducts, type Family, type Item, type LeituraCatalogo } from './leitura';

/**
 * The channels' rule: a kit has what its components can build. The pedido screen also
 * adds the kit's own stock, but no sale ever takes from it.
 */
const COMO_OS_CANAIS: OpcoesDeQuantidade = {
  incluirEstoqueProprioDoKit: false,
  pularKitVirtual: false,
  estoqueMax: Number.POSITIVE_INFINITY,
};

/**
 * Units free to sell by produto id. A produto with no record there is absent; one with
 * two records and no way to choose is `null`.
 */
async function livresNoDeposito(ctx: LeituraCatalogo, ids: string[], depositoId: string) {
  const livres = new Map<string, number | null>();
  const unicos = [...new Set(ids)].filter((id) => catalogId.safeParse(id).success);
  if (unicos.length === 0) return livres;
  const canonicos = await ctx.tx.getAll(
    ...unicos.map((id) =>
      estoqueCollection.docRef(ctx.db, { produtoId: id }, makeEstoqueUid(id, depositoId)),
    ),
  );
  await Promise.all(
    unicos.map(async (id, i) => {
      const guardar = (dados: object) =>
        livres.set(id, disponivelByProdutoIdFrom([{ ...dados, parentId: id }])[id] ?? 0);
      const canonico = canonicos[i]?.data();
      if (canonico) return guardar(canonico);
      // A legacy record may have an automatic id.
      const { docs } = await ctx.tx.get(
        estoqueCollection
          .ref(ctx.db, { produtoId: id })
          .where('depositoOuterRef', 'in', [...formasDoDeposito(depositoId)])
          .limit(3),
      );
      const achado = estoqueNoDeposito({
        produtoId: id,
        depositoId,
        registros: docs.map((d) => ({ caminho: d.ref.path, dados: d.data() })),
      });
      if (achado.tipo === 'um') guardar(achado.registro.dados);
      else if (achado.tipo === 'ambiguo') livres.set(id, null);
    }),
  );
  return livres;
}

const unidadeDe = (item: Item) => unidadeVendavel({ ...item.data, id: item.id });

/**
 * Whether one unit of each thing a family sells is free in the depósito, by produto id:
 * its variations, or the product itself when it has none. One whose stock cannot be
 * determined is absent. A snapshot, not a reservation.
 *
 * In a family of one, either record may hold what is left of the units, and a kit may
 * name either. Both are read, and the parent answers only when the unit has no record.
 */
export async function disponibilidadeDaFamilia(
  ctx: LeituraCatalogo,
  { parent, children }: Family,
  depositoId: string,
): Promise<Map<string, boolean>> {
  const unidades = children.length > 0 ? children : [parent];
  const soUma = children.length === 1 && unidadeDe(parent) === children[0]?.id;

  const receitas = new Map(
    unidades
      .filter((u) => u.data.ehKit || u.data.ehKitVirtual)
      .map((u) => {
        const propria = u.data.componentesKit;
        // Old saves marked the only unit as a kit and left the recipe on the parent.
        const vazia = Object.keys(propria ?? {}).length === 0;
        return [u.id, vazia && soUma ? parent.data.componentesKit : propria] as const;
      }),
  );
  const nomeados = [...receitas.values()].flatMap((r) =>
    componentesQueLimitamEstoque(r).map(([id]) => id),
  );
  const legiveis = (ids: string[]) =>
    readProducts(
      ctx,
      ids.filter((id) => catalogId.safeParse(id).success),
    );
  const componentes = await legiveis(nomeados);
  const paisDeles = await legiveis(
    [...componentes.values()].flatMap((c) => (c.data.paiId ? [c.data.paiId] : [])),
  );

  /**
   * The parent that may still hold the units of its only child, by the child's id. A
   * kit's own stock is a leftover that no sale takes from, so it never answers.
   */
  const reserva = new Map<string, string>();
  for (const item of [...componentes.values(), ...paisDeles.values(), ...(soUma ? [parent] : [])])
    if (!item.data.ehKit && !item.data.ehKitVirtual && unidadeDe(item) !== item.id)
      reserva.set(unidadeDe(item), item.id);
  const resolver = (id: string) => {
    const item = componentes.get(id);
    return item ? unidadeDe(item) : id;
  };

  const lidos = [...unidades.map((u) => u.id), ...nomeados.map(resolver)];
  const livres = await livresNoDeposito(
    ctx,
    [...lidos, ...lidos.flatMap((id) => reserva.get(id) ?? [])],
    depositoId,
  );
  /** Null = cannot be determined. */
  const saldo = (id: string): number | null => {
    const proprio = livres.get(id);
    if (proprio !== undefined) return proprio;
    const pai = reserva.get(id);
    const doPai = pai === undefined ? undefined : livres.get(pai);
    return doPai === undefined ? 0 : doPai;
  };

  const saida = new Map<string, boolean>();
  for (const u of unidades) {
    const receita = receitas.get(u.id);
    // A parent and its own unit in one recipe take from the same stock.
    const { componentesKit } = reapontarComponentesKit(receita, resolver);
    const limitam = componentesQueLimitamEstoque(componentesKit).map(([id]) => id);
    const saldos = Object.fromEntries(limitam.map((id) => [id, saldo(resolver(id))]));
    const proprio = saldo(u.id);
    if (limitam.length > 0 ? Object.values(saldos).includes(null) : proprio === null) continue;
    const quantidade = quantidadeParaEnvioCore(
      {
        ehKit: u.data.ehKit,
        ehKitVirtual: u.data.ehKitVirtual,
        componentesKit,
        ownDisponivel: proprio ?? 0,
        disponivelByProdutoId: saldos,
      },
      COMO_OS_CANAIS,
    );
    saida.set(u.id, (quantidade ?? 0) >= 1);
  }
  return saida;
}
