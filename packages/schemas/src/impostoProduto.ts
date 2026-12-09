import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import { idFromRefOrNull, outerRefSchema, toOuterRef, type OuterRef } from './shared/outerRef';
import { indEscalaField, nveField, taxConfigFields } from './imposto/tribute';
import type { CollectionMetadata } from './types';

const PERM_IMPOSTO_PRODUTO_READ = 1n << 75n;
const PERM_IMPOSTO_PRODUTO_WRITE = 1n << 76n;
const PERM_IMPOSTO_PRODUTO_DELETE = 1n << 77n;

/**
 * ImpostoProduto — subcoleção `produtos/{produtoId}/imposto/{operacaoId}`.
 * Per-produto Imposto override, looked up by the orchestrator's
 * `resolveItemImposto` cascade when a pedido item lacks pre-stamped `imposto`.
 * Doc id is the operação id (Flutter `copyWithParent(docIdString: operacaoId)`),
 * so re-saving an operação's imposto is idempotent.
 *
 * Wire shape mirrors the Flutter `Imposto` generated JSON
 * (`packages/produtos/lib/src/models.g.dart:_$ImpostoToJson`):
 *   - `impostoOpercaoOuterRef` — the scope pointer, Flutter's **typo** key
 *     preserved verbatim for legacy parity: `null` = default fallback (any
 *     operação), else `documents/operacao/<id>` ({@link refDaOperacaoDoImposto}).
 *   - the **Dados Gerais** (`origem`, `cfop`, `cfopInterestadual`, `NCM`,
 *     `NVE`, `CEST`, `indEscala`, `CNPJFab`, `cBenef`, `extipi`, `unidade`,
 *     `compoeValorTotalDaNFe`) are typed but lenient — length/format rules
 *     (NCM = 8, CEST = 7) live in `produtoPageIssues` so a slightly-off legacy
 *     doc still READS; the form enforces them on write. ⚠️ Two of them are NOT
 *     scalars on the wire: `NVE` is a `List<String>?` and `indEscala` a `bool?`
 *     (`models.dart:2880`, `:2891`), shared with the sibling tax collections
 *     through `nveField()` / `indEscalaField()` — #466.
 *   - `cfop` is **lowercase** on this collection. Unlike `ImpostoCategoria` and
 *     `RegraImposto`, `_$ImpostoToJson` never writes an uppercase `CFOP`, so
 *     there is deliberately no read fallback for one here.
 *   - `timestamp` is a ms-epoch int (`dateTimeToJson`).
 *   - the ODM meta keys (`docId`, `createTime`, `updateTime`, `readTime`) are
 *     never persisted: `documentIdToJson` / `dateTimeToJsonNull` both return
 *     `null` unconditionally and `writeNotNull` skips nulls, so they can never
 *     appear on a legacy doc and need no modelling.
 *
 * The deep tribute configs (`configuracaoICMS`, `configuracaoIPI`,
 * `configuracaoPIS`, `configuracaoCOFINS`, `configuracaoPISST`,
 * `configuracaoISSQN`, `retencao`, `configuracaoIBSCBS`) are **typed**
 * (`taxConfigFields`, shared with the tribute engine via `@delfrance/schemas`)
 * rather than pass-through — there is no circular dep (schemas is a leaf, the
 * NF-e package depends on it). `configuracaoIBSCBS` (RTC) restricts the key set
 * while leaving code formats and numeric ranges to the emission boundary, so a
 * half-typed draft never drops this tier from the resolver cascade.
 */
export const impostoProdutoSchema = z.object({
  id: z.string().nullable().default(null),
  impostoOpercaoOuterRef: outerRefSchema.nullable().default(null),
  origem: z.string().nullable().default(null),
  cfop: z.string().nullable().default(null),
  cfopInterestadual: z.string().nullable().default(null),
  NCM: z.string().nullable().default(null),
  NVE: nveField(),
  CEST: z.string().nullable().default(null),
  indEscala: indEscalaField(),
  CNPJFab: z.string().nullable().default(null),
  cBenef: z.string().nullable().default(null),
  extipi: z.string().nullable().default(null),
  unidade: z.string().nullable().default(null),
  compoeValorTotalDaNFe: z.boolean().nullable().default(null),
  ...taxConfigFields,
  timestamp: millisSinceEpoch().nullable().default(null),
});

export type ImpostoProduto = z.infer<typeof impostoProdutoSchema>;

/**
 * The stored operação scope ref of an imposto doc, `documents/operacao/<id>` —
 * what every writer of `impostoOpercaoOuterRef` and
 * `impostoCategoriaOperacaoOuterRef` stamps. Inverse of
 * {@link operacaoIdFromImpostoRef}. Throws on an empty id.
 */
export function refDaOperacaoDoImposto(operacaoId: string): OuterRef {
  return toOuterRef(`operacao/${operacaoId}`);
}

/** Operação id from a `documents/operacao/<id>` (or bare `operacao/<id>`) scope ref. */
export function operacaoIdFromImpostoRef(ref: string | null | undefined): string | null {
  return idFromRefOrNull(ref);
}

export const impostoProdutoMeta: CollectionMetadata = {
  collectionPath: 'produtos/{produtoId}/imposto',
  permissions: {
    read: PERM_IMPOSTO_PRODUTO_READ,
    write: PERM_IMPOSTO_PRODUTO_WRITE,
    delete: PERM_IMPOSTO_PRODUTO_DELETE,
  },
};

export const impostoProduto = {
  schema: impostoProdutoSchema,
  meta: impostoProdutoMeta,
};
