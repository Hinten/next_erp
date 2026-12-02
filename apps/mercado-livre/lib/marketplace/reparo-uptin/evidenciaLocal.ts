/**
 * The local half of a unit's evidence (#2094), assembled by ONE function over a
 * reader that is either the database (census, dry-run) or the transaction
 * (apply). The apply phase re-plans from exactly what its transaction read, so
 * the census and the write cannot judge different shapes of the same data.
 *
 * Every query rides a declared index (see `README.md`): the `produtoMercadoLivre`
 * group on `id`, the `variacaoMercadoLivre` group on `produtoMercadoLivreOuterRef`
 * and on `itemId`, and unfiltered reads of single produtos' link subcollections
 * — a handful of documents each, no index needed.
 */
import type {
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Query,
  QuerySnapshot,
  Transaction,
} from 'firebase-admin/firestore';
import { refMatchesIntegracao, toOuterRef } from '@delfrance/schemas';
import {
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';

import { familiaDoMembro, parseUptinReplacements, variationId } from '../importacao/uptinVinculos';
import { refDoCaminho } from './caminhos';
import { caminhoDoRecibo, produtoDoPath } from './planejar';
import type {
  DocLido,
  EvidenciaLocal,
  EvidenciaProvedor,
  ProdutoLido,
  Raw,
  ReciboLido,
  UnidadeUptin,
} from './tipos';

/** Firestore's cap on the values of one `in` filter. */
const MAX_IN = 30;

/** Reads, in the database or inside a transaction — the planner cannot tell which. */
export interface LeitorDeEvidencia {
  documento(ref: DocumentReference): Promise<DocumentSnapshot>;
  documentos(refs: DocumentReference[]): Promise<DocumentSnapshot[]>;
  consulta(query: Query): Promise<QuerySnapshot>;
}

export function leitorDoBanco(db: Firestore): LeitorDeEvidencia {
  return {
    documento: (ref) => ref.get(),
    documentos: (refs) => (refs.length === 0 ? Promise.resolve([]) : db.getAll(...refs)),
    consulta: (query) => query.get(),
  };
}

export function leitorDaTransacao(tx: Transaction): LeitorDeEvidencia {
  return {
    documento: (ref) => tx.get(ref),
    documentos: (refs) => (refs.length === 0 ? Promise.resolve([]) : tx.getAll(...refs)),
    consulta: (query) => tx.get(query),
  };
}

function lido(snap: DocumentSnapshot): DocLido {
  return { path: snap.ref.path, data: (snap.data() ?? {}) as Raw };
}

function lotes<T>(items: readonly T[], tamanho: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += tamanho) out.push(items.slice(i, i + tamanho));
  return out;
}

/**
 * How many entries of the legacy Flutter fields name one of `ids` — reported
 * only (decision 3 of #2094: nothing reads them, nothing writes them).
 */
export function contarIdsLegados(data: Raw, ids: ReadonlySet<string>): number {
  let n = 0;
  const marketplaceIds = data.marketplaceIds;
  if (Array.isArray(marketplaceIds)) {
    for (const id of marketplaceIds) if (ids.has(String(id))) n += 1;
  }
  const marketplace = data.marketplace;
  if (Array.isArray(marketplace)) {
    for (const entry of marketplace) {
      const externalId = (entry as Raw | null)?.externalId;
      if (externalId != null && ids.has(String(externalId))) n += 1;
    }
  }
  const status = data.statusProdutosMarketplace;
  if (status != null && typeof status === 'object' && !Array.isArray(status)) {
    for (const key of Object.keys(status)) {
      const externalId = key.slice(key.indexOf('_') + 1);
      if (ids.has(externalId)) n += 1;
    }
  }
  return n;
}

function lerRecibo(snap: DocumentSnapshot): ReciboLido | null {
  if (!snap.exists) return null;
  const data = (snap.data() ?? {}) as Raw;
  return {
    completed: data.completed === true,
    attempt: typeof data.attempt === 'string' ? data.attempt : '',
    claimedAt: typeof data.claimedAt === 'number' ? data.claimedAt : 0,
  };
}

/** The destination item ids and family ids ML reported, or empty when it reported nothing usable. */
function destinosDoProvedor(
  unidade: UnidadeUptin,
  provedor: EvidenciaProvedor,
): { itens: string[]; familias: string[] } {
  if (!provedor.ok || !provedor.relatorio) return { itens: [], familias: [] };
  const parsed = parseUptinReplacements(provedor.relatorio, unidade.itemId);
  if (!parsed.ok) return { itens: [], familias: [] };
  const familias = new Set<string>();
  for (const id of parsed.newIds) {
    const dest = provedor.destinos.get(id);
    if (dest) familias.add(familiaDoMembro(dest));
  }
  return { itens: parsed.newIds, familias: [...familias] };
}

/** Assemble the local evidence of one unit through `leitor`. Reads only. */
export async function lerEvidenciaLocal(
  db: Firestore,
  leitor: LeitorDeEvidencia,
  unidade: UnidadeUptin,
  provedor: EvidenciaProvedor,
): Promise<EvidenciaLocal> {
  const conta = unidade.integracaoId;
  const ancora = produtoDoPath(unidade.fontePath);

  const fonteSnap = await leitor.documento(refDoCaminho(db, unidade.fontePath));
  const fonte = fonteSnap.exists ? lido(fonteSnap) : null;

  const mesmaFonte = await leitor.consulta(
    produtoMercadoLivreLinkCollection.groupQuery(db).where('id', '==', unidade.itemId),
  );
  const outrasFontes = mesmaFonte.docs
    .filter(
      (d) =>
        d.ref.path !== unidade.fontePath &&
        refMatchesIntegracao((d.data() as Raw).contaOuterRef, conta),
    )
    .map((d) => d.ref.path);

  const origem = await leitor.consulta(
    variacaoMercadoLivreLinkCollection
      .groupQuery(db)
      .where('produtoMercadoLivreOuterRef', 'in', [
        unidade.fontePath,
        toOuterRef(unidade.fontePath),
      ]),
  );
  const variacoesDeOrigem = origem.docs.map(lido);

  const { itens, familias } = destinosDoProvedor(unidade, provedor);
  const membrosPorItem = new Map<string, DocLido[]>();
  for (const lote of lotes(itens, MAX_IN)) {
    const snap = await leitor.consulta(
      variacaoMercadoLivreLinkCollection.groupQuery(db).where('itemId', 'in', lote),
    );
    for (const d of snap.docs) {
      const id = (d.data() as Raw).itemId;
      if (typeof id !== 'string') continue;
      const lista = membrosPorItem.get(id) ?? [];
      lista.push(lido(d));
      membrosPorItem.set(id, lista);
    }
  }

  const familiasPorId = new Map<string, DocLido[]>();
  for (const familyId of familias) {
    const snap = await leitor.consulta(
      produtoMercadoLivreLinkCollection.groupQuery(db).where('id', '==', familyId),
    );
    familiasPorId.set(
      familyId,
      snap.docs
        .filter((d) => refMatchesIntegracao((d.data() as Raw).contaOuterRef, conta))
        .map(lido),
    );
  }

  const filhos = new Set<string>();
  for (const l of variacoesDeOrigem) filhos.add(produtoDoPath(l.path));
  for (const lista of membrosPorItem.values()) {
    for (const l of lista) filhos.add(produtoDoPath(l.path));
  }
  filhos.delete(ancora);
  const idsProdutos = [ancora, ...filhos];

  const legados = new Set<string>([unidade.itemId]);
  for (const l of variacoesDeOrigem) {
    const id = variationId(l.data.id);
    if (id) legados.add(id);
  }
  const produtoSnaps = await leitor.documentos(
    idsProdutos.map((id) => produtoCollection.docRef(db, {}, id)),
  );
  const produtos = new Map<string, ProdutoLido>();
  produtoSnaps.forEach((snap, i) => {
    const data = (snap.data() ?? {}) as Raw;
    produtos.set(idsProdutos[i]!, {
      existe: snap.exists,
      paiId: typeof data.paiId === 'string' && data.paiId !== '' ? data.paiId : null,
      idsLegados: snap.exists ? contarIdsLegados(data, legados) : 0,
    });
  });

  const variacoesPorProduto = new Map<string, DocLido[]>();
  for (const produtoId of filhos) {
    const snap = await leitor.consulta(variacaoMercadoLivreLinkCollection.ref(db, { produtoId }));
    variacoesPorProduto.set(produtoId, snap.docs.map(lido));
  }
  const linksDoProdutoFonte = (
    await leitor.consulta(produtoMercadoLivreLinkCollection.ref(db, { produtoId: ancora }))
  ).docs.map(lido);

  const recibo = lerRecibo(
    await leitor.documento(refDoCaminho(db, caminhoDoRecibo(conta, unidade.itemId))),
  );

  return {
    fonte,
    outrasFontes,
    variacoesDeOrigem,
    membrosPorItem,
    familiasPorId,
    variacoesPorProduto,
    linksDoProdutoFonte,
    produtos,
    recibo,
  };
}
