import {
  documentId,
  getDocsFromServer,
  orderBy,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { buildQuery, groupQuery, paginate, parseSoftRead, whereOp } from '@delfrance/data';
import {
  caminhoEstoque,
  componentesKitSchema,
  componentesQueLimitamEstoque,
  estoqueDisponivel,
  estoqueNoDeposito,
  formasDoDeposito,
  paiParaSkuExato,
  produtoSchema,
  quantidadeParaEnvioCore,
  reapontarComponentesKit,
  resolverCandidatosSkuExato,
  segmentoDeCaminho,
  unidadeVendavel,
  type ComponentesKit,
  type DocEstoque,
  type EstoqueProduto,
  type Produto,
} from '@delfrance/schemas';
import { estoqueProdutoCollection } from '@/lib/data/estoqueProdutoCollection';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { lookupByValue } from '@/lib/data/lookupByValue';
import { produtoCollection } from '@/lib/data/produtoCollection';

type IdentidadeEstoque = {
  /** Saleable product id identifying the shared stock pool. */
  estoqueId: string;
};

export type EstoqueTikTokPorSku =
  | ({ status: 'ok'; quantidade: number } & IdentidadeEstoque)
  | ({ status: 'estoque-indeterminado' } & IdentidadeEstoque)
  | { status: 'sku-nao-encontrado' }
  | { status: 'sku-ambiguo' };

const TAMANHO_IN = 30;
const LEITURAS_PARALELAS = 8;
const TAMANHO_PAGINA_ESTOQUES = 300;

function candidato(id: string, produto: Produto) {
  return {
    produtoId: id,
    ehKit: produto.ehKit === true,
    familia: { id, paiId: produto.paiId, filhoUnicoId: produto.filhoUnicoId },
  };
}

async function carregarCandidatos(db: Firestore, skus: readonly string[]) {
  const produtos = new Map<string, Produto>();
  const porSku = new Map<string, ReturnType<typeof candidato>[]>();
  const lotes: string[][] = [];
  for (let i = 0; i < skus.length; i += TAMANHO_IN) lotes.push(skus.slice(i, i + TAMANHO_IN));
  const source = { collection: produtoCollection };
  for (let i = 0; i < lotes.length; i += LEITURAS_PARALELAS) {
    // One-shot pipelines, which always read the server. A `getDocsFromServer`
    // here was a Listen `in`, and on Firestore Enterprise EACH batch walked all
    // of `produtos` — 46.9k read units, measured on production — whatever index
    // exists (`lib/data/lookupByValue.ts`).
    const lidos = await Promise.all(
      lotes
        .slice(i, i + LEITURAS_PARALELAS)
        .map((lote) =>
          lookupByValue(db, { source, where: { field: 'sku', op: 'in', value: lote } }),
        ),
    );
    for (const rows of lidos) {
      for (const row of rows) {
        // Parsed exactly as the collection converter would have.
        const produto = parseSoftRead(produtoSchema, row.data, row.ref.path);
        if (typeof produto.sku !== 'string') continue;
        produtos.set(row.id, produto);
        const candidatos = porSku.get(produto.sku) ?? [];
        // Three matching products already prove this SKU cannot collapse to a single member.
        if (candidatos.length < 3) candidatos.push(candidato(row.id, produto));
        porSku.set(produto.sku, candidatos);
      }
    }
  }
  return { produtos, porSku };
}

async function carregarProdutos(
  db: Firestore,
  produtos: Map<string, Produto>,
  ids: Iterable<string | null | undefined>,
) {
  const faltantes = [...new Set(ids)].filter(
    (id): id is string => typeof id === 'string' && segmentoDeCaminho(id) && !produtos.has(id),
  );
  const porVez = TAMANHO_IN * LEITURAS_PARALELAS;
  for (let i = 0; i < faltantes.length; i += porVez) {
    const docs = await getDocsByIds(
      db,
      produtoCollection,
      faltantes.slice(i, i + porVez),
      {},
      {
        source: 'server',
      },
    );
    for (const [id, produto] of docs) produtos.set(id, produto);
  }
}

async function carregarEstoqueDoDeposito(
  db: Firestore,
  depositoId: string,
  ids: ReadonlySet<string>,
) {
  const registros = new Map<string, DocEstoque[]>();
  if (ids.size === 0) return registros;

  const base = groupQuery(db, 'estoques', estoqueProdutoCollection.converter);
  // The existing group index covers depósito + document id. Filtering by parentId
  // would omit legacy stock records that have only the owner in the document path.
  const filtros = [
    whereOp('depositoOuterRef', 'in', formasDoDeposito(depositoId)),
    orderBy(documentId()),
  ];
  let after: QueryDocumentSnapshot<EstoqueProduto> | undefined;
  for (;;) {
    const snap = await getDocsFromServer(
      buildQuery(base, [...filtros, ...paginate({ after, pageSize: TAMANHO_PAGINA_ESTOQUES })]),
    );
    for (const doc of snap.docs) {
      const caminho = doc.ref.path;
      const partes = caminhoEstoque(caminho);
      if (partes === null || !ids.has(partes.produtoId)) continue;
      const rows = registros.get(partes.produtoId) ?? [];
      rows.push({ caminho, dados: doc.data() });
      registros.set(partes.produtoId, rows);
    }
    after = snap.docs.at(-1);
    if (snap.size < TAMANHO_PAGINA_ESTOQUES || after === undefined) return registros;
  }
}

function lerSaldo(
  produtoId: string,
  depositoId: string,
  registros: ReadonlyMap<string, DocEstoque[]>,
  paiId: string | null,
): number | null {
  const proprio = estoqueNoDeposito({
    produtoId,
    depositoId,
    registros: registros.get(produtoId) ?? [],
  });
  // As in the order stock display, a soldable member's own row wins, including
  // explicit zero. Check its former parent stock only when the member has no row.
  const saldo =
    proprio.tipo === 'nenhum' && paiId !== null
      ? estoqueNoDeposito({ produtoId: paiId, depositoId, registros: registros.get(paiId) ?? [] })
      : proprio;
  if (saldo.tipo === 'nenhum') return 0;
  if (saldo.tipo === 'ambiguo') return null;
  const { quantidade = 0, quantidadeReservada = 0 } = saldo.registro.dados;
  if (
    typeof quantidade !== 'number' ||
    typeof quantidadeReservada !== 'number' ||
    !Number.isFinite(quantidade) ||
    !Number.isFinite(quantidadeReservada)
  )
    return null;
  return estoqueDisponivel({ quantidade, quantidadeReservada });
}

type Composicao = {
  ehKit: boolean;
  ehKitVirtual: boolean;
  componentesKit: ComponentesKit | null;
};

function lerComposicao(produto: Produto): Composicao | null {
  const ehKit = produto.ehKit === true;
  const ehKitVirtual = produto.ehKitVirtual === true;
  if (!(ehKit || ehKitVirtual) || produto.componentesKit == null) {
    return { ehKit, ehKitVirtual, componentesKit: null };
  }
  const componentes = componentesKitSchema.safeParse(produto.componentesKit);
  return componentes.success ? { ehKit, ehKitVirtual, componentesKit: componentes.data } : null;
}

/** Reads one ERP warehouse from the server, returning no number for a row that cannot be verified. */
export async function lerEstoqueTikTok(
  db: Firestore,
  depositoId: string,
  skus: readonly string[],
): Promise<ReadonlyMap<string, EstoqueTikTokPorSku>> {
  const lista = [...new Set(skus)].filter(Boolean);
  const resultado = new Map<string, EstoqueTikTokPorSku>();
  if (lista.length === 0) return resultado;

  const { produtos, porSku } = await carregarCandidatos(db, lista);
  await carregarProdutos(db, produtos, [...porSku.values()].map(paiParaSkuExato));

  const porSkuResolvido = new Map<string, string>();
  for (const sku of lista) {
    const candidatos = porSku.get(sku) ?? [];
    const paiId = paiParaSkuExato(candidatos);
    const pai = paiId === null ? undefined : produtos.get(paiId);
    const match = resolverCandidatosSkuExato(
      candidatos,
      paiId !== null && pai !== undefined ? candidato(paiId, pai) : undefined,
    );
    if (match.produtoId === null) {
      resultado.set(sku, {
        status: match.via === 'ambiguous-sku' ? 'sku-ambiguo' : 'sku-nao-encontrado',
      });
    } else {
      porSkuResolvido.set(sku, match.produtoId);
    }
  }

  const idsResolvidos = new Set(porSkuResolvido.values());
  await carregarProdutos(db, produtos, idsResolvidos);
  const composicoes = new Map<string, Composicao>();
  for (const produtoId of idsResolvidos) {
    const produto = produtos.get(produtoId);
    const composicao = produto === undefined ? null : lerComposicao(produto);
    if (composicao !== null) composicoes.set(produtoId, composicao);
  }
  const componentesIds = [...composicoes.values()].flatMap(({ componentesKit }) =>
    Object.keys(componentesKit ?? {}),
  );
  await carregarProdutos(db, produtos, componentesIds);
  const unidades = new Map<string, string>();
  for (const id of componentesIds) {
    const produto = produtos.get(id);
    if (produto !== undefined) unidades.set(id, unidadeVendavel({ ...produto, id }));
  }

  const unidadesIds = new Set([...idsResolvidos, ...unidades.values()]);
  await carregarProdutos(db, produtos, unidadesIds);
  await carregarProdutos(
    db,
    produtos,
    [...unidadesIds].map((id) => produtos.get(id)?.paiId),
  );

  const fallbackPorUnidade = new Map<string, string>();
  for (const id of unidadesIds) {
    const paiId = produtos.get(id)?.paiId;
    const pai = paiId == null ? undefined : produtos.get(paiId);
    if (paiId != null && pai?.ehKit !== true && pai?.filhoUnicoId === id) {
      fallbackPorUnidade.set(id, paiId);
    }
  }
  const registros = await carregarEstoqueDoDeposito(
    db,
    depositoId,
    new Set([...unidadesIds, ...fallbackPorUnidade.values()]),
  );
  const saldoDe = (id: string) =>
    produtos.has(id)
      ? lerSaldo(id, depositoId, registros, fallbackPorUnidade.get(id) ?? null)
      : null;

  for (const [sku, produtoId] of porSkuResolvido) {
    const composicao = composicoes.get(produtoId);
    const quantidade =
      composicao === undefined
        ? null
        : quantidadePorComposicao(composicao, produtoId, unidades, saldoDe);
    if (quantidade === null || !Number.isSafeInteger(quantidade)) {
      resultado.set(sku, { status: 'estoque-indeterminado', estoqueId: produtoId });
    } else {
      resultado.set(sku, { status: 'ok', estoqueId: produtoId, quantidade });
    }
  }
  return resultado;
}

function quantidadePorComposicao(
  composicao: Composicao,
  produtoId: string,
  unidades: ReadonlyMap<string, string>,
  saldoDe: (id: string) => number | null,
): number | null {
  const origem = composicao.componentesKit;
  if (componentesQueLimitamEstoque(origem).some(([id]) => !unidades.has(id))) return null;
  const reaponte = reapontarComponentesKit(origem, (id) => unidades.get(id) ?? id);
  if (reaponte.colisoes.some((colisao) => colisao.quantidadeSomada === null)) return null;

  const componentes = componentesQueLimitamEstoque(reaponte.componentesKit);
  const saldos = componentes.map(([id]) => [id, saldoDe(id)] as const);
  if (saldos.some(([, saldo]) => saldo === null)) return null;
  const proprio = componentes.length === 0 ? saldoDe(produtoId) : 0;
  if (proprio === null) return null;

  return quantidadeParaEnvioCore(
    {
      ...composicao,
      componentesKit: reaponte.componentesKit,
      ownDisponivel: proprio,
      disponivelByProdutoId: Object.fromEntries(saldos),
    },
    {
      incluirEstoqueProprioDoKit: false,
      pularKitVirtual: false,
      estoqueMax: Number.POSITIVE_INFINITY,
    },
  );
}
