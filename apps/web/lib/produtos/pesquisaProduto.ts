import { getDocs, type Firestore } from 'firebase/firestore';
import { execute } from 'firebase/firestore/pipelines';
import {
  buildPipeline,
  buildQuery,
  isPipelineSupported,
  limit,
  orderByField,
  parseSoftRead,
  sanitizeSearchDsl,
  whereEqual,
  whereOp,
  type PipelineFieldFilter,
} from '@delfrance/data';
import { produtoSchema } from '@delfrance/schemas';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import {
  consultarProduto,
  consultarVinculos,
  etapasBuscaProduto,
  limparTermoBusca,
  resolverEtapaProduto,
  type EtapaProduto,
  type ProdutoEncontrado,
} from './buscaProduto';

const porNome = { field: 'nome', direction: 'asc' as const };

export function prefixoNome(input: string): PipelineFieldFilter[] {
  const value = limparTermoBusca(input);
  return value
    ? [
        { field: 'nome', op: 'gte', value },
        { field: 'nome', op: 'lte', value: value + '\uf8ff' },
      ]
    : [];
}

function etapas(term: string, destino: 'catalogo' | 'seletor') {
  // The Enterprise emulator supports regexContains but not the search stage.
  return etapasBuscaProduto(term, destino).filter(
    (step) =>
      step !== 'texto' ||
      (process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR !== 'true' && !!sanitizeSearchDsl(term)),
  );
}

function buscaTexto(term: string, step: 'texto' | 'trecho') {
  return step === 'texto'
    ? { textSearch: { query: sanitizeSearchDsl(term)! } }
    : { search: { fields: ['nome', 'sku'], term } };
}

// Every stage reads the term the parser read: an invisible character left in
// would send the nome range, the text search and the regex a different string
// from the one `etapasBuscaProduto` chose the stages for.
export function etapasCatalogo(db: Firestore, input: string) {
  const term = limparTermoBusca(input);
  return etapas(term, 'catalogo').map((step) => {
    if (step === 'prefixo') return { filters: prefixoNome(term), orderBy: porNome };
    if (step === 'texto' || step === 'trecho')
      return {
        ...buscaTexto(term, step),
        orderBy: porNome,
        notice:
          step === 'texto'
            ? 'Exibindo nomes que contêm as palavras pesquisadas.'
            : 'Exibindo correspondências parciais de nome ou SKU.',
      };
    return { resolveIds: () => resolverEtapaProduto(db, term, step) };
  });
}

interface OpcoesPesquisa {
  limit: number;
  excludeIds?: readonly string[];
  filters?: PipelineFieldFilter[];
  /** Price edits apply to parents. The prints report only restricts name matches. */
  parents?: boolean;
  parentNames?: boolean;
  signal?: AbortSignal;
  /** Reuse the chosen stage for a larger page or bulk inclusion. */
  stage?: EtapaProduto;
}

export async function pesquisarProdutos(db: Firestore, input: string, options: OpcoesPesquisa) {
  const term = limparTermoBusca(input);
  const excluded = new Set(options.excludeIds);
  const count = options.limit + excluded.size;
  const filters = options.filters ?? [];
  // All picker constraints also apply to point reads and marketplace results.
  if (filters.some((f) => f.op !== 'eq')) throw new Error('Filtro de produto não suportado.');
  const byName: PipelineFieldFilter[] =
    options.parents || options.parentNames
      ? [...filters, { field: 'paiId', op: 'eq', value: null }]
      : filters;
  const path = produtoCollection.resolvePath({});
  const signal = options.signal;

  async function load(step: EtapaProduto): Promise<ProdutoEncontrado[]> {
    if (step === 'codigo' || step === 'documento') {
      const rows = await consultarProduto(db, term, step, count);
      if (!options.parents) return rows;
      const missing = rows.flatMap((r) => (r.data.paiId ? [r.data.paiId] : []));
      if (!missing.length) return rows;
      signal?.throwIfAborted();
      const parents = await getDocsByIds(db, produtoCollection, missing);
      return [
        ...rows.filter((r) => !r.data.paiId),
        ...Array.from(parents, ([id, data]) => ({ id, data })),
      ];
    }
    if (step === 'links' || step === 'anuncio') {
      const ids = await consultarVinculos(db, term, step, count, !!options.parents);
      signal?.throwIfAborted();
      if (!ids.length) return [];
      const docs = await getDocsByIds(db, produtoCollection, ids);
      return Array.from(docs, ([id, data]) => ({ id, data }));
    }
    if (step === 'prefixo') {
      const snap = await getDocs(
        buildQuery(produtoCollection.ref(db, {}), [
          ...byName.map((f) => whereEqual(f.field, f.value)),
          orderByField('nome'),
          ...(term ? [whereOp('nome', '>=', term), whereOp('nome', '<=', term + '\uf8ff')] : []),
          limit(count),
        ]),
      );
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    }
    if (!isPipelineSupported(db)) return [];
    const snap = await execute(
      buildPipeline(db, {
        collection: path,
        filters: byName,
        orderBy: [porNome],
        limit: count,
        ...buscaTexto(term, step),
      }),
    );
    return snap.results.map((r) => {
      const id = r.ref?.id ?? r.id;
      if (!id) throw new Error('Resultado de produto sem identificação.');
      return { id, data: parseSoftRead(produtoSchema, r.data(), path + '/' + id) };
    });
  }

  const plan: EtapaProduto[] = options.stage
    ? [options.stage]
    : term
      ? etapas(term, 'seletor')
      : ['prefixo'];
  for (const step of plan) {
    signal?.throwIfAborted();
    const rows = await load(step);
    signal?.throwIfAborted();
    const unique = new Map<string, ProdutoEncontrado>();
    for (const row of rows) {
      if (excluded.has(row.id) || (options.parents && row.data.paiId != null)) continue;
      if (filters.some((f) => row.data[f.field as keyof typeof row.data] !== f.value)) continue;
      unique.set(row.id, row);
    }
    if (unique.size) return { stage: step, rows: [...unique.values()].slice(0, options.limit) };
  }
  return { stage: undefined, rows: [] };
}
