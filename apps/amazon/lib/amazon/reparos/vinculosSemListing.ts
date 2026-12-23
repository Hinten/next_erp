/**
 * The pure half of `pnpm vinculos:apagar-sem-listing`
 * (`scripts/vinculos-apagar-sem-listing.ts`): which link docs of a product
 * family are leftovers of a listing Amazon no longer has. Pure and total: no
 * clock, no I/O, no environment.
 *
 * ## Why it exists
 *
 * The migrated corpus holds link docs whose SKU Amazon answers 404 for: the
 * listing was deleted on Amazon while the legacy app kept its link. Every stock
 * and price run reads each one again, counts it `nao-listado` and logs the 404,
 * and the ERP has no screen that removes the link.
 *
 * ## The decision ({@link decidirVinculosSemListingAmazon}), per link doc
 *
 * A doc is deleted only when Amazon has NO listing at all for its SKU. A
 * listing with no BR summary is a listing (`listado`), although the flows'
 * shared gate calls it `nao-listado` too: that gate asks whether a SKU can be
 * sent to, this asks whether anything is left to link to. Kept, in this order:
 *
 *  1. `usado-pelo-erp`: the doc holds a stock or price outcome, a listing draft
 *     or a publication ({@link CAMPOS_DE_USO_VINCULO_AMAZON}). This ERP reached
 *     that listing or is creating it, so its absence is news for a person (and a
 *     listing being created answers 404 for a while).
 *  2. `copia-inexata`: some value would not survive the JSON copy the script
 *     takes before a delete ({@link sobreviveAoJson}), so it could not be put back.
 *  3. `listado` / `nao-lido`: Amazon has a listing, or could not be asked.
 *  4. `familia-viva`: the family ROOT's doc, while any other doc of the family
 *     is kept: the children's docs point at it (`produtoAmazonPaiOuterRef`).
 */
import { parseArgs } from 'node:util';

import { idDeContaValido } from '../core/idConta';
import { MOTIVO_GATE_LISTING_AMAZON } from '../listings/gateListing';
import {
  DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON,
  type LeituraSkuListingsAmazon,
} from '../listings/leituraLoteListings';

/* ---------------------------------------------------------------------------- */
/*                                  the decision                                */
/* ---------------------------------------------------------------------------- */

/** The link fields only THIS ERP writes: any of them filled in means the link was used. */
export const CAMPOS_DE_USO_VINCULO_AMAZON = [
  'envioEstoqueAmazon',
  'envioPrecoAmazon',
  'ficha',
  'publicacao',
] as const;

/** What a link doc's fate is (module header). */
export const DECISAO_VINCULO_SEM_LISTING_AMAZON = {
  apagar: 'apagar',
  usadoPeloErp: 'usado-pelo-erp',
  copiaInexata: 'copia-inexata',
  listado: 'listado',
  naoLido: 'nao-lido',
  familiaViva: 'familia-viva',
} as const;

export type DecisaoVinculoSemListingAmazon =
  (typeof DECISAO_VINCULO_SEM_LISTING_AMAZON)[keyof typeof DECISAO_VINCULO_SEM_LISTING_AMAZON];

/** One link doc of a family, as it was read. */
export interface VinculoDaFamiliaAmazon {
  readonly produtoId: string;
  readonly linkId: string;
  readonly sku: string;
  /** Whether it sits under the family's ROOT produto. */
  readonly daRaiz: boolean;
  /** The whole stored doc. */
  readonly dados: Readonly<Record<string, unknown>>;
}

/** Whether this ERP ever used the link (module header, 1). */
export function usadoPeloErp(dados: Readonly<Record<string, unknown>>): boolean {
  return CAMPOS_DE_USO_VINCULO_AMAZON.some((campo) => (dados[campo] ?? null) !== null);
}

/**
 * Whether `valor` comes back identical from `JSON.parse(JSON.stringify(valor))`:
 * strings, booleans, `null`, finite numbers, and arrays and plain objects of
 * them. A Timestamp, a DocumentReference, bytes or a `NaN` does not.
 */
export function sobreviveAoJson(valor: unknown): boolean {
  if (valor === null || typeof valor === 'string' || typeof valor === 'boolean') return true;
  if (typeof valor === 'number') return Number.isFinite(valor) && !Object.is(valor, -0);
  if (typeof valor !== 'object') return false;
  if (Array.isArray(valor)) return valor.every(sobreviveAoJson);
  const prototipo: unknown = Object.getPrototypeOf(valor);
  if (prototipo !== Object.prototype && prototipo !== null) return false;
  return Object.values(valor).every(sobreviveAoJson);
}

function decidirUm(
  vinculo: VinculoDaFamiliaAmazon,
  lido: LeituraSkuListingsAmazon | undefined,
): DecisaoVinculoSemListingAmazon {
  if (usadoPeloErp(vinculo.dados)) return DECISAO_VINCULO_SEM_LISTING_AMAZON.usadoPeloErp;
  if (!sobreviveAoJson(vinculo.dados)) return DECISAO_VINCULO_SEM_LISTING_AMAZON.copiaInexata;
  if (lido?.tipo !== DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.lido) {
    return DECISAO_VINCULO_SEM_LISTING_AMAZON.naoLido;
  }
  return lido.leitura === MOTIVO_GATE_LISTING_AMAZON.naoListado
    ? DECISAO_VINCULO_SEM_LISTING_AMAZON.apagar
    : DECISAO_VINCULO_SEM_LISTING_AMAZON.listado;
}

/** Every doc of ONE family with its decision, in the order given (module header). */
export function decidirVinculosSemListingAmazon<V extends VinculoDaFamiliaAmazon>(
  familia: readonly V[],
  porSku: ReadonlyMap<string, LeituraSkuListingsAmazon>,
): readonly { readonly vinculo: V; readonly decisao: DecisaoVinculoSemListingAmazon }[] {
  const decididos = familia.map((vinculo) => ({
    vinculo,
    decisao: decidirUm(vinculo, porSku.get(vinculo.sku)),
  }));
  const familiaViva = decididos.some(
    (d) => !d.vinculo.daRaiz && d.decisao !== DECISAO_VINCULO_SEM_LISTING_AMAZON.apagar,
  );
  if (!familiaViva) return decididos;
  return decididos.map((d) =>
    d.vinculo.daRaiz && d.decisao === DECISAO_VINCULO_SEM_LISTING_AMAZON.apagar
      ? { ...d, decisao: DECISAO_VINCULO_SEM_LISTING_AMAZON.familiaViva }
      : d,
  );
}

/* ---------------------------------------------------------------------------- */
/*                                 the command line                             */
/* ---------------------------------------------------------------------------- */

export class ArgumentoVinculosSemListingInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoVinculosSemListingInvalidoError';
  }
}

export interface ArgumentosVinculosSemListingAmazon {
  /** `--project <id>`, REQUIRED and never inferred. */
  readonly projeto: string;
  /** `--conta <integracaoId>`, REQUIRED: one conta per run. */
  readonly integracaoId: string;
  /** `--familia <sku>`, REQUIRED and repeatable: the ROOT produto's SKU on its link doc. */
  readonly familias: readonly string[];
  /** `--apply`: delete. Absent ⇒ dry run (read and print the plan). */
  readonly apply: boolean;
}

export const USAGE_VINCULOS_SEM_LISTING_AMAZON = [
  'Uso:',
  '  pnpm --filter @delfrance/amazon-app vinculos:apagar-sem-listing --project <id> --conta <integracaoId> --familia <sku do pai> [--familia <sku do pai> …]',
  '  … --apply   apaga os vínculos do plano, depois de copiar cada um (sem --apply: só lê e mostra o plano)',
].join('\n');

/** An unknown, positional or valueless argument: `parseArgs`' own refusal. */
function recusaDoParseArgs(err: unknown): err is TypeError & { readonly code: string } {
  return (
    err instanceof TypeError &&
    'code' in err &&
    typeof err.code === 'string' &&
    err.code.startsWith('ERR_PARSE_ARGS_')
  );
}

function lerOpcoes(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        project: { type: 'string', multiple: true },
        conta: { type: 'string', multiple: true },
        familia: { type: 'string', multiple: true },
        apply: { type: 'boolean' },
      },
    }).values;
  } catch (err) {
    if (!recusaDoParseArgs(err)) throw err;
    throw new ArgumentoVinculosSemListingInvalidoError(err.message);
  }
}

/** Exactly one non-empty value of a required flag. */
function valorUnico(flag: string, valores: readonly string[] | undefined): string {
  const [valor, ...resto] = valores ?? [];
  if (valor === undefined || valor === '') {
    throw new ArgumentoVinculosSemListingInvalidoError(`${flag} é obrigatório.`);
  }
  if (resto.length > 0) {
    throw new ArgumentoVinculosSemListingInvalidoError(`${flag} informado mais de uma vez.`);
  }
  return valor;
}

/** @throws {ArgumentoVinculosSemListingInvalidoError} anything outside the usage above. */
export function lerArgumentosVinculosSemListingAmazon(
  argv: readonly string[],
): ArgumentosVinculosSemListingAmazon {
  const opcoes = lerOpcoes(argv);
  const projeto = valorUnico('--project', opcoes.project);
  const integracaoId = valorUnico('--conta', opcoes.conta);
  if (!idDeContaValido(integracaoId)) {
    throw new ArgumentoVinculosSemListingInvalidoError(
      '--conta está fora da gramática de um id de integração.',
    );
  }
  const familias = [...new Set(opcoes.familia ?? [])];
  if (familias.length === 0 || familias.includes('')) {
    throw new ArgumentoVinculosSemListingInvalidoError(
      '--familia <sku do pai> é obrigatório: este script nunca varre a conta inteira.',
    );
  }
  return { projeto, integracaoId, familias, apply: opcoes.apply === true };
}
