/**
 * The DAILY backstop of the expired-link check (owner decision, 2026-12-17): every
 * pedido still `aguardandoConfirmacaoDePagamento` whose Mercado Pago links all
 * lapsed unpaid is released to `pagamentoNaoRealizado` — the pedidos no scheduled
 * task covers: links created before this shipped, a task whose enqueue failed or
 * whose retries ran out, a valve that was `desligado` when the task fired. Old
 * pedidos are in scope on purpose (the owner's call): a legacy link with no date
 * counts as lapsed (`expiracao.ts`).
 *
 * Per page of candidates (`ehSaida == true`, that estado, by document id):
 *  1. read the pedido's links — none ⇒ not ours (most marketplace pedidos stop here);
 *  2. a CHEAP pre-filter: the pure decision with no pagamentos, no channel and no
 *     NF-e — a pedido whose link is still payable, or whose devolução credit
 *     already settles it, never opens a transaction;
 *  3. only a `liberar` runs `liberarPedidoComLinksExpirados`, which re-reads and
 *     re-decides EVERYTHING inside its transaction (pagamentos, channel, NF-e), so
 *     the pre-filter can only cost a wasted transaction, never a wrong release.
 *
 * Per-pedido failures are isolated and reported; a page cap bounds one run and is
 * logged as `truncado` (the next day resumes from the start — releases shrink the
 * set, so a truncated run is never stuck on the same page).
 *
 * ⚠️ The query is ordered by document id, never by `timestamp`: an `orderBy` on a
 * field drops every document that lacks it, and the oldest legacy pedidos are the
 * ones most likely to. It needs the declared composite
 * `pedidos (ehSaida ASC, estado ASC, __name__ ASC)` — Enterprise creates none
 * (root CLAUDE.md rule 1), pinned by `sweepLinksExpirados.test.ts`.
 */
import {
  FieldPath,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { linkPgtoMercadoPagoCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import { ESTADO_PEDIDO } from '@delfrance/schemas';

import { decidirLiberacaoPorLinksExpirados } from './expiracao';
import { liberarPedidoComLinksExpirados, type ResultadoLiberacao } from './linkStore';

export const PAGINA_SWEEP_LINKS_EXPIRADOS = 200;
/** 50 pages × 200 = 10,000 candidates per run, far above the live backlog. */
export const MAX_PAGINAS_SWEEP_LINKS_EXPIRADOS = 50;

/**
 * At most this many released pedidos are NAMED per run (`liberacoes`); the counts
 * in `veredictos` stay complete. The list rides one log entry, and Cloud Logging
 * caps an entry at 256 KB — 1,000 `{ pedidoId, numero }` pairs are ~50 KB.
 */
export const MAX_LIBERACOES_NOMEADAS = 1000;

/** One pedido the run released — or, in `simulacao`, would have released. */
export interface LiberacaoNomeada {
  pedidoId: string;
  /** The operator-facing number (`VEN-000042`), read from the candidate page; null when absent. */
  numero: string | null;
}

export interface ResultadoSweepLinksExpirados {
  examinados: number;
  /** Counts per verdict: `semLinks`, `aguardar`, `liberado`, `simulado`, `manter:<motivo>`, … */
  veredictos: Record<string, number>;
  /**
   * WHICH pedidos the counts `liberado` / `simulado` are — capped at
   * {@link MAX_LIBERACOES_NOMEADAS}. `simulacao` exists so a human can review the
   * releases before turning the valve to `ativo` (functions/DEPLOY.md § Expired
   * payment links, step 4), and counts alone name nobody: the first production run
   * (2026-12-19) reported `simulado: 167` and no way to tell which 167 — some of
   * them may be legacy-link pedidos whose payment only "Sincronizar com Mercado
   * Pago" would find.
   */
  liberacoes: LiberacaoNomeada[];
  truncado: boolean;
  erros: Array<{ pedidoId: string; message: string }>;
}

function contar(veredictos: Record<string, number>, chave: string): void {
  veredictos[chave] = (veredictos[chave] ?? 0) + 1;
}

/** The verdict keys {@link chaveDe} gives a release, real or simulated. */
function ehLiberacao(chave: string): boolean {
  return chave === 'liberado' || chave === 'simulado';
}

function chaveDe(r: ResultadoLiberacao): string {
  switch (r.kind) {
    case 'liberado':
      return r.simulacao ? 'simulado' : 'liberado';
    case 'manter':
      return `manter:${r.motivo}`;
    case 'aguardar':
    case 'pedidoInexistente':
      return r.kind;
  }
}

/** One candidate: read its links, pre-filter, and release through the transaction. */
async function avaliarCandidato(
  db: Firestore,
  doc: QueryDocumentSnapshot,
  i: { agoraMs: number; modo: 'simulacao' | 'ativo' },
): Promise<string> {
  const links = await linkPgtoMercadoPagoCollection.ref(db, { pedidoId: doc.id }).get();
  if (links.docs.length === 0) return 'semLinks';

  const ehSaida: unknown = doc.get('ehSaida');
  const previa = decidirLiberacaoPorLinksExpirados({
    estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    pedido: {
      ehSaida: typeof ehSaida === 'boolean' ? ehSaida : null,
      valorCobrado: doc.get('valorCobrado'),
      itensDevolvidos: doc.get('itensDevolvidos'),
    },
    links: links.docs.map((link) => ({ id: link.id, data: link.data() })),
    pagamentos: [],
    canalMarketplace: false,
    pagamentosTravadosPorNFe: false,
    agoraMs: i.agoraMs,
  });
  if (previa.kind === 'aguardar') return 'aguardar';
  if (previa.kind === 'manter') return `manter:${previa.motivo}`;

  return chaveDe(
    await liberarPedidoComLinksExpirados(db, {
      pedidoId: doc.id,
      agoraMs: i.agoraMs,
      modo: i.modo,
    }),
  );
}

export async function sweepLinksExpirados(
  db: Firestore,
  i: { agoraMs: number; modo: 'simulacao' | 'ativo'; maxPaginas?: number },
): Promise<ResultadoSweepLinksExpirados> {
  const maxPaginas = i.maxPaginas ?? MAX_PAGINAS_SWEEP_LINKS_EXPIRADOS;
  const veredictos: Record<string, number> = {};
  const liberacoes: LiberacaoNomeada[] = [];
  const erros: ResultadoSweepLinksExpirados['erros'] = [];
  let examinados = 0;
  let ultimo: QueryDocumentSnapshot | null = null;

  for (let pagina = 0; pagina < maxPaginas; pagina += 1) {
    let consulta: Query = pedidoCollection
      .ref(db, {})
      .where('ehSaida', '==', true)
      .where('estado', '==', ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento)
      .orderBy(FieldPath.documentId())
      .limit(PAGINA_SWEEP_LINKS_EXPIRADOS);
    if (ultimo !== null) consulta = consulta.startAfter(ultimo);
    const snap = await consulta.get();

    for (const doc of snap.docs) {
      examinados += 1;
      try {
        const chave = await avaliarCandidato(db, doc, i);
        contar(veredictos, chave);
        if (ehLiberacao(chave) && liberacoes.length < MAX_LIBERACOES_NOMEADAS) {
          const numero: unknown = doc.get('numero');
          liberacoes.push({
            pedidoId: doc.id,
            numero: typeof numero === 'string' ? numero : null,
          });
        }
        // eslint-disable-next-line delfrance/no-error-as-sole-instanceof -- per-item isolation; reported in erros[]
      } catch (err) {
        erros.push({ pedidoId: doc.id, message: err instanceof Error ? err.message : String(err) });
      }
    }

    if (snap.docs.length < PAGINA_SWEEP_LINKS_EXPIRADOS) {
      return { examinados, veredictos, liberacoes, truncado: false, erros };
    }
    ultimo = snap.docs[snap.docs.length - 1] ?? null;
  }
  return { examinados, veredictos, liberacoes, truncado: true, erros };
}
