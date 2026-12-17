import { z } from 'zod';
import {
  normalizeDocumento,
  validateCNPJ,
  validateCPF,
  validateCpfCnpj,
} from '@delfrance/core/documents';
import { isValidTelefone } from '@delfrance/core/phone';
import { millisSinceEpoch } from './shared/datetime';
import type { CollectionMetadata } from './types';

// Permission bits live in @delfrance/auth. Duplicating the literal values
// here would create a circular dep; instead we encode the bit positions and
// let consumers compose with PERM at use sites if they want symbolic names.
const PERM_CLIENTE_READ = 1n << 0n;
const PERM_CLIENTE_WRITE = 1n << 1n;
const PERM_CLIENTE_DELETE = 1n << 2n;

/**
 * Tipo de cliente — wire format mirrors the Flutter `tipoCliente` enum
 * (string codes '0'/'1'/'2'). Preserving the wire format is required for
 * parity with the migrated corpus.
 */
export const TIPO_CLIENTE_LABELS = {
  '0': 'Pessoa Física',
  '1': 'Pessoa Jurídica',
  '2': 'Estrangeiro',
} as const;

export const tipoClienteSchema = z.enum(['0', '1', '2']).meta({ labels: TIPO_CLIENTE_LABELS });
export type TipoCliente = z.infer<typeof tipoClienteSchema>;

/**
 * Named members of {@link tipoClienteSchema} — a readable name for each wire
 * code, taken from what {@link TIPO_CLIENTE_LABELS} calls it. (That map is keyed
 * by the code, so its keys are the values here, not the names.)
 *
 * The cross-field document rule below turns on these codes — `'0'` requires a
 * CPF, `'1'` a CNPJ — so reading them wrong is a validation bug, not a cosmetic
 * one.
 *
 * Enforced by the `delfrance/prefer-schema-enum` lint rule, which fires for any
 * Zod enum that has a companion constant like this one.
 */
export const TIPO_CLIENTE = {
  pessoaFisica: '0',
  pessoaJuridica: '1',
  estrangeiro: '2',
} as const satisfies Record<string, TipoCliente>;

/**
 * The kind a cliente IS for an NF-e destinatário: the stored `tipo` when the
 * cadastro has one, otherwise the kind its `cpf_cnpj` reads as — 11 characters
 * is a CPF (pessoa física), 14 a CNPJ (pessoa jurídica) — otherwise `null`.
 *
 * Legacy parity: Flutter's `Cliente.ehPF` / `ehPJ`
 * (`.old/packages/clientes/lib/src/models.dart:169-171`) fell back to the
 * document's length, so legacy authorized notes to migrated clientes that have
 * a CPF and no `tipo`, and this app refused every one of them with
 * `cliente.tipo='null'` (return DEV-000026, 2026-12-17). Read-only: nothing
 * writes the deduced kind back to the cadastro.
 *
 * ⚠️ An explicit `tipo` always wins, even over a document of the other length
 * (`refineClienteTipoDocumento` refuses that pair on save). Legacy read ANY
 * length above 11 as PJ; only 14 is a CNPJ length, so 12 or 13 stay `null`.
 * The length picks the kind and nothing else — a caller that emits the
 * document still validates its check digit.
 *
 * One reader for the generator's `dest` (`packages/integrations/nfe`) and the
 * web's rejection guidance, which must classify the destinatário the same way.
 */
export function tipoClienteEfetivo(cliente: {
  readonly tipo?: TipoCliente | null;
  readonly cpf_cnpj?: string | null;
}): TipoCliente | null {
  if (cliente.tipo != null) return cliente.tipo;
  const documento = normalizeDocumento(cliente.cpf_cnpj ?? '');
  if (documento.length === 11) return TIPO_CLIENTE.pessoaFisica;
  if (documento.length === 14) return TIPO_CLIENTE.pessoaJuridica;
  return null;
}

/**
 * The two sentinels `ie` carries instead of a real inscrição estadual —
 * uppercase and UNACCENTED, the canonical spelling every writer must store.
 *
 * `ie` is free text (see the field below), so the vocabulary has to live
 * somewhere both ends can see it: the NF-e generator reads it to derive
 * `dest.indIEDest` (`packages/integrations/nfe/src/generator/parties.ts`) and
 * the Mercado Livre order import writes it
 * (`apps/mercado-livre/lib/marketplace/pedidos/orderCliente.ts`). Leaving it an
 * implicit contract between those two files is exactly how they drifted apart:
 * the port carried the legacy writer and never carried the legacy reader.
 *
 * These literals are the spellings the legacy NF-e reader compared against
 * after its own normalization (`.old/packages/pedido_nfe/lib/src/
 * pedido_nfe_base.dart:675-678`). That reader is NOT why they are pinned any
 * more — it never sees a doc this app writes (root `CLAUDE.md` rule 8) — but it
 * is why the migrated corpus arrives spelled this way, unnormalised variants
 * included, so this stays the canonical form our own readers normalize toward
 * (see {@link normalizarIe} below). Both fit `ie`'s `max(16)` —
 * `NAO CONTRIBUINTE` is exactly 16 characters.
 *
 * A sentinel is a CLAIM, and worth making explicitly: `isento` in particular
 * drives `indIEDest='2'`, which SEFAZ only accepts in the narrow circumstances
 * NT 2025.001 rule E16a-30 left open. A blank `ie` is not a synonym for either
 * sentinel — it means nobody has classified the cliente yet.
 */
export const IE_SENTINELA = {
  isento: 'ISENTO',
  naoContribuinte: 'NAO CONTRIBUINTE',
} as const satisfies Record<string, string>;

/**
 * Canonical form of an `ie` value for comparison against {@link IE_SENTINELA}:
 * strip diacritics (NFD decomposition, same as the NF-e package's
 * `removerAcentos` — inlined because `schemas` cannot depend on
 * `integrations/nfe`), uppercase, trim, collapse internal whitespace runs.
 * Blank input collapses to `null`, the schema's own "unset" shape.
 *
 * Readers MUST normalize before classifying rather than assume the stored value
 * is canonical: the existing base holds years of hand-typed values
 * (`Não contribuinte`, `NÃO CONTRIBUINTE`, stray whitespace) and the cadastro
 * screen still accepts free text. Writers use it to decide, then store the
 * {@link IE_SENTINELA} literal itself.
 *
 * Not for real inscrições estaduais — those are stored verbatim and the NF-e
 * generator strips them to digits at emission (the XSD's `[0-9]{2,14}`).
 */
export function normalizarIe(ie: string | null | undefined): string | null {
  if (ie == null) return null;
  const normalized = ie
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
  return normalized === '' ? null : normalized;
}

/**
 * Cross-field rule: the document must match the tipo. A Pessoa Física (tipo
 * '0') requires a CPF; a Pessoa Jurídica (tipo '1') requires a CNPJ. The
 * field-level refine already guarantees `cpf_cnpj` is a valid CPF *or* CNPJ —
 * this ties it to the selected tipo (without it, a PF could save a CNPJ).
 * Estrangeiro (tipo '2') is NOT constrained here — its foreign id lives in
 * `idEstrangeiro` and the quick-create modal already nulls `cpf_cnpj` for it.
 * Shared by the full cliente form and the quick-create modal.
 */
export function refineClienteTipoDocumento(
  data: { tipo?: string | null; cpf_cnpj?: string | null },
  ctx: z.RefinementCtx,
): void {
  const doc = data.cpf_cnpj;
  if (!doc) return;
  if (data.tipo === '0' && !validateCPF(doc)) {
    ctx.addIssue({
      code: 'custom',
      path: ['cpf_cnpj'],
      message: 'Pessoa Física exige um CPF válido (11 dígitos).',
    });
  } else if (data.tipo === '1' && !validateCNPJ(doc)) {
    ctx.addIssue({
      code: 'custom',
      path: ['cpf_cnpj'],
      message: 'Pessoa Jurídica exige um CNPJ válido (14 caracteres).',
    });
  }
}

/**
 * Cliente schema. Fields mirror `packages/clientes/lib/src/models.dart`
 * shape so the Flutter app and this app share the same Firestore documents.
 *
 * `.describe()` strings are the source of truth for UI labels — consumed
 * by `extractFieldsFromSchema()` in `@delfrance/ui`. Plain strings become
 * the label; JSON objects encode richer hints (kind overrides, reference
 * collection ids, etc.).
 *
 * The `nome_embedding` / `telefone_embedding` vectors were DROPPED — nothing
 * produced or read them. Migrated documents keep the stored keys until the
 * sweep removes them, and this schema strips them on read.
 */
export const clienteSchema = z.object({
  tipo: tipoClienteSchema.nullable().default(null).describe('Tipo'),
  nome: z.string().max(255).nullable().default(null).describe('Nome'),
  // Derived alongside the source fields by each writer. They are optional for
  // the initial import and hidden from the cadastro form and table.
  nomeBusca: z.string().nullable().optional(),
  nomeBuscaFragmentos: z.array(z.string()).nullable().optional(),
  telefoneBuscaTermos: z.array(z.string()).max(104).nullable().optional(),
  // Letters allowed: the alphanumeric CNPJ (IN RFB 2.229/2024) has 12
  // alphanumeric positions + 2 numeric check digits. CPF stays numeric.
  cpf_cnpj: z
    .string()
    .max(18)
    .regex(/^[0-9A-Z]*$/, 'apenas números e letras maiúsculas')
    .refine((v) => v === '' || validateCpfCnpj(v), 'CPF/CNPJ inválido')
    .nullable()
    .default(null)
    .describe('CPF / CNPJ'),
  idEstrangeiro: z.string().max(20).nullable().default(null).describe('ID estrangeiro'),
  // Free text, and deliberately so — besides a real inscrição estadual it
  // carries the two sentinels in IE_SENTINELA above, which drive the NF-e
  // `dest.indIEDest`. Anything reading this field must go through
  // `normalizarIe` first; anything writing a sentinel must store the
  // IE_SENTINELA literal.
  ie: z.string().max(16).nullable().default(null).describe('Inscrição estadual'),
  imun: z
    .string()
    .max(15)
    .regex(/^\d*$/, 'apenas números')
    .nullable()
    .default(null)
    .describe('Inscrição municipal'),
  isUF: z
    .string()
    .min(8)
    .max(9)
    .regex(/^\d+$/, 'apenas números')
    .nullable()
    .default(null)
    .describe('IS UF'),
  email: z.string().max(255).email().nullable().default(null).describe('E-mail'),
  // Standardized wire format: digits-only E.164 without '+' (WhatsApp
  // wa_id compatible — see @delfrance/core/phone). Lenient bounds so
  // foreign phones (tipo Estrangeiro) and legacy Flutter-written raw
  // 10/11-digit BR numbers both stay valid; forms normalize on write.
  telefone: z
    .string()
    .max(16)
    .regex(/^\d*$/, 'apenas números')
    .refine((v) => v === '' || isValidTelefone(v), 'telefone inválido (10 a 15 dígitos, com DDD)')
    .nullable()
    .default(null)
    .describe('Telefone'),
  /** Editable contact history. These numbers are inactive and never routing aliases. */
  telefonesAdicionais: z
    .array(z.string().regex(/^[1-9]\d{9,14}$/, 'telefone inválido (10 a 15 dígitos)'))
    .default([])
    .describe('Telefones adicionais (histórico)'),
  /** Monotonic: a deliberately empty phone must not be filled by an old import. */
  telefoneGerenciado: z.boolean().default(false),
  observacoesInternas: z
    .string()
    .max(255)
    .nullable()
    .default(null)
    .describe('Observações internas'),
  // Milliseconds since epoch (the numeric-epoch standard). The builder reads
  // tolerantly, so legacy ISO-string docs still render until the backfill.
  timestamp: millisSinceEpoch().nullable().default(null),
  // System field — creation stays in `timestamp`; this is stamped by
  // `saveRecord` on every write so the TableView update-monitor sees edits.
  // Labelled so it renders as "Última modificação" in the list (the builder
  // already carries the datetime/ms hint that formats the epoch as a date).
  // ⚠️ `.default(null)`, never a bare `.optional()`: this is the list's sort key,
  // and a classic `orderBy` EXCLUDES documents missing the ordered field. Zod
  // drops an `.optional()` key the writer omits, so the row would vanish from
  // the list with no error — the #861/#1213 produtos outage exactly.
  // Pinned by `defaultQuery.sortKeyPresence.test.ts`.
  ultimaModificacao: millisSinceEpoch('Última modificação').nullable().default(null),
  // userCliente outer reference: stored as a Firestore document path string
  // (`users/<uid>`) on writes from this app. Phase 1 keeps it pass-through.
  userCliente: z.string().nullable().default(null),
  /*
   * Mercado Livre buyer id — the contact key for people who reach us through ML
   * before they are customers.
   *
   * A pre-sale ML question carries NO cpf_cnpj, telefone or email, so the four
   * legs of `findOrCreateCliente`'s cascade all skip and it falls through to a
   * blind create: one junk cliente per question notification, whose rows then
   * poison the telefone/email legs for real order imports. This field is the
   * fifth leg that makes an ML buyer resolvable from their very first question.
   *
   * A STRING holding a decimal id, not a number: ML's own user docs warn that
   * new ids exceed Int32 and are now Int64, and a string sidesteps the JS
   * 53-bit precision question permanently.
   *
   * System-managed, so no `.describe()` — same reason as `userCliente` above:
   * the generated form is built from described fields, and this is not one an
   * operator types.
   */
  idMercadoLivre: z.string().max(32).nullable().default(null),
});

export type Cliente = z.infer<typeof clienteSchema>;

/**
 * Form-validation variant of {@link clienteSchema} adding the tipo ↔ document
 * cross-field rule. Kept SEPARATE because Zod 4's `.pick()` throws at runtime
 * on a schema carrying refinements ("`.pick()` cannot be used on object
 * schemas containing refinements"). The registry / rules-gen use the plain
 * `clienteSchema`, the quick-create modal `.pick()`s it, and only the cliente
 * FORM (ObjectView) validates with this refined variant.
 */
export const clienteFormSchema = clienteSchema.superRefine(refineClienteTipoDocumento);

export const clienteMeta: CollectionMetadata = {
  collectionPath: 'clientes',
  permissions: {
    read: PERM_CLIENTE_READ,
    write: PERM_CLIENTE_WRITE,
    delete: PERM_CLIENTE_DELETE,
  },
  // ⚠️ DECLARED BUT DELIBERATELY NOT ENFORCED — no `onClienteDeleted` cascade
  // trigger, same call as `pedidoMeta` (owner, 2026-08). An endereço is NOT a
  // disposable child row: a pedido keeps `enderecoFiscalOuterRef` and the
  // address is read LIVE by ref, never snapshotted — by the NF-e orchestrator
  // (`apps/nfe/lib/nfe/orchestrator/bundle.ts`, which throws
  // `enderecoFiscalOuterRef missing` without it) and by the pedido printer
  // (`apps/web/lib/pedido-print/assemble.ts`). Cascading here would break NF-e
  // emission and reprinting for every historical pedido of that customer, so
  // enderecos are orphaned on purpose.
  cascade: [{ path: 'clientes/{clienteId}/enderecos', onDelete: 'cascade' }],
  // Surface the most-recently-modified clients first. The matching
  // `clientes → ultimaModificacao DESCENDING` index already exists in
  // firestore.indexes.json (it also serves the TableView update-monitor).
  defaultQuery: {
    orderBy: [{ field: 'ultimaModificacao', direction: 'desc' }],
    limit: 50,
    // `ultimaModificacao` is here because it is the sort key (#381) — a list
    // ordered by a hidden column shows no sort arrow and no reason for its order.
    // `cpf_cnpj` and `telefone` render masked/formatted (LGPD) at the page.
    columns: ['nome', 'tipo', 'cpf_cnpj', 'email', 'telefone', 'ultimaModificacao'],
  },
  // ClientePicker (new pedido, Frete tab, WhatsApp links) and the /pedidos
  // Cliente column filter open a CollectionSelect ordered by RECENCY_SORT
  // (`ultimaModificacao desc, timestamp desc`). Both pickers used to re-declare
  // that sort locally with this flag unset, so the meta-test never asked for
  // the composite and none was declared: on Enterprise every picker opening
  // was a full `clientes` scan (2026-12 read-cost audit).
  pickerRecencySort: true,
};

export const cliente = { schema: clienteSchema, meta: clienteMeta };
