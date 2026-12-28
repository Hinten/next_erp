/**
 * The I/O half of `pnpm vinculos:apagar-sem-listing`
 * (`scripts/vinculos-apagar-sem-listing.ts`): the plan and the delete. Which
 * doc goes is `vinculosSemListing.ts`'s (pure); the runbook is
 * `scripts/vinculos-apagar-sem-listing.README.md`.
 *
 * ## The plan ({@link planejarVinculosSemListingAmazon}), reads only
 *
 *  1. Per `--familia`, the conta's link docs of that SKU (the order import's own
 *     query): exactly ONE produto must own them, and it must be a root.
 *  2. That root's children (`produtos where paiId == <root> orderBy nome`), keys
 *     only, at most {@link MAX_FILHOS_FAMILIA_AMAZON}.
 *  3. Every member's own `prodAmazon` partition, whole docs: the copy a delete
 *     takes needs every field. Docs of another conta, and docs without a SKU
 *     (step 11's drafts), are left alone.
 *  4. THE CONTROL: up to {@link SKUS_DE_CONTROLE_AMAZON} other SKUs of the conta,
 *     from the first page of the listings flows' walk. Amazon must have at least
 *     one of them, or the run stops ({@link ControleSemListingError}). Without
 *     it, a wrong seller, marketplace or credential would answer 404 for
 *     everything, which is exactly the answer this script deletes on.
 *  5. Amazon's live listing of every family SKU, every miss confirmed by a GET
 *     (the ASIN repair's reader, `abrirLeitorListingsReparoAsinAmazon`).
 *
 * ## The delete ({@link apagarVinculosSemListingAmazon}), tier 1 (rule 7)
 *
 * One doc at a time, a family's children before its root. Per doc: a FRESH
 * whole read; it must still be the planned link (same conta and SKU), still
 * unused and still copyable, else `mudou`. Its copy is handed to
 * `deps.aoCopiar` (the caller's durable record) BEFORE `delete({
 * lastUpdateTime })` on that read, so a concurrent write makes it `conflito`
 * instead of being erased, and no doc is ever gone without a copy. A root whose
 * children did not all go is `familia-incompleta`. Nothing is retried: a new run
 * plans again.
 *
 * ⚠️ Accepted residue: Amazon is asked while planning, so a listing re-created
 * between the plan and the delete (seconds, in the same run) loses its link and
 * is linked again by hand.
 *
 * Each delete fires the anchor trigger, which writes nothing on a produto whose
 * `integracoesComProduto` does not list the conta, and otherwise removes the
 * conta once no counting link is left. A stored order keeps the produto its
 * lines were bound to (`pedidos/importarPedido.ts`, step 4).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoAmazonLinkCollection, produtoCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import { contaDoLinkAmazon, raizDoTitularAmazon, vinculoAmazonConta } from '@delfrance/schemas';

import { idDeContaValido } from '../core/idConta';
import { MOTIVO_GATE_LISTING_AMAZON } from '../listings/gateListing';
import {
  DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON,
  type LeituraSkuListingsAmazon,
} from '../listings/leituraLoteListings';
import { CAMPOS_INDICE_FILHOS_UNIDADE_LISTING_AMAZON } from '../listings/selecaoManual';
import { lerPaginaVarreduraVinculosAmazon } from '../listings/varreduraVinculos';
import { lerVinculosDoSkuAmazon } from '../pedidos/vinculoProdutoAmazon';
import {
  type LeitorListingsReparoAsinAmazon,
  PRAZO_REPARO_ASIN_AMAZON_MS,
} from './reparoAsinFirestore';
import {
  DECISAO_VINCULO_SEM_LISTING_AMAZON,
  type DecisaoVinculoSemListingAmazon,
  type VinculoDaFamiliaAmazon,
  decidirVinculosSemListingAmazon,
  sobreviveAoJson,
  usadoPeloErp,
} from './vinculosSemListing';

/** The most children a family may have: above it, the run stops. */
export const MAX_FILHOS_FAMILIA_AMAZON = 300;

/** How many other SKUs of the conta the control asks Amazon for: one search. */
export const SKUS_DE_CONTROLE_AMAZON = 20;

/** A `--familia` that does not name ONE root produto: nothing was planned. */
export class FamiliaAmazonInvalidaError extends Error {
  constructor(
    readonly sku: string,
    readonly motivo: 'sem-vinculo' | 'ambigua' | 'nao-e-raiz' | 'filhos-demais',
  ) {
    super(`vinculosSemListingFirestore.ts: família recusada (${motivo})`);
    this.name = 'FamiliaAmazonInvalidaError';
  }
}

/** Amazon showed none of the control SKUs (module header, read 4): nothing was planned. */
export class ControleSemListingError extends Error {
  constructor(readonly perguntados: number) {
    super('vinculosSemListingFirestore.ts: a Amazon não mostrou nenhum anúncio de controle');
    this.name = 'ControleSemListingError';
  }
}

/* ---------------------------------------------------------------------------- */
/*                                    the plan                                  */
/* ---------------------------------------------------------------------------- */

export interface VinculoPlanejadoAmazon extends VinculoDaFamiliaAmazon {
  /** The `--familia` SKU it came from. */
  readonly familia: string;
}

export interface DecididoSemListingAmazon {
  readonly vinculo: VinculoPlanejadoAmazon;
  readonly decisao: DecisaoVinculoSemListingAmazon;
}

export interface PlanoVinculosSemListingAmazon {
  readonly contaId: string;
  /** The control's own figures. */
  readonly controle: { readonly perguntados: number; readonly listados: number };
  /** Every link doc of the families: per family, the children (by path), then the root. */
  readonly decididos: readonly DecididoSemListingAmazon[];
}

function refDoVinculo(db: Firestore, v: { readonly produtoId: string; readonly linkId: string }) {
  return produtoAmazonLinkCollection.docRef(db, { produtoId: v.produtoId }, v.linkId);
}

/** Reads 1–3 for one family. */
async function lerFamilia(
  db: Firestore,
  contaId: string,
  familia: string,
): Promise<VinculoPlanejadoAmazon[]> {
  const doSku = await lerVinculosDoSkuAmazon(db, contaId, familia, { campos: [] });
  if (doSku.tipo !== 'docs') throw new FamiliaAmazonInvalidaError(familia, 'ambigua');
  const [raizId, ...outros] = new Set(doSku.docs.map((d) => d.donoId));
  if (raizId === undefined) throw new FamiliaAmazonInvalidaError(familia, 'sem-vinculo');
  if (outros.length > 0) throw new FamiliaAmazonInvalidaError(familia, 'ambigua');

  const [raiz] = await db.getAll(produtoCollection.docRef(db, {}, raizId), {
    fieldMask: ['paiId'],
  });
  if (raizDoTitularAmazon(raizId, { paiId: raiz?.data()?.paiId }) !== null) {
    throw new FamiliaAmazonInvalidaError(familia, 'nao-e-raiz');
  }

  const [campoPai, campoOrdem] = CAMPOS_INDICE_FILHOS_UNIDADE_LISTING_AMAZON;
  const filhos = await produtoCollection
    .ref(db, {})
    .where(campoPai, '==', raizId)
    .orderBy(campoOrdem)
    .limit(MAX_FILHOS_FAMILIA_AMAZON + 1)
    .select()
    .get();
  if (filhos.docs.length > MAX_FILHOS_FAMILIA_AMAZON) {
    throw new FamiliaAmazonInvalidaError(familia, 'filhos-demais');
  }

  const vinculos: VinculoPlanejadoAmazon[] = [];
  for (const produtoId of [...filhos.docs.map((d) => d.id).sort(), raizId]) {
    const snap = await produtoAmazonLinkCollection.ref(db, { produtoId }).get();
    for (const doc of snap.docs) {
      const dados: Readonly<Record<string, unknown>> = { ...doc.data() };
      if (contaDoLinkAmazon(dados) !== contaId || !vinculoAmazonConta(dados)) continue;
      const daRaiz = produtoId === raizId;
      vinculos.push({
        familia,
        produtoId,
        linkId: doc.id,
        sku: String(dados.sku),
        daRaiz,
        dados,
      });
    }
  }
  return vinculos;
}

function temListing(lido: LeituraSkuListingsAmazon | undefined): boolean {
  return (
    lido?.tipo === DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.lido &&
    lido.leitura !== MOTIVO_GATE_LISTING_AMAZON.naoListado
  );
}

/**
 * The plan (module header). Reads only.
 *
 * @throws {RangeError} a `contaId` outside the conta id grammar (nothing read).
 * @throws {FamiliaAmazonInvalidaError} a `--familia` that names no single root.
 * @throws {ControleSemListingError} the control found no listing.
 * @throws Firestore's and the reader's own failures, untouched.
 */
export async function planejarVinculosSemListingAmazon(
  db: Firestore,
  opcoes: { readonly contaId: string; readonly familias: readonly string[] },
  deps: {
    /** Now, in MILLISECONDS. */
    readonly agora: () => number;
    readonly lerListings: LeitorListingsReparoAsinAmazon;
  },
): Promise<PlanoVinculosSemListingAmazon> {
  const { contaId, familias } = opcoes;
  if (!idDeContaValido(contaId)) {
    throw new RangeError('vinculosSemListingFirestore.ts: contaId fora da gramática de uma conta');
  }
  const porFamilia: VinculoPlanejadoAmazon[][] = [];
  for (const familia of familias) porFamilia.push(await lerFamilia(db, contaId, familia));
  const skus = [...new Set(porFamilia.flat().map((v) => v.sku))].sort();

  // 4. The control, before any verdict on the families.
  const pagina = await lerPaginaVarreduraVinculosAmazon(
    db,
    contaId,
    {
      canonica: { ultimoCaminho: null, concluida: false },
      nua: { ultimoCaminho: null, concluida: false },
    },
    { agora: deps.agora, prazoMs: deps.agora() + PRAZO_REPARO_ASIN_AMAZON_MS },
  );
  const daFamilia = new Set(skus);
  const controle = [
    ...new Set(typeof pagina === 'string' ? [] : pagina.docs.map((d) => d.sku)),
  ].filter((sku): sku is string => sku !== null && !daFamilia.has(sku));
  const perguntados = controle.slice(0, SKUS_DE_CONTROLE_AMAZON);
  const lidosDoControle = await deps.lerListings(perguntados);
  const listados = perguntados.filter((sku) => temListing(lidosDoControle.get(sku))).length;
  if (listados === 0) throw new ControleSemListingError(perguntados.length);

  // 5. The families.
  const porSku = await deps.lerListings(skus);
  return {
    contaId,
    controle: { perguntados: perguntados.length, listados },
    decididos: porFamilia.flatMap((f) => decidirVinculosSemListingAmazon(f, porSku)),
  };
}

/* ---------------------------------------------------------------------------- */
/*                                   the delete                                 */
/* ---------------------------------------------------------------------------- */

/** How one planned doc's delete ended (module header, "The delete"). */
export const DESFECHO_VINCULO_SEM_LISTING_AMAZON = {
  apagado: 'apagado',
  sumido: 'sumido',
  mudou: 'mudou',
  conflito: 'conflito',
  familiaIncompleta: 'familia-incompleta',
} as const;

export type DesfechoVinculoSemListingAmazon =
  (typeof DESFECHO_VINCULO_SEM_LISTING_AMAZON)[keyof typeof DESFECHO_VINCULO_SEM_LISTING_AMAZON];

export interface DepsApagarVinculosSemListingAmazon {
  /** The doc's whole content, durably recorded BEFORE its delete: a throw here deletes nothing. */
  readonly aoCopiar: (
    vinculo: VinculoPlanejadoAmazon,
    dados: Readonly<Record<string, unknown>>,
  ) => void;
  /** Each outcome as it settles, before the next doc is touched. */
  readonly aoDesfecho: (
    vinculo: VinculoPlanejadoAmazon,
    desfecho: DesfechoVinculoSemListingAmazon,
  ) => void;
}

async function apagarUm(
  db: Firestore,
  contaId: string,
  vinculo: VinculoPlanejadoAmazon,
  deps: DepsApagarVinculosSemListingAmazon,
): Promise<DesfechoVinculoSemListingAmazon> {
  const ref = refDoVinculo(db, vinculo);
  const snap = await ref.get();
  if (!snap.exists || snap.updateTime === undefined) {
    return DESFECHO_VINCULO_SEM_LISTING_AMAZON.sumido;
  }
  const dados: Readonly<Record<string, unknown>> = { ...snap.data() };
  if (
    contaDoLinkAmazon(dados) !== contaId ||
    dados.sku !== vinculo.sku ||
    usadoPeloErp(dados) ||
    !sobreviveAoJson(dados)
  ) {
    return DESFECHO_VINCULO_SEM_LISTING_AMAZON.mudou;
  }
  deps.aoCopiar(vinculo, dados);
  try {
    await ref.delete({ lastUpdateTime: snap.updateTime });
  } catch (err) {
    // Rule 6: only a lost precondition is an outcome; anything else propagates.
    if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
    return DESFECHO_VINCULO_SEM_LISTING_AMAZON.conflito;
  }
  return DESFECHO_VINCULO_SEM_LISTING_AMAZON.apagado;
}

/**
 * The delete (module header) of the plan's `apagar` docs, in the plan's order.
 *
 * @throws Firestore's failures other than a lost precondition, untouched, after
 *   every earlier outcome was reported.
 */
export async function apagarVinculosSemListingAmazon(
  db: Firestore,
  plano: PlanoVinculosSemListingAmazon,
  deps: DepsApagarVinculosSemListingAmazon,
): Promise<void> {
  const incompletas = new Set<string>();
  for (const { vinculo, decisao } of plano.decididos) {
    if (decisao !== DECISAO_VINCULO_SEM_LISTING_AMAZON.apagar) continue;
    const desfecho =
      vinculo.daRaiz && incompletas.has(vinculo.familia)
        ? DESFECHO_VINCULO_SEM_LISTING_AMAZON.familiaIncompleta
        : await apagarUm(db, plano.contaId, vinculo, deps);
    if (
      desfecho !== DESFECHO_VINCULO_SEM_LISTING_AMAZON.apagado &&
      desfecho !== DESFECHO_VINCULO_SEM_LISTING_AMAZON.sumido
    ) {
      incompletas.add(vinculo.familia);
    }
    deps.aoDesfecho(vinculo, desfecho);
  }
}
