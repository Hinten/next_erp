/**
 * The RUN of the doubled-lines repair (`reparoLinhasLegadas.ts` decides; this
 * reads and writes). Driven only by `scripts/reparar-linhas-legadas.ts`.
 *
 * ## The population
 *
 * Every doubled pedido was WRITTEN by the importer after the cutover, which
 * stamps `ultimaModificacao` in µs. So the scan is `ultimaModificacao >= desde`
 * on the declared `pedidos (ultimaModificacao DESC)` index — every channel's
 * recent pedidos, filtered in code by the ownership proof
 * (`provaDeIdentidadeShopee`), then planned from the document alone. A legacy
 * stamp in MILLISECONDS (~1.7e12) sits below any µs cutoff, which is right:
 * such a pedido was not written after the cutover, so it was not doubled.
 *
 * The run is TWO passes: the whole scan is read and planned first, and only
 * then are the plans written. Writing while paging would move each repaired
 * pedido (a newer `ultimaModificacao`) across the cursor of the DESC scan it is
 * paging. The cursor is a DOC SNAPSHOT (`startAfter`), so equal µs stamps are
 * never skipped. A pedido ANOTHER writer moves above the cursor mid-scan is
 * missed by this run; the re-run (the idempotence check) reaches it.
 *
 * ## The write — rule 7, tier 1, in ONE atomic batch
 *
 * The plan is derived from the snapshots pass 1 read — the pedido, and each
 * incidente the plan lists (only an open one of ours is kept) — so every write
 * carries `{ lastUpdateTime }` from its own snapshot, and they go in ONE
 * `WriteBatch`: a concurrent write to any of them (a Shopee delivery, an
 * operator) fails the WHOLE batch `FAILED_PRECONDITION`, nothing lands, and the
 * pedido is reported `conflito` for the next run. All-or-nothing is what keeps
 * the run re-runnable: a pedido repaired without its incidentes would leave
 * them open for ever, because the re-run finds nothing doubled to re-plan.
 * No transaction, so no entry in the transaction inventory.
 *
 * The pedido patch names three fields — `itens`, `itensIds`,
 * `ultimaModificacao` — and `update()` masks at the top-level key, so nothing
 * else on the pedido is touched. Bumping `ultimaModificacao` is what makes an
 * editor holding the OLD lines see a conflict instead of writing the copy back.
 * An incidente gets `resolucao` + `ultimaModificacao` only, the shape Mercado
 * Livre's importer uses to close its own incidente.
 */
import type {
  DocumentData,
  DocumentSnapshot,
  Firestore,
  Query,
  QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { TIPO_RESOLUCAO } from '@delfrance/schemas';
import { incidenteCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import { ZodError } from 'zod';

import { ehIncidenteDeLinhaSemProdutoAberto } from './incidentesProduto';
import {
  MOTIVOS_SEM_REPARO,
  planejarReparoLinhasLegadas,
  type MotivoSemReparo,
  type ParReparado,
  type PlanoReparo,
} from './reparoLinhasLegadas';
import { provaDeIdentidadeShopee } from './reservaTravadaMapping';

export const PAGINA_REPARO = 200;

/** The `comentarios` of a closed incidente — what the operator reads in the Incidentes tab. */
export const COMENTARIO_INCIDENTE_FECHADO =
  'Encerrado automaticamente pelo reparo das linhas duplicadas da Shopee ' +
  '(reparar:linhas-legadas): a linha está vinculada a um produto.';

/**
 * `invalido`: the repaired lines failed the pedido schema, so nothing was written
 * (one odd document must not abort the repair of the others).
 */
export type DesfechoReparo = 'dry-run' | 'reparado' | 'conflito' | 'invalido';

export type EventoReparo =
  | {
      readonly kind: 'reparo';
      readonly pedidoId: string;
      readonly orderSn: string;
      readonly integracaoId: string;
      readonly estado: string | null;
      /**
       * The stored Shopee `order_status` (`marketplace.status`), verbatim. A
       * `READY_TO_SHIP`/`PROCESSED` pedido is not shipped yet, so its doubled
       * lines can still reach a picker: the operator checks those first.
       */
      readonly statusShopee: string | null;
      readonly pares: readonly ParReparado[];
      readonly ordensARevisar: readonly number[];
      /**
       * Whether the stock sync had reconstructed a snapshot — i.e. whether this
       * repair will make it GIVE BACK the copies' units.
       */
      readonly devolveEstoque: boolean;
      /**
       * The open "não vinculado" incidentes closed with the pedido (dry run:
       * that would be). Ids only.
       */
      readonly incidentes: readonly string[];
      readonly desfecho: DesfechoReparo;
    }
  | {
      readonly kind: 'sem-reparo';
      readonly pedidoId: string;
      readonly orderSn: string;
      readonly integracaoId: string;
      readonly motivo: Exclude<MotivoSemReparo, 'sem-duplicata'>;
      readonly ordens: readonly number[];
    }
  | { readonly kind: 'inexistente'; readonly pedidoId: string }
  | { readonly kind: 'pagina'; readonly numero: number; readonly lidos: number };

export interface ResumoReparo {
  readonly paginas: number;
  readonly lidos: number;
  /** Pedidos that passed the Shopee ownership proof. */
  readonly shopee: number;
  /** Dry run: would be repaired. Apply: were repaired. */
  readonly reparados: number;
  readonly conflitos: number;
  /** The repaired lines failed the pedido schema; nothing written. */
  readonly invalidos: number;
  readonly inexistentes: number;
  /** Pairs repaired (or that would be). */
  readonly pares: number;
  /** False "não vinculado" incidentes closed (or that would be). */
  readonly incidentes: number;
  readonly porMotivo: Readonly<Record<MotivoSemReparo, number>>;
}

export interface OpcoesReparo {
  readonly apply: boolean;
  /** µs since epoch — the scan's lower bound. */
  readonly desdeUs: number;
  /** µs since epoch — stamped as `ultimaModificacao` on every repaired pedido. */
  readonly nowUs: number;
  /** `null` scans; otherwise reads exactly these ids. */
  readonly pedidoIds: readonly string[] | null;
  readonly aoEvento: (evento: EventoReparo) => void;
  readonly tamanhoPagina?: number;
}

function statusShopeeDe(raw: Record<string, unknown>): string | null {
  const marketplace = raw.marketplace;
  if (marketplace === null || typeof marketplace !== 'object') return null;
  const status = (marketplace as Record<string, unknown>).status;
  return typeof status === 'string' && status.length > 0 ? status : null;
}

interface AlvoReparo {
  readonly snap: DocumentSnapshot;
  readonly raw: Record<string, unknown>;
  readonly plano: Extract<PlanoReparo, { acao: 'reparar' }>;
  readonly base: { pedidoId: string; orderSn: string; integracaoId: string };
  /** The plan's incidentes that exist and are still open ones of ours, as read. */
  readonly incidentes: readonly { readonly id: string; readonly snap: DocumentSnapshot }[];
}

export async function executarReparoLinhasLegadas(
  db: Firestore,
  opcoes: OpcoesReparo,
): Promise<ResumoReparo> {
  let paginas = 0;
  let lidos = 0;
  let shopee = 0;
  let reparados = 0;
  let conflitos = 0;
  let invalidos = 0;
  let inexistentes = 0;
  let pares = 0;
  let incidentesFechados = 0;
  const porMotivo = Object.fromEntries(MOTIVOS_SEM_REPARO.map((m) => [m, 0])) as Record<
    MotivoSemReparo,
    number
  >;

  const aReparar: AlvoReparo[] = [];

  // Pass 1 — read and plan. Writes nothing.
  const planejar = async (pedidoId: string, snap: DocumentSnapshot): Promise<void> => {
    lidos += 1;
    const raw = snap.data() as Record<string, unknown>;
    const prova = provaDeIdentidadeShopee(pedidoId, raw);
    if (prova === null) return;
    shopee += 1;

    const plano = planejarReparoLinhasLegadas(prova.orderSn, raw);
    const base = { pedidoId, orderSn: prova.orderSn, integracaoId: prova.contaId };
    if (plano.acao === 'nada') {
      porMotivo[plano.motivo] += 1;
      if (plano.motivo !== 'sem-duplicata') {
        opcoes.aoEvento({
          kind: 'sem-reparo',
          ...base,
          motivo: plano.motivo,
          ordens: plano.ordens,
        });
      }
      return;
    }
    const incidentes: { id: string; snap: DocumentSnapshot }[] = [];
    for (const id of plano.incidentes) {
      const incidente = await incidenteCollection.docRef(db, { pedidoId }, id).get();
      if (incidente.exists && ehIncidenteDeLinhaSemProdutoAberto(incidente.data())) {
        incidentes.push({ id, snap: incidente });
      }
    }
    aReparar.push({ snap, raw, plano, base, incidentes });
  };

  const escrever = async ({ snap, raw, plano, base, incidentes }: AlvoReparo): Promise<void> => {
    let desfecho: DesfechoReparo = 'dry-run';
    try {
      // Parsed in BOTH modes, so a dry run already reports what apply would refuse.
      const patch = pedidoCollection.parseMerge({
        itens: plano.itens,
        itensIds: plano.itensIds,
        ultimaModificacao: opcoes.nowUs,
      });
      const fechamento = incidenteCollection.parseMerge({
        resolucao: {
          data: opcoes.nowUs,
          valor: 0,
          tipo: TIPO_RESOLUCAO.outro,
          comentarios: COMENTARIO_INCIDENTE_FECHADO,
        },
        ultimaModificacao: opcoes.nowUs,
      });
      if (opcoes.apply) {
        // ONE batch: all of it lands or none of it does (see the header).
        const lote = db.batch();
        lote.update(pedidoCollection.docRef(db, {}, base.pedidoId), patch as DocumentData, {
          lastUpdateTime: snap.updateTime,
        });
        for (const incidente of incidentes) {
          lote.update(
            incidenteCollection.docRef(db, { pedidoId: base.pedidoId }, incidente.id),
            fechamento as DocumentData,
            { lastUpdateTime: incidente.snap.updateTime },
          );
        }
        await lote.commit();
        desfecho = 'reparado';
      }
    } catch (err) {
      if (err instanceof ZodError) desfecho = 'invalido';
      else if (isFailedPrecondition(err) || isNotFound(err)) desfecho = 'conflito';
      else throw err;
    }
    if (desfecho === 'conflito') conflitos += 1;
    else if (desfecho === 'invalido') invalidos += 1;
    else {
      reparados += 1;
      pares += plano.pares.length;
      incidentesFechados += incidentes.length;
    }
    opcoes.aoEvento({
      kind: 'reparo',
      ...base,
      estado: typeof raw.estado === 'string' ? raw.estado : null,
      statusShopee: statusShopeeDe(raw),
      pares: plano.pares,
      ordensARevisar: plano.ordensARevisar,
      devolveEstoque: raw.estoqueAplicado != null,
      incidentes: incidentes.map((i) => i.id),
      desfecho,
    });
  };

  if (opcoes.pedidoIds !== null) {
    for (const pedidoId of opcoes.pedidoIds) {
      const snap = await pedidoCollection.docRef(db, {}, pedidoId).get();
      if (!snap.exists) {
        inexistentes += 1;
        opcoes.aoEvento({ kind: 'inexistente', pedidoId });
        continue;
      }
      await planejar(pedidoId, snap);
    }
  } else {
    const tamanho = opcoes.tamanhoPagina ?? PAGINA_REPARO;
    let ultimo: QueryDocumentSnapshot | null = null;
    for (;;) {
      let consulta: Query = pedidoCollection
        .ref(db, {})
        .where('ultimaModificacao', '>=', opcoes.desdeUs)
        .orderBy('ultimaModificacao', 'desc')
        .limit(tamanho);
      if (ultimo !== null) consulta = consulta.startAfter(ultimo);
      const pagina = await consulta.get();
      paginas += 1;
      opcoes.aoEvento({ kind: 'pagina', numero: paginas, lidos: pagina.docs.length });
      for (const doc of pagina.docs) await planejar(doc.id, doc);
      if (pagina.docs.length < tamanho) break;
      ultimo = pagina.docs[pagina.docs.length - 1]!;
    }
  }

  // Pass 2 — only after the whole scan was read (see the header).
  for (const alvo of aReparar) await escrever(alvo);

  return {
    paginas,
    lidos,
    shopee,
    reparados,
    conflitos,
    invalidos,
    inexistentes,
    pares,
    incidentes: incidentesFechados,
    porMotivo,
  };
}
