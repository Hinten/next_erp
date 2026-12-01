/**
 * Mercado Livre freight backfill (#782, #1888). Enumeration supplies IDs only:
 * apply reconciles current transactional state, and preview reads fresh snapshots.
 * A preview is advisory when accounts or freight configuration change concurrently.
 */
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { INTEGRACAO_TIPO, VINCULO_INT_FRETE_CONTA } from '@delfrance/schemas';
import { intFreteCollection, integracaoCollection } from '@delfrance/data/admin/collections';
import type { DisposicaoIntFrete, PlanoIntFrete } from '@delfrance/data/admin/frete';

import {
  buscarIntFreteDaConta,
  planejarIntFreteDaConta,
  reconciliarIntFreteDaConta,
} from './intFreteSync';

export interface ContaEnumerada {
  readonly id: string;
}

export interface ResultadoBackfillIntFrete {
  contas: number;
  totals: Partial<Record<DisposicaoIntFrete['action'], number>>;
}

export interface OpcoesBackfillIntFrete {
  apply: boolean;
  onConta?: (integracaoId: string, disposicao: DisposicaoIntFrete) => void;
}

/**
 * Enumerate EVERY ML account id in one unordered, refs-only read (#60).
 *
 * No `orderBy` on purpose: Firestore drops a document whose ordered field is
 * ABSENT, and this pass runs on the imported legacy corpus (rule 8), where the
 * write-side `nome: z.string().min(1)` proves nothing. The former
 * `orderBy('nome')` pages silently skipped a nome-less conta, so it never reached
 * the `incompleto` list Phase 2b tells the operator to inspect, and a legacy
 * int_frete it already had was never reconciled.
 *
 * Cost (rule 1): a bare `tipo` equality may not be served by the sparse
 * `(tipo, …)` composites, so the worst case is a scan of the top-level
 * `integracao` config collection, tens of documents, once per run. `select()`
 * returns refs only; the reconciler re-reads each account anyway. ML accounts are
 * tens at most, so there is no paging.
 */
async function* contasMercadoLivre(db: Firestore): AsyncGenerator<QueryDocumentSnapshot[]> {
  const snap = await integracaoCollection
    .ref(db, {})
    .where('tipo', '==', INTEGRACAO_TIPO.mercadoLivre)
    .select()
    .get();
  if (!snap.empty) yield snap.docs;
}

/** Read-only twin of the reconciler's lookup and pure decision, with no active filter. */
export async function preverIntFreteDaConta(
  db: Firestore,
  integracaoId: string,
): Promise<DisposicaoIntFrete> {
  const contaSnap = await integracaoCollection.docRef(db, {}, integracaoId).get();
  const conta = contaSnap.exists ? (contaSnap.data() as Record<string, unknown>) : null;
  let existente = await buscarIntFreteDaConta(db, integracaoId);
  if (existente == null) {
    const id = `${VINCULO_INT_FRETE_CONTA.mercadoLivre.prefixoDocId}-${integracaoId}`;
    const snap = await intFreteCollection.docRef(db, {}, id).get();
    if (snap.exists) existente = { id, data: snap.data() as Record<string, unknown> };
  }
  return disposicaoDoPlano(planejarIntFreteDaConta(integracaoId, conta, existente));
}

/** Preserve the CLI's disposition labels and field detail in the read-only preview. */
function disposicaoDoPlano(plano: PlanoIntFrete): DisposicaoIntFrete {
  switch (plano.acao) {
    case 'criar':
      return {
        action: 'criado',
        ...(plano.id == null ? {} : { intFreteId: plano.id }),
        campos: Object.keys(plano.campos),
      };
    case 'atualizar':
      return { action: 'atualizado', intFreteId: plano.id, campos: Object.keys(plano.patch) };
    case 'desativar':
      return { action: 'desativado', intFreteId: plano.id, campos: ['ativo'] };
    case 'inalterado':
      return { action: 'inalterado', intFreteId: plano.id };
    case 'incompleto':
      return { action: 'incompleto', faltando: plano.faltando };
    case 'nao-encontrado':
      return { action: 'nao-encontrado' };
  }
}

/**
 * Process each encountered ID once, even if an injected enumeration repeats it.
 * Page snapshots never supply mirrored fields or a clock to either execution mode.
 */
export async function backfillIntFrete(
  db: Firestore,
  opts: OpcoesBackfillIntFrete,
  pages: AsyncIterable<readonly ContaEnumerada[]> = contasMercadoLivre(db),
): Promise<ResultadoBackfillIntFrete> {
  const vistos = new Set<string>();
  const totals: ResultadoBackfillIntFrete['totals'] = {};
  for await (const docs of pages) {
    for (const doc of docs) {
      if (vistos.has(doc.id)) continue;
      vistos.add(doc.id);
      const disposicao = opts.apply
        ? await reconciliarIntFreteDaConta(db, doc.id)
        : await preverIntFreteDaConta(db, doc.id);
      totals[disposicao.action] = (totals[disposicao.action] ?? 0) + 1;
      opts.onConta?.(doc.id, disposicao);
    }
  }
  return { contas: vistos.size, totals };
}
