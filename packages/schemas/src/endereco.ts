import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import type { CollectionMetadata } from './types';

const PERM_ENDERECO_READ = 1n << 3n;
const PERM_ENDERECO_WRITE = 1n << 4n;
const PERM_ENDERECO_DELETE = 1n << 5n;

/**
 * UF (Brazilian state code). Includes 'EX' for endereços no exterior.
 */
export const ufSchema = z.enum([
  'AC',
  'AL',
  'AM',
  'AP',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MG',
  'MS',
  'MT',
  'PA',
  'PB',
  'PE',
  'PI',
  'PR',
  'RJ',
  'RN',
  'RS',
  'RO',
  'RR',
  'SC',
  'SE',
  'SP',
  'TO',
  'EX',
]);
export type UF = z.infer<typeof ufSchema>;

/**
 * Named members of {@link ufSchema}. Each name IS its wire value — a UF sigla is
 * already the readable form — so unlike the other companion constants in this
 * package this one buys rename-safety and `Find all references`, not
 * translation. `UF_SIGLA.EX` is the one that reads better than the raw literal:
 * it is not a state, it is the endereço-no-exterior marker.
 *
 * NOT named `UF`: the `delfrance/prefer-schema-enum` suggestion lands its import
 * by looking for a specifier named after the TYPE, so a constant sharing that
 * name would emit `import { UF, UF }`.
 *
 * Enforced by that same rule, which fires for any Zod enum that has a companion
 * constant like this one.
 */
export const UF_SIGLA = {
  AC: 'AC',
  AL: 'AL',
  AM: 'AM',
  AP: 'AP',
  BA: 'BA',
  CE: 'CE',
  DF: 'DF',
  ES: 'ES',
  GO: 'GO',
  MA: 'MA',
  MG: 'MG',
  MS: 'MS',
  MT: 'MT',
  PA: 'PA',
  PB: 'PB',
  PE: 'PE',
  PI: 'PI',
  PR: 'PR',
  RJ: 'RJ',
  RN: 'RN',
  RS: 'RS',
  RO: 'RO',
  RR: 'RR',
  SC: 'SC',
  SE: 'SE',
  SP: 'SP',
  TO: 'TO',
  EX: 'EX',
} as const satisfies Record<string, UF>;

/**
 * Endereço schema. Subcollection of Cliente.
 * Mirrors `packages/clientes/lib/src/models.dart` Endereco fields.
 */
export const enderecoSchema = z.object({
  idExterno: z.string().nullable().default(null).describe('ID Externo'),
  // CEP first: it's the entry point of the form (the "Buscar CEP" lookup
  // autofills logradouro/bairro/cidade/estado), so it leads the visible
  // fields. Field order here drives render order in every address form.
  cep: z
    .string()
    .regex(/^\d{8}$/, 'CEP deve ter 8 dígitos')
    .describe('CEP'),
  logradouro: z.string().min(1).max(150).describe('Logradouro'),
  numero: z.string().min(1).max(10).describe('Número'),
  bairro: z.string().min(1).max(100).default('SEM BAIRRO').describe('Bairro'),
  complemento: z.string().max(50).nullable().default(null).describe('Complemento'),
  /**
   * Código IBGE do município (`cMun` na NF-e).
   *
   * ⚠️ **THIS IS NOT A CACHE. Nothing may write here programmatically.** ⚠️
   *
   * `cMun` is resolved at emission time from the `CMUN` collection
   * (`resolveCodigoMunicipio` in `@delfrance/data/admin`). When that table does
   * not cover a CEP, ViaCEP answers and the result is written back into
   * **`CMUN`** — never here. `CMUN` is the cache; this field is not.
   *
   * It exists for exactly one situation: the table AND ViaCEP both failed
   * (rare, but it has happened), and an operator needs to unblock an emission
   * by hand. That is also why it is visible on the endereço form.
   *
   * If you are about to persist a resolved código onto an endereço — don't.
   * Teach `CMUN` instead; that fixes it for every future emission, for every
   * endereço sharing that CEP. See #785.
   */
  codigoMunicipio: z
    .string()
    .max(8)
    .regex(/^\d*$/, 'apenas números')
    .nullable()
    .default(null)
    .describe('Código do Município (IBGE) — preencher só se o sistema não encontrar'),
  cidade: z.string().min(1).max(100).describe('Cidade'),
  estado: ufSchema.describe('Estado (UF)'),
  cPais: z.string().nullable().default(null).describe('Código do País'),
  pais: z.string().nullable().default(null).describe('País'),
  // Recebedor (NFe destinatário, opcional)
  nome: z.string().max(255).nullable().default(null).describe('Nome do recebedor'),
  // ⚠️ `[0-9A-Z]`, not `\d`: this is the NF-e **destinatário / recebedor**, i.e. a
  // COUNTERPARTY, and RFB IN 2.229/2024 issues alphanumeric CNPJs to newly
  // registered establishments. `cliente.cpf_cnpj` and `integracao.cpf_cnpj` are
  // the same class and already widened; `filial.cnpj` is NOT, because that is
  // our own emitente (see its comment).
  // ⚠️ No `validateCpfCnpj` refine, deliberately, though `cliente.cpf_cnpj`
  // carries one: this field never had one, so adding it here is a TIGHTENING on
  // the legacy corpus rather than part of the alfa widening — a stored endereço
  // with a typo'd document would start failing `parseRead` and take the pedido
  // screen with it. Read-tolerance for legacy shapes is mandatory (root
  // CLAUDE.md rule 8); the validation belongs to whoever decides to clean the
  // corpus.
  // ⚠️ Letters only in the ALFA CNPJ SHAPE, not everywhere. `^[0-9A-Z]*$` — the
  // spelling `cliente.cpf_cnpj` uses — would also accept `ABCDEFGHIJK` and
  // `12ABC34501DEFG`, and `cliente` can afford that because it carries a
  // `validateCpfCnpj` refine behind it. This field does NOT (see below), so the
  // regex is the whole guard, and the old `\d*` at least guaranteed a 14-char
  // value was numeric. The `\d*` alternative keeps every legacy value — empty,
  // partial, full — so rule 8 read-tolerance is untouched; the second branch
  // adds exactly `[0-9A-Z]{12}[0-9]{2}` and nothing wider.
  cpf_cnpj: z
    .string()
    .max(18)
    .regex(/^(\d*|[0-9A-Z]{12}\d{2})$/, 'apenas números, ou um CNPJ alfanumérico')
    .nullable()
    .default(null)
    .describe('CPF/CNPJ do recebedor'),
  rg: z.string().nullable().default(null).describe('RG'),
  ie: z.string().max(14).nullable().default(null).describe('Inscrição Estadual'),
  imun: z
    .string()
    .max(15)
    .regex(/^\d*$/, 'apenas números')
    .nullable()
    .default(null)
    .describe('Inscrição Municipal'),
  email: z.string().max(255).email().nullable().default(null).describe('E-mail'),
  telefone: z
    .string()
    .max(16)
    .regex(/^\d*$/, 'apenas números')
    .nullable()
    .default(null)
    .describe('Telefone'),
  // System stamps — stamped by `saveRecord` / ObjectView (hidden from forms).
  timestamp: millisSinceEpoch('Criação').nullable().default(null),
  // `.default(null)`, never a bare `.optional()`: the TableView update-
  // monitor runs a CLASSIC `orderBy(ultimaModificacao, 'desc').limit(1)`,
  // which EXCLUDES documents missing the key — so a dropped key hides the
  // row from the staleness check, silently. Pinned by
  // `defaultQuery.sortKeyPresence.test.ts`.
  ultimaModificacao: millisSinceEpoch('Última modificação').nullable().default(null),
});

export type Endereco = z.infer<typeof enderecoSchema>;

/**
 * Parent id of an address registered on a pedido that has NO cliente yet — the
 * freight quote needs only a destination, and the customer's data often comes
 * later. Such an address lives at `clientes/NAO_INFORMADO/enderecos/{id}`.
 *
 * The value is the legacy wire id (`Endereco.ENDERECO_SEM_CLIENTE_UID`,
 * `.old/packages/clientes/lib/src/models.dart`), so migrated pedidos already
 * carry it: never rename it. There is no `clientes/NAO_INFORMADO` document.
 *
 * ⚠️ Never LIST this subcollection: it mixes the addresses of unrelated quotes.
 * A pedido reaches its own one through its reference only.
 */
export const ENDERECO_SEM_CLIENTE_ID = 'NAO_INFORMADO';

export const enderecoMeta: CollectionMetadata = {
  collectionPath: 'clientes/{clienteId}/enderecos',
  permissions: {
    read: PERM_ENDERECO_READ,
    write: PERM_ENDERECO_WRITE,
    delete: PERM_ENDERECO_DELETE,
  },
  defaultQuery: {
    orderBy: [{ field: 'logradouro', direction: 'asc' }],
    limit: 50,
    // `recebedor` is a page-owned virtual column (opens the NFe recebedor modal).
    columns: ['logradouro', 'numero', 'bairro', 'cidade', 'estado', 'cep', 'recebedor'],
  },
};

export const endereco = { schema: enderecoSchema, meta: enderecoMeta };
