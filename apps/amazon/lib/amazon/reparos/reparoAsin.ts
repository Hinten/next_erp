/**
 * The pure half of `pnpm vinculos:reparar-asin` (`scripts/vinculos-reparar-asin.ts`):
 * which link docs hold an ASIN Amazon no longer shows for their SKU, and what
 * the ASIN becomes. Pure and total: no clock, no I/O, no environment.
 *
 * ## Why it exists
 *
 * The listing gate (`listings/gateListing.ts`, refusal 3) refuses a SKU whose
 * link and BR summary both carry an ASIN and the two differ: the link may
 * describe another listing. Amazon can re-assign the ASIN of a listing that has
 * not changed (same SKU, same creation date, same product type), and the legacy
 * app refreshed the stored ASIN from the BR summary whenever it read a listing.
 * This app never refreshes it, so such a link is refused by the stock flow and
 * the price flow on every run: the listing keeps selling at its last quantity,
 * and nothing raises an aviso (`asin-divergente` is not a refusal a person must
 * fix in `estoque/motivosEstoque.ts`). This repair writes Amazon's ASIN into
 * the link, once, after a person read the plan.
 *
 * ## The decision ({@link decidirReparoAsinAmazon}), per link doc
 *
 * The shared gate is asked with the doc's stored ASIN alone. Only its
 * `asin-divergente` refusal is a repair: every earlier refusal (the SKU not
 * listed, a variation parent) comes first and stays as it is, and a listing
 * the gate passes needs nothing. Of a refused doc, the repair writes the BR
 * summary's ASIN when there is exactly ONE; two or more distinct BR ASINs are
 * `asins-multiplos` and stay for a person.
 *
 * ## The per-listing setting ({@link statusNoAsinAntigo})
 *
 * A produto's `statusProdutosMarketplace` is keyed `<contaId>_<asin>`, and the
 * stock flow reads its `enviarEstoque: false` there as that listing's opt-out.
 * Moving the ASIN would silently orphan such an entry, so a doc whose produto
 * holds ANY entry under the old key is `status-no-asin-antigo` and stays for a
 * person, whatever the entry says.
 *
 * ## The command line ({@link lerArgumentosReparoAsinAmazon})
 *
 * `--project` and `--conta` are required; `--sku` (repeatable) narrows the run
 * to those SKUs; `--apply` writes. An unknown, repeated (except `--sku`),
 * valueless or positional argument refuses the run before anything is read;
 * `--help` anywhere wins.
 */
import { type ListingAmazon, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';

import { idDeContaValido } from '../core/idConta';
import {
  type LeituraListingAmazon,
  MOTIVO_GATE_LISTING_AMAZON,
  avaliarGateListingAmazon,
} from '../listings/gateListing';

/* ---------------------------------------------------------------------------- */
/*                                  the decision                                */
/* ---------------------------------------------------------------------------- */

/** Why a link doc keeps its ASIN (module header). */
export const MOTIVO_MANTER_ASIN_AMAZON = {
  /** The gate passes with the stored ASIN (Amazon's matches, or Amazon shows none). */
  confere: 'confere',
  /** Amazon has no listing for the SKU. */
  naoListado: 'nao-listado',
  /** The SKU is a BR variation parent: it sells nothing of its own. */
  pai: 'pai',
  /** Two or more distinct BR ASINs: which one is the listing's is a person's call. */
  asinsMultiplos: 'asins-multiplos',
  /** The produto holds a per-listing setting under the old ASIN (module header). */
  statusNoAsinAntigo: 'status-no-asin-antigo',
  /** Amazon's listing could not be read (no path can carry the SKU, or a miss left unconfirmed). */
  naoLido: 'nao-lido',
} as const;

export type MotivoManterAsinAmazon =
  (typeof MOTIVO_MANTER_ASIN_AMAZON)[keyof typeof MOTIVO_MANTER_ASIN_AMAZON];

export type DecisaoReparoAsinAmazon =
  | { readonly tipo: 'reparar'; readonly asinNovo: string }
  | { readonly tipo: 'manter'; readonly motivo: MotivoManterAsinAmazon };

/** A non-empty string, or `null` (an empty ASIN is no ASIN). */
function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/** The distinct non-empty ASINs of the listing's BR summaries, sorted. */
export function asinsBrDoListingAmazon(listing: ListingAmazon): readonly string[] {
  const asins = (listing.summaries ?? [])
    .filter((r) => r.marketplaceId === MARKETPLACE_ID_BR)
    .map((r) => textoNaoVazio(r.asin))
    .filter((a): a is string => a !== null);
  return [...new Set(asins)].sort();
}

/**
 * One link doc's decision (module header): `reparar` with Amazon's ASIN only
 * when the shared gate refuses the doc's stored ASIN as `asin-divergente` and
 * the BR summaries carry exactly one ASIN.
 *
 * @throws {RangeError} an empty stored ASIN: a doc without one is never asked
 *   (the gate cannot refuse it on the ASIN), so it is a wiring bug.
 */
export function decidirReparoAsinAmazon(entrada: {
  readonly asinGuardado: string;
  readonly leitura: LeituraListingAmazon;
}): DecisaoReparoAsinAmazon {
  const { asinGuardado, leitura } = entrada;
  if (asinGuardado === '') {
    throw new RangeError('reparoAsin.ts: um vínculo sem ASIN guardado não tem o que reparar');
  }
  const veredicto = avaliarGateListingAmazon(leitura, { asinsDoVinculo: [asinGuardado] });
  if (veredicto.enviavel) return { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.confere };
  if (veredicto.motivo === MOTIVO_GATE_LISTING_AMAZON.naoListado) {
    return { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.naoListado };
  }
  if (veredicto.motivo === MOTIVO_GATE_LISTING_AMAZON.pai) {
    return { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.pai };
  }
  // `asin-divergente`: the gate only gets here with a listing in hand.
  const asins =
    leitura === MOTIVO_GATE_LISTING_AMAZON.naoListado ? [] : asinsBrDoListingAmazon(leitura);
  const [unico] = asins;
  if (asins.length !== 1 || unico === undefined) {
    return { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.asinsMultiplos };
  }
  return { tipo: 'reparar', asinNovo: unico };
}

/**
 * Whether the produto's `statusProdutosMarketplace` holds an entry under
 * `<contaId>_<asin>` (module header): any entry, whatever it says.
 */
export function statusNoAsinAntigo(mapa: unknown, contaId: string, asin: string): boolean {
  if (typeof mapa !== 'object' || mapa === null || Array.isArray(mapa)) return false;
  return Object.hasOwn(mapa, `${contaId}_${asin}`);
}

/* ---------------------------------------------------------------------------- */
/*                                 the command line                             */
/* ---------------------------------------------------------------------------- */

export class ArgumentoReparoAsinInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoReparoAsinInvalidoError';
  }
}

export type ArgumentosReparoAsinAmazon =
  | { readonly ajuda: true }
  | {
      readonly ajuda: false;
      /** `--project <id>`, REQUIRED and never inferred. */
      readonly projeto: string;
      /** `--conta <integracaoId>`, REQUIRED: one conta per run. */
      readonly integracaoId: string;
      /** `--sku <sku>`, repeatable: only these SKUs. `null` = every SKU of the conta. */
      readonly skus: readonly string[] | null;
      /** `--apply`: write. Absent ⇒ dry run (read and print the plan). */
      readonly apply: boolean;
    };

export const USAGE_REPARO_ASIN_AMAZON = [
  'Uso:',
  '  pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <id> --conta <integracaoId>',
  '  pnpm --filter @delfrance/amazon-app vinculos:reparar-asin --project <id> --conta <integracaoId> --sku <sku> [--sku <sku> …]',
  '  … --apply   grava o ASIN atual da Amazon nos vínculos do plano (sem --apply: só lê e mostra o plano)',
].join('\n');

const COM_VALOR = new Set(['--project', '--conta', '--sku']);
const REPETIVEL = new Set(['--sku']);
const SEM_VALOR = new Set(['--apply']);
const AJUDA = new Set(['--help', '-h']);

export function lerArgumentosReparoAsinAmazon(argv: readonly string[]): ArgumentosReparoAsinAmazon {
  if (argv.some((a) => AJUDA.has(a))) return { ajuda: true };

  const valores = new Map<string, string[]>();
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const igual = arg.indexOf('=');
    const flag = arg.startsWith('--') && igual > 0 ? arg.slice(0, igual) : arg;
    if (SEM_VALOR.has(flag)) {
      if (igual > 0) throw new ArgumentoReparoAsinInvalidoError(`${flag} não recebe valor.`);
      if (apply) throw new ArgumentoReparoAsinInvalidoError(`${flag} informado mais de uma vez.`);
      apply = true;
      continue;
    }
    if (!COM_VALOR.has(flag)) {
      throw new ArgumentoReparoAsinInvalidoError(
        arg.startsWith('-')
          ? `Argumento desconhecido: ${arg}`
          : 'Argumento posicional não aceito. Use --project, --conta e, se quiser, --sku e --apply.',
      );
    }
    let valor: string | undefined;
    if (igual > 0) valor = arg.slice(igual + 1);
    else {
      valor = argv[i + 1];
      i += 1;
    }
    if (valor === undefined || valor === '' || valor.startsWith('--')) {
      throw new ArgumentoReparoAsinInvalidoError(`${flag} exige um valor.`);
    }
    const anteriores = valores.get(flag) ?? [];
    if (anteriores.length > 0 && !REPETIVEL.has(flag)) {
      throw new ArgumentoReparoAsinInvalidoError(`${flag} informado mais de uma vez.`);
    }
    valores.set(flag, [...anteriores, valor]);
  }

  const [projeto] = valores.get('--project') ?? [];
  if (projeto === undefined) {
    throw new ArgumentoReparoAsinInvalidoError(
      '--project <id> é obrigatório. Este script nunca adivinha o projeto de destino.',
    );
  }
  const [integracaoId] = valores.get('--conta') ?? [];
  if (integracaoId === undefined) {
    throw new ArgumentoReparoAsinInvalidoError('--conta <integracaoId> é obrigatório.');
  }
  if (!idDeContaValido(integracaoId)) {
    throw new ArgumentoReparoAsinInvalidoError(
      '--conta está fora da gramática de um id de integração.',
    );
  }
  const skus = valores.get('--sku');
  return {
    ajuda: false,
    projeto,
    integracaoId,
    skus: skus === undefined ? null : [...new Set(skus)].sort(),
    apply,
  };
}
