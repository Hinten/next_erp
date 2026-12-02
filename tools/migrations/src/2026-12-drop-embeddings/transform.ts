import { FieldValue } from 'firebase-admin/firestore';
import { MigrationArgError } from '../runner';

/** The Admin SDK's vector class, which is what a stored Flutter `VectorField` decodes into. */
type VectorValue = ReturnType<typeof FieldValue.vector>;

/**
 * `firebase-admin/firestore` (v14) does not export `VectorValue`, so its
 * identity comes from an instance. `FieldValue.vector` and the SDK's decoder
 * build the same class, which makes `instanceof` exact. No I/O happens here:
 * building an empty vector is a plain constructor call.
 */
const VECTOR_VALUE = FieldValue.vector([]).constructor as abstract new (
  ...args: never[]
) => VectorValue;

/**
 * Pure decisions for the embedding-vector sweep (#1559). No Firestore I/O here.
 * `migrate.ts` does the walk and the writes, and the runbook is
 * `tools/migrations/drop-embeddings.README.md`.
 *
 * ## Why this exists
 *
 * PR #1558 dropped `produto.nome_embedding`, `cliente.nome_embedding` and
 * `cliente.telefone_embedding` from the schemas. Nothing in this repo wrote or
 * read them. The legacy Flutter app wrote them as Firestore `VectorField`s
 * (`text-multilingual-embedding-002`, ~768 floats each), and every imported
 * document still carries them. Enterprise bills DATA SCANNED, and `TableView`'s
 * classic-query listing reads whole documents, so on `/produtos` these vectors
 * were the largest part of every page read. Dropping the declaration stopped
 * new writes. This sweep removes what is already stored.
 */

/**
 * Every collection the sweep walks, in the order a default run walks them.
 * Both are ROOT collections (variation children live in `produtos` itself),
 * each with its declared `__name__ ASC` key index (`key-walks.json`).
 */
export const COLECOES = ['produtos', 'clientes'] as const;

export type ColecaoComEmbeddings = (typeof COLECOES)[number];

/**
 * The keys to remove, PER COLLECTION. This is exactly what #1558 dropped, and
 * no more.
 *
 * ⚠️ Not "all three keys on both collections". Every produto write fires
 * `onProdutoChanged`, and `PRODUTO_HISTORY_IGNORE_FIELDS`
 * (`apps/functions/src/produtos/onProdutoChanged.ts`) keeps `nome_embedding`
 * so that THIS sweep writes no history row per produto. It does not list
 * `telefone_embedding`. A stray one on a produto would be a field no schema
 * ever declared there, and removing it with the functions live would record a
 * history row. So it stays, and `transform.test.ts` pins that.
 *
 * `clientes` has no trigger at all, so both of its keys are free to remove.
 */
export const CAMPOS_POR_COLECAO = {
  produtos: ['nome_embedding'],
  clientes: ['nome_embedding', 'telefone_embedding'],
} as const satisfies Record<ColecaoComEmbeddings, readonly string[]>;

function ehColecao(nome: string): nome is ColecaoComEmbeddings {
  return (COLECOES as readonly string[]).includes(nome);
}

/**
 * Turn `--target a,b` into the collections to walk. No flag means all of them.
 * Duplicates collapse, and the result is always in {@link COLECOES} order, so
 * two spellings of the same selection walk the same way. An unknown name is a
 * {@link MigrationArgError}: a typo must not quietly sweep nothing.
 */
export function resolverColecoes(alvos: readonly string[]): ColecaoComEmbeddings[] {
  if (alvos.length === 0) return [...COLECOES];
  for (const alvo of alvos) {
    if (!ehColecao(alvo)) {
      throw new MigrationArgError(
        `Unknown --target "${alvo}". drop-embeddings knows: ${COLECOES.join(', ')}.`,
      );
    }
  }
  return COLECOES.filter((c) => alvos.includes(c));
}

/**
 * Which of `campos` this document carries: the keys to delete, in `campos`
 * order. An empty result means the document is left alone.
 *
 * "Carries" means the KEY EXISTS at the top level, whatever its value. A
 * stored `null` counts: earlier writes from this app stored `null` there, and
 * the point is that the key is gone. What does NOT count, because none of it
 * is a key #1558 dropped: an absent key, a nested `x.nome_embedding`, and any
 * look-alike name (`nomeEmbedding`, `nome_embedding_v2`, `embedding`).
 *
 * Idempotent by construction: the write deletes exactly the keys this returns,
 * so a second pass over the same document returns `[]`.
 */
export function planejarRemocao(
  data: Readonly<Record<string, unknown>>,
  campos: readonly string[],
): string[] {
  return campos.filter((campo) => Object.hasOwn(data, campo));
}

/** A JSON-safe stand-in for a removed value, written as `from` in the `out/` log. */
export type ValorDescrito =
  | null
  | { readonly tipo: 'vetor'; readonly dimensoes: number }
  | { readonly tipo: 'array'; readonly tamanho: number }
  | { readonly tipo: string };

/**
 * Describe a value for the log WITHOUT copying it. A 768-float vector per row
 * would make the JSONL hundreds of times larger than the facts it records, and
 * nothing would ever read those floats back. Rollback does not need them either
 * (see the runbook).
 *
 *  - `null` stays `null`;
 *  - a Firestore vector (`VectorValue`, which is what the Admin SDK decodes a
 *    Flutter `VectorField` into) gives its dimension count;
 *  - a plain array gives its length;
 *  - anything else gives only its `typeof`.
 */
export function descreverValor(valor: unknown): ValorDescrito {
  if (valor === null) return null;
  if (valor instanceof VECTOR_VALUE) return { tipo: 'vetor', dimensoes: valor.toArray().length };
  if (Array.isArray(valor)) return { tipo: 'array', tamanho: valor.length };
  return { tipo: typeof valor };
}

/** What became of one document's delete. Every value reaches the `out/` log. */
export const WRITE_VERDICT = {
  /** The delete landed (or, in a dry-run, would land). Logged as a `change`. */
  landed: 'landed',
  /**
   * The document no longer exists (gRPC NOT_FOUND): something deleted it after
   * the walk read it. There is nothing left to clean, so it is logged as a
   * `skip` and the pass goes on.
   */
  deleted: 'deleted',
} as const satisfies Record<string, string>;

export type WriteVerdict = (typeof WRITE_VERDICT)[keyof typeof WRITE_VERDICT];
