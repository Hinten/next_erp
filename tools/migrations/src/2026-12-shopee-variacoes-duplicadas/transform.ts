import { sha256Hex } from '@delfrance/data/admin';

import { MigrationArgError } from '../runner';

/**
 * Which duplicate Shopee variations may be deleted. Pure: `migrate.ts` reads and
 * writes. Runbook: `tools/migrations/shopee-variacoes-duplicadas.README.md`.
 *
 * Every rule here REFUSES. One refusal on one variation stops the whole run:
 * half a clean-up would leave the listing linked to a mix of both sets.
 */

export const NOME = 'shopee-variacoes-duplicadas';

export interface Alvos {
  readonly paiId: string;
  readonly duplicadas: readonly string[];
}

/** `--target pai=<id>,duplicada=<id>[,duplicada=<id>…]`. */
export function lerAlvos(targets: readonly string[]): Alvos {
  const pais: string[] = [];
  const duplicadas: string[] = [];
  for (const target of targets) {
    const [chave, id, ...resto] = target.split('=');
    if (id === undefined || resto.length > 0 || !/^[\w-]+$/.test(id)) {
      throw new MigrationArgError(`--target: cannot read "${target}"; use pai=<id>,duplicada=<id>`);
    }
    if (chave === 'pai') pais.push(id);
    else if (chave === 'duplicada') duplicadas.push(id);
    else throw new MigrationArgError(`--target: unknown key "${String(chave)}"`);
  }
  const [paiId] = pais;
  if (paiId === undefined || pais.length > 1) {
    throw new MigrationArgError('--target needs exactly one pai=<id>');
  }
  if (duplicadas.length === 0) {
    throw new MigrationArgError('--target needs at least one duplicada=<id>');
  }
  if (new Set([paiId, ...duplicadas]).size !== duplicadas.length + 1) {
    throw new MigrationArgError('--target names the same id twice');
  }
  return { paiId, duplicadas };
}

/** One child of the parent, as stored. */
export interface FilhoLido {
  readonly id: string;
  readonly variacoesUid: readonly string[];
}

/** What only a deletion target needs read. */
export interface DuplicadaLida extends FilhoLido {
  /** Its `variashopee` documents. */
  readonly vinculos: readonly { readonly modelId: unknown; readonly anuncioRef: unknown }[];
  /** Its `estoques` rows' `quantidadeReservada`. */
  readonly reservas: readonly unknown[];
  /** Every subcollection holding a document. */
  readonly subcolecoes: readonly string[];
  readonly emKit: boolean;
}

/**
 * Subcollections the ERP itself writes under any produto. Anything else is
 * another channel's link, or something this script does not know: both refuse.
 */
const SUBCOLECOES_ESPERADAS: ReadonlySet<string> = new Set([
  'variashopee',
  'estoques',
  'extraData',
  'imposto',
  'historicoDePrecos',
  'historicoDeCusto',
  'historicoDeModificacoes',
]);

/**
 * `produtos/{id}` the Shopee importer mints for a model, `sha256("<pai>|<model>")`
 * — `idProdutoFilhoShopee` in `apps/shopee/lib/shopee/produtos/produtoIds.ts`,
 * which this package cannot import. Repeated, not shared: a drift here only makes
 * the script refuse, and `transform.test.ts` pins the digest.
 */
export function idCriadoPeloImport(paiId: string, modelId: number): string {
  return sha256Hex(`${paiId}|${modelId}`);
}

export type Recusa =
  | 'pai-aponta-para-ela'
  | 'sem-vinculo-shopee-unico'
  | 'vinculo-de-outro-anuncio'
  | 'nao-criada-pelo-import'
  | 'sem-variacao-original'
  | 'outro-canal'
  | 'estoque-reservado'
  | 'em-kit'
  | 'em-pedido';

/**
 * Why this variation must stay, or `[]`.
 *
 * `sem-variacao-original` is the proof that it IS a duplicate: exactly ONE
 * variation that stays holds all of its options plus at least one more (the
 * size, and the colour the listing never had).
 */
export function recusasDe(args: {
  readonly paiId: string;
  readonly filhoUnicoId: unknown;
  readonly duplicada: DuplicadaLida;
  /** The children that stay. */
  readonly ficam: readonly FilhoLido[];
  /** Ids named by an order modified since the import. */
  readonly emPedidos: ReadonlySet<string>;
}): Recusa[] {
  const { paiId, duplicada, ficam } = args;
  const recusas: Recusa[] = [];
  // Two or more must stay, or the parent would owe a new `filhoUnicoId`.
  if (args.filhoUnicoId === duplicada.id || ficam.length < 2) recusas.push('pai-aponta-para-ela');

  const [vinculo] = duplicada.vinculos;
  if (vinculo === undefined || duplicada.vinculos.length > 1) {
    recusas.push('sem-vinculo-shopee-unico');
  } else {
    const partes = String(vinculo.anuncioRef).split('/');
    if (partes.at(-2) !== 'prodshopee' || partes.at(-3) !== paiId) {
      recusas.push('vinculo-de-outro-anuncio');
    }
    if (
      typeof vinculo.modelId !== 'number' ||
      idCriadoPeloImport(paiId, vinculo.modelId) !== duplicada.id
    ) {
      recusas.push('nao-criada-pelo-import');
    }
  }

  const originais = ficam.filter(
    (f) =>
      f.variacoesUid.length > duplicada.variacoesUid.length &&
      duplicada.variacoesUid.every((uid) => f.variacoesUid.includes(uid)),
  );
  if (duplicada.variacoesUid.length === 0 || originais.length !== 1) {
    recusas.push('sem-variacao-original');
  }

  if (duplicada.subcolecoes.some((nome) => !SUBCOLECOES_ESPERADAS.has(nome))) {
    recusas.push('outro-canal');
  }
  // Anything but a clean zero, an absent field included: never guess a reservation.
  if (duplicada.reservas.some((reservada) => reservada !== 0)) recusas.push('estoque-reservado');
  if (duplicada.emKit) recusas.push('em-kit');
  if (args.emPedidos.has(duplicada.id)) recusas.push('em-pedido');
  return recusas;
}

/**
 * Which of `ids` a stored document names ANYWHERE: a map key, a plain id or a
 * path segment. Wide on purpose: a produto id appears in several order fields
 * (`itens` keys, `itensIds`, `produtoUid`, `itensDevolvidos`…), and these ids are
 * digests, so a match is never a coincidence.
 */
export function idsCitados(valor: unknown, ids: readonly string[]): Set<string> {
  const achados = new Set<string>();
  const visitar = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const id of ids) if (v.includes(id)) achados.add(id);
    } else if (Array.isArray(v)) {
      v.forEach(visitar);
    } else if (
      v !== null &&
      typeof v === 'object' &&
      Object.getPrototypeOf(v) === Object.prototype
    ) {
      for (const [chave, item] of Object.entries(v)) {
        visitar(chave);
        visitar(item);
      }
    }
  };
  visitar(valor);
  return achados;
}
