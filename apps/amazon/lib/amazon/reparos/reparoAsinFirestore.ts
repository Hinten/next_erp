/**
 * The I/O half of `pnpm vinculos:reparar-asin` (`scripts/vinculos-reparar-asin.ts`):
 * the plan and the write. Which doc is repaired, and with what, is
 * `reparoAsin.ts`'s (pure); the runbook is `scripts/vinculos-reparar-asin.README.md`.
 *
 * ## The plan ({@link planejarReparoAsinAmazon}), reads only
 *
 *  1. The conta's link docs: the listings flows' shared walk
 *     (`listings/varreduraVinculos.ts`, both conta ref forms, 300 docs a page),
 *     to the end. A doc outside `produtos/<id>/prodAmazon/<id>` or without a
 *     SKU is counted, never read again. `--sku` keeps only those SKUs.
 *  2. Each kept doc, by id, masked to {@link CAMPOS_VINCULO_REPARO_ASIN_AMAZON}.
 *     A doc with no stored ASIN is counted `semAsin`: the gate never refuses it
 *     on the ASIN.
 *  3. Amazon's live listing of every distinct SKU still standing: the
 *     listings flows' shared batched read, through the caller's
 *     {@link LeitorListingsReparoAsinAmazon} ({@link abrirLeitorListingsReparoAsinAmazon}
 *     binds it to the conta's context).
 *  4. The decision per doc (`decidirReparoAsinAmazon`).
 *  5. The produtos of the docs to repair, by id, masked to
 *     `statusProdutosMarketplace`: a doc whose produto holds an entry under the
 *     old key is kept (`status-no-asin-antigo`).
 *
 * ## The write ({@link aplicarReparoAsinAmazon}), tier 1 (root `CLAUDE.md` rule 7)
 *
 * Per planned doc: a FRESH masked read, then `update({ asin }, { lastUpdateTime })`
 * on that read, and only when the doc still holds the planned SKU and the
 * planned OLD ASIN. A doc that is gone is `sumido`, one that changed since the
 * plan is `mudou`, and a write that loses its precondition is `conflito`:
 * nothing is retried — a new run plans again from what is stored then. Each
 * outcome reaches the caller's record as it settles, before the next doc is
 * touched, so a failure mid-run loses no committed write from it. Only the
 * `asin` field is written; the anchor trigger fires and changes nothing (an
 * ASIN moves no membership).
 *
 * No clock but the caller's, no aviso, no task, no line of its own: the Amazon
 * calls write the context's call lines and the read's search lines.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoAmazonLinkCollection, produtoCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import { DADOS_LISTING_AMAZON } from '@delfrance/integrations-amazon-sp-api';
import { CAMINHO_VINCULO_ESTOQUE_AMAZON_REGEX } from '@delfrance/schemas';

import type { AmbienteAmazon } from '../env';
import { idDeContaValido } from '../core/idConta';
import { loadAmazonContext } from '../core/contexto';
import type { LoggerAmazon } from '../core/log';
import { MAX_REFS_GETALL_LISTING_AMAZON } from '../listings/constantesListing';
import { FLUXO_LISTING_AMAZON } from '../listings/fluxoListing';
import {
  DESFECHO_LEITURA_LOTE_LISTINGS_AMAZON,
  DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON,
  type LeituraSkuListingsAmazon,
  lerListingsEmLoteAmazon,
} from '../listings/leituraLoteListings';
import {
  type CursoresVarreduraVinculosAmazon,
  lerPaginaVarreduraVinculosAmazon,
  varreduraVinculosConcluida,
} from '../listings/varreduraVinculos';
import {
  type DecisaoReparoAsinAmazon,
  MOTIVO_MANTER_ASIN_AMAZON,
  type MotivoManterAsinAmazon,
  decidirReparoAsinAmazon,
  statusNoAsinAntigo,
} from './reparoAsin';

/** The flow the repair's Amazon call lines name. */
export const FLUXO_REPARO_ASIN_AMAZON = 'reparo-asin';

/** The link fields the plan and the write read (module header, read 2). */
export const CAMPOS_VINCULO_REPARO_ASIN_AMAZON = ['sku', 'asin'] as const;

/** The produto field read 5 reads. */
export const CAMPO_STATUS_REPARO_ASIN_AMAZON = 'statusProdutosMarketplace';

/** The datasets the live read asks for: what the gate reads, never the quantity. */
export const DADOS_LEITURA_REPARO_ASIN_AMAZON = [
  DADOS_LISTING_AMAZON.resumos,
  DADOS_LISTING_AMAZON.relacoes,
] as const;

/** How long the whole plan may take before a read is no longer started: 30 minutes. */
export const PRAZO_REPARO_ASIN_AMAZON_MS = 30 * 60_000;

/** The walk or the live read stopped before the end: nothing was planned. */
export class ReparoAsinInterrompidoError extends Error {
  constructor(readonly motivo: string) {
    super(`reparoAsinFirestore.ts: o plano parou antes do fim (${motivo})`);
    this.name = 'ReparoAsinInterrompidoError';
  }
}

/** The conta has no seller id, so no listing can be read. */
export class ContaSemVendedorReparoAsinError extends Error {
  constructor() {
    super('reparoAsinFirestore.ts: a conta não tem selling_partner_id');
    this.name = 'ContaSemVendedorReparoAsinError';
  }
}

/** Amazon's live listing of each SKU asked (module header, read 3). */
export type LeitorListingsReparoAsinAmazon = (
  skus: readonly string[],
) => Promise<ReadonlyMap<string, LeituraSkuListingsAmazon>>;

export interface DepsLeitorReparoAsinAmazon {
  readonly ambiente: AmbienteAmazon;
  /** Now, in MILLISECONDS. */
  readonly agora: () => number;
  readonly logger: LoggerAmazon;
  /** A sleep of `ms` milliseconds: the read's pacing. */
  readonly esperar: (ms: number) => Promise<void>;
}

/**
 * The conta's context, and the shared batched read bound to it (module
 * header, read 3): the repair's datasets, every miss confirmed by a GET, a
 * deadline {@link PRAZO_REPARO_ASIN_AMAZON_MS} after it opens.
 *
 * @throws the context loader's own errors (the read switch off, no credential,
 *   a parked conta, …), untouched.
 * @throws {ContaSemVendedorReparoAsinError} a conta with no seller id.
 */
export async function abrirLeitorListingsReparoAsinAmazon(
  db: Firestore,
  contaId: string,
  deps: DepsLeitorReparoAsinAmazon,
): Promise<LeitorListingsReparoAsinAmazon> {
  const contexto = await loadAmazonContext(db, contaId, {
    ambiente: deps.ambiente,
    agora: deps.agora,
    logger: deps.logger,
    registro: {
      fluxo: FLUXO_REPARO_ASIN_AMAZON,
      tentativa: null,
      idTarefa: null,
      idNotificacao: null,
    },
  });
  const sellerId = contexto.conta.selling_partner_id;
  if (typeof sellerId !== 'string' || sellerId === '') throw new ContaSemVendedorReparoAsinError();
  const prazoMs = deps.agora() + PRAZO_REPARO_ASIN_AMAZON_MS;
  return async (skus) => {
    const leitura = await lerListingsEmLoteAmazon(
      { contexto, logger: deps.logger, agora: deps.agora, sellerId, esperar: deps.esperar },
      skus,
      {
        fluxo: FLUXO_LISTING_AMAZON.estoque,
        incluir: DADOS_LEITURA_REPARO_ASIN_AMAZON,
        prazoMs,
        maxGets: null,
      },
    );
    if (leitura.tipo === DESFECHO_LEITURA_LOTE_LISTINGS_AMAZON.prazo) {
      throw new ReparoAsinInterrompidoError(`prazo-${leitura.etapa}`);
    }
    return leitura.porSku;
  };
}

/* ---------------------------------------------------------------------------- */
/*                                    the plan                                  */
/* ---------------------------------------------------------------------------- */

/** One link doc the plan decided on. */
export interface VinculoReparoAsinAmazon {
  readonly produtoId: string;
  readonly linkId: string;
  readonly sku: string;
  readonly asinAntigo: string;
  readonly decisao: DecisaoReparoAsinAmazon;
}

/** A doc to repair: its decision is `reparar`. */
export type ReparoAsinPlanejadoAmazon = VinculoReparoAsinAmazon & {
  readonly decisao: { readonly tipo: 'reparar'; readonly asinNovo: string };
};

export interface PlanoReparoAsinAmazon {
  readonly contaId: string;
  /** Link docs the walk read. */
  readonly vinculosLidos: number;
  /** Walked docs outside a produto's `prodAmazon`, or with no SKU. */
  readonly foraDeProdutoOuSemSku: number;
  /** Docs left out by `--sku`. */
  readonly foraDoFiltro: number;
  /** Docs read with no stored ASIN. */
  readonly semAsin: number;
  /** Docs decided, by how they ended. */
  readonly porDesfecho: Readonly<Record<MotivoManterAsinAmazon | 'reparar', number>>;
  /** The docs to repair, by path. */
  readonly reparos: readonly ReparoAsinPlanejadoAmazon[];
  /** Every doc kept for a reason other than `confere`, by path: what a person looks at. */
  readonly mantidos: readonly VinculoReparoAsinAmazon[];
}

export interface OpcoesPlanoReparoAsinAmazon {
  readonly contaId: string;
  /** `--sku`: only these SKUs; `null` = every SKU of the conta. */
  readonly skus: readonly string[] | null;
}

export interface DepsPlanoReparoAsinAmazon {
  /** Now, in MILLISECONDS: the walk's deadline. */
  readonly agora: () => number;
  readonly lerListings: LeitorListingsReparoAsinAmazon;
}

/** `itens` in consecutive slices of at most `tamanho`. */
function fatias<T>(itens: readonly T[], tamanho: number): T[][] {
  const saida: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) saida.push(itens.slice(i, i + tamanho));
  return saida;
}

/** A non-empty string, or `null`. */
function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/** Code-unit order: a path is compared as exact bytes. */
function porTexto(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A link doc's two ids, from its path (`produtos/<produtoId>/prodAmazon/<linkId>`). */
function idsDoCaminho(caminho: string): { readonly produtoId: string; readonly linkId: string } {
  const [, produtoId = '', , linkId = ''] = caminho.split('/');
  return { produtoId, linkId };
}

function refDoVinculo(db: Firestore, v: { readonly produtoId: string; readonly linkId: string }) {
  return produtoAmazonLinkCollection.docRef(db, { produtoId: v.produtoId }, v.linkId);
}

/**
 * The plan (module header, reads 1–5). Reads only.
 *
 * @throws {RangeError} a `contaId` outside the conta id grammar (nothing read).
 * @throws {ReparoAsinInterrompidoError} the walk could not reach its end.
 * @throws Firestore's and the reader's own failures, untouched.
 */
export async function planejarReparoAsinAmazon(
  db: Firestore,
  opcoes: OpcoesPlanoReparoAsinAmazon,
  deps: DepsPlanoReparoAsinAmazon,
): Promise<PlanoReparoAsinAmazon> {
  const { contaId } = opcoes;
  if (!idDeContaValido(contaId)) {
    throw new RangeError('reparoAsinFirestore.ts: contaId fora da gramática de uma conta');
  }
  const filtro = opcoes.skus === null ? null : new Set(opcoes.skus);

  // 1. The walk, to the end.
  const prazo = { agora: deps.agora, prazoMs: deps.agora() + PRAZO_REPARO_ASIN_AMAZON_MS };
  let cursores: CursoresVarreduraVinculosAmazon = {
    canonica: { ultimoCaminho: null, concluida: false },
    nua: { ultimoCaminho: null, concluida: false },
  };
  let vinculosLidos = 0;
  let foraDeProdutoOuSemSku = 0;
  let foraDoFiltro = 0;
  const caminhos: string[] = [];
  while (!varreduraVinculosConcluida(cursores)) {
    const pagina = await lerPaginaVarreduraVinculosAmazon(db, contaId, cursores, prazo);
    if (typeof pagina === 'string') throw new ReparoAsinInterrompidoError(pagina);
    vinculosLidos += pagina.docs.length;
    for (const doc of pagina.docs) {
      if (doc.sku === null || !CAMINHO_VINCULO_ESTOQUE_AMAZON_REGEX.test(doc.caminho)) {
        foraDeProdutoOuSemSku += 1;
      } else if (filtro !== null && !filtro.has(doc.sku)) {
        foraDoFiltro += 1;
      } else {
        caminhos.push(doc.caminho);
      }
    }
    cursores = pagina.cursores;
  }
  caminhos.sort(porTexto);

  // 2. The kept docs, masked to their SKU and ASIN.
  const candidatos: { produtoId: string; linkId: string; sku: string; asinAntigo: string }[] = [];
  let semAsin = 0;
  for (const fatia of fatias(caminhos, MAX_REFS_GETALL_LISTING_AMAZON)) {
    const ids = fatia.map(idsDoCaminho);
    const snaps = await db.getAll(...ids.map((v) => refDoVinculo(db, v)), {
      fieldMask: [...CAMPOS_VINCULO_REPARO_ASIN_AMAZON],
    });
    for (const [i, v] of ids.entries()) {
      const snap = snaps[i];
      if (snap?.exists !== true) continue;
      const dados = snap.data() ?? {};
      const sku = textoNaoVazio(dados.sku);
      const asin = textoNaoVazio(dados.asin);
      if (sku === null) {
        foraDeProdutoOuSemSku += 1;
        continue;
      }
      if (filtro !== null && !filtro.has(sku)) {
        foraDoFiltro += 1;
        continue;
      }
      if (asin === null) {
        semAsin += 1;
        continue;
      }
      candidatos.push({ ...v, sku, asinAntigo: asin });
    }
  }

  // 3. Amazon's live listing of every distinct SKU.
  const porSku = await deps.lerListings([...new Set(candidatos.map((c) => c.sku))].sort(porTexto));

  // 4. The decision per doc.
  const decididos: VinculoReparoAsinAmazon[] = candidatos.map((c) => {
    const lido = porSku.get(c.sku);
    if (lido?.tipo !== DESFECHO_SKU_LEITURA_LOTE_LISTINGS_AMAZON.lido) {
      return { ...c, decisao: { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.naoLido } };
    }
    return {
      ...c,
      decisao: decidirReparoAsinAmazon({ asinGuardado: c.asinAntigo, leitura: lido.leitura }),
    };
  });

  // 5. The produtos of the docs to repair: a setting under the old key keeps the doc.
  const produtosAReparar = [
    ...new Set(decididos.filter((d) => d.decisao.tipo === 'reparar').map((d) => d.produtoId)),
  ].sort(porTexto);
  const statusPorProduto = new Map<string, unknown>();
  for (const fatia of fatias(produtosAReparar, MAX_REFS_GETALL_LISTING_AMAZON)) {
    const snaps = await db.getAll(...fatia.map((id) => produtoCollection.docRef(db, {}, id)), {
      fieldMask: [CAMPO_STATUS_REPARO_ASIN_AMAZON],
    });
    for (const [i, id] of fatia.entries()) {
      const snap = snaps[i];
      statusPorProduto.set(
        id,
        snap?.exists === true ? (snap.data() ?? {})[CAMPO_STATUS_REPARO_ASIN_AMAZON] : undefined,
      );
    }
  }
  const finais: VinculoReparoAsinAmazon[] = decididos.map((d) =>
    d.decisao.tipo === 'reparar' &&
    statusNoAsinAntigo(statusPorProduto.get(d.produtoId), contaId, d.asinAntigo)
      ? { ...d, decisao: { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.statusNoAsinAntigo } }
      : d,
  );

  const porDesfecho: Record<MotivoManterAsinAmazon | 'reparar', number> = {
    reparar: 0,
    confere: 0,
    'nao-listado': 0,
    pai: 0,
    'asins-multiplos': 0,
    'status-no-asin-antigo': 0,
    'nao-lido': 0,
  };
  const reparos: ReparoAsinPlanejadoAmazon[] = [];
  const mantidos: VinculoReparoAsinAmazon[] = [];
  for (const d of finais) {
    const { decisao } = d;
    if (decisao.tipo === 'reparar') {
      porDesfecho.reparar += 1;
      reparos.push({ ...d, decisao });
      continue;
    }
    porDesfecho[decisao.motivo] += 1;
    if (decisao.motivo !== MOTIVO_MANTER_ASIN_AMAZON.confere) mantidos.push(d);
  }
  return {
    contaId,
    vinculosLidos,
    foraDeProdutoOuSemSku,
    foraDoFiltro,
    semAsin,
    porDesfecho,
    reparos,
    mantidos,
  };
}

/* ---------------------------------------------------------------------------- */
/*                                    the write                                 */
/* ---------------------------------------------------------------------------- */

/** How one planned doc's write ended (module header, "The write"). */
export const DESFECHO_REPARO_ASIN_AMAZON = {
  reparado: 'reparado',
  sumido: 'sumido',
  mudou: 'mudou',
  conflito: 'conflito',
} as const;

export type DesfechoReparoAsinAmazon =
  (typeof DESFECHO_REPARO_ASIN_AMAZON)[keyof typeof DESFECHO_REPARO_ASIN_AMAZON];

export interface ResultadoReparoAsinAmazon {
  readonly reparo: ReparoAsinPlanejadoAmazon;
  readonly desfecho: DesfechoReparoAsinAmazon;
}

export interface DepsAplicacaoReparoAsinAmazon {
  /**
   * Each doc's outcome, the moment it settles and BEFORE the next doc is
   * touched: the caller's durable record. A failure that stops the run throws
   * past every outcome already reported, so a write that committed is never
   * left out of the record.
   */
  readonly aoDesfecho: (resultado: ResultadoReparoAsinAmazon) => void;
}

/**
 * The write (module header): each planned doc re-read and, when it still holds
 * the planned SKU and old ASIN, updated under its own precondition. One doc at
 * a time, in the plan's order; each outcome is handed to `deps.aoDesfecho` as
 * it settles.
 *
 * @throws Firestore's failures other than a lost precondition, untouched,
 *   after every earlier outcome was reported.
 */
export async function aplicarReparoAsinAmazon(
  db: Firestore,
  reparos: readonly ReparoAsinPlanejadoAmazon[],
  deps: DepsAplicacaoReparoAsinAmazon,
): Promise<readonly ResultadoReparoAsinAmazon[]> {
  const resultados: ResultadoReparoAsinAmazon[] = [];
  const assentar = (reparo: ReparoAsinPlanejadoAmazon, desfecho: DesfechoReparoAsinAmazon) => {
    const resultado = { reparo, desfecho };
    resultados.push(resultado);
    deps.aoDesfecho(resultado);
  };
  for (const fatia of fatias(reparos, MAX_REFS_GETALL_LISTING_AMAZON)) {
    const refs = fatia.map((r) => refDoVinculo(db, r));
    const snaps = await db.getAll(...refs, { fieldMask: [...CAMPOS_VINCULO_REPARO_ASIN_AMAZON] });
    for (const [i, reparo] of fatia.entries()) {
      const snap = snaps[i];
      const ref = refs[i];
      if (snap?.exists !== true || snap.updateTime === undefined || ref === undefined) {
        assentar(reparo, DESFECHO_REPARO_ASIN_AMAZON.sumido);
        continue;
      }
      const dados = snap.data() ?? {};
      if (dados.sku !== reparo.sku || dados.asin !== reparo.asinAntigo) {
        assentar(reparo, DESFECHO_REPARO_ASIN_AMAZON.mudou);
        continue;
      }
      let desfecho: DesfechoReparoAsinAmazon = DESFECHO_REPARO_ASIN_AMAZON.reparado;
      try {
        await ref.update({ asin: reparo.decisao.asinNovo }, { lastUpdateTime: snap.updateTime });
      } catch (err) {
        // Rule 6: only a lost precondition (or the doc gone since the read) is
        // an outcome; anything else propagates.
        if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
        desfecho = DESFECHO_REPARO_ASIN_AMAZON.conflito;
      }
      // Outside the `try`: a throwing record is the caller's failure, never a `conflito`.
      assentar(reparo, desfecho);
    }
  }
  return resultados;
}
