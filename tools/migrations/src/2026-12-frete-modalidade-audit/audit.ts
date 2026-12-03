import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  FONTES,
  acumular,
  blocosPresentes,
  classificarBloco,
  extrairBloco,
  montarLinhaDoAchado,
  novoResumo,
  pedidoIdDoCaminho,
  type DescricaoDaFonte,
  type ResumoDaFonte,
} from './predicate';

/**
 * AUDIT (read-only, #1165 — folded into #1208, Phase 4): count every stored
 * `FreteDoPedido` block whose `modalidade` is ABSENT (bucket 1) or present but
 * not a valid enum string (bucket 2), in the three places the block is embedded.
 * The why is in `predicate.ts`; the runbook is `frete-modalidade.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:frete-modalidade --project <id>
 *   pnpm --filter @delfrance/migrations audit:frete-modalidade --project <id> --target pedidos
 *
 * `--target` takes any of `pedidos`, `checkout`, `incidentes` (comma-separated);
 * without it all three are walked.
 *
 * ## No `--apply`, by construction
 *
 * The COUNT is the deliverable. If it is non-zero, the follow-up is a separate
 * one-time stamping script — bucket 1 only; bucket 2 needs a human decision per
 * document — and it was deliberately not written up front (#1165). The flag is
 * REJECTED rather than ignored, so nobody can assume it stamped anything. There
 * is no write path in this file at all — no `writer`, no `set`, no `update`.
 *
 * ## Three key walks, three declared key indexes
 *
 * Firestore cannot filter on a missing map key server-side, so each source is a
 * plain `orderBy(documentId())` scan with the test done in memory, riding a
 * DECLARED key index (#1895, `key-walks.json`): `pedidos(__name__ ASC)`
 * (COLLECTION) and `checkout` / `incidentes(__name__ ASC)` (COLLECTION_GROUP).
 * Enterprise has no implicit key index — without one every page re-scans the
 * collection. Each walk is PROJECTED to the one top-level field that holds the
 * block, so only that field crosses the wire.
 */

const PAGE_SIZE = 300;

/** The runner's log name — the JSONL lands at `out/<stamp>-frete-modalidade-dryrun.jsonl`. */
export const NOME_DA_AUDITORIA = 'frete-modalidade';

/**
 * The ONE top-level field each walk fetches. ⚠️ A closed map: a projection that
 * misses the block does not fail, it reads `undefined` and every document lands
 * in `sem-bloco` — a clean zero. `audit.test.ts` drives the walk through a fake
 * that really projects, so that mistake reds a test.
 */
export const PROJECAO: Readonly<Record<DescricaoDaFonte['colecao'], string>> = {
  pedidos: 'freteInicial',
  checkout: 'freteNoMomentoDoCheckout',
  incidentes: 'resolucao',
};

/** Page a query by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function consultaDaFonte(ctx: MigrationContext, f: DescricaoDaFonte): Query {
  // `pedidos` is a root collection; `checkout` and `incidentes` live under every
  // pedido, so they are walked as groups — one walk, not one query per pedido.
  const base: Query =
    f.colecao === 'pedidos'
      ? ctx.db.collection('pedidos')
      : f.colecao === 'checkout'
        ? ctx.db.collectionGroup('checkout')
        : ctx.db.collectionGroup('incidentes');
  return base.select(PROJECAO[f.colecao]);
}

/** The sources `--target` selects; all three without it. Unknown names are refused. */
export function fontesSelecionadas(targets: readonly string[]): readonly DescricaoDaFonte[] {
  if (targets.length === 0) return FONTES;
  const validos = FONTES.map((f) => f.colecao);
  const desconhecidos = targets.filter((t) => !(validos as readonly string[]).includes(t));
  if (desconhecidos.length > 0) {
    throw new MigrationArgError(
      `--target: ${desconhecidos.join(', ')} desconhecido(s). Use ${validos.join(', ')}.`,
    );
  }
  return FONTES.filter((f) => targets.includes(f.colecao));
}

async function auditarFonte(ctx: MigrationContext, f: DescricaoDaFonte): Promise<ResumoDaFonte> {
  const resumo = novoResumo();
  for await (const docs of pagesByDocId(consultaDaFonte(ctx, f))) {
    for (const doc of docs) {
      resumo.docs += 1;
      const caminho = doc.ref.path;
      const pedidoId = pedidoIdDoCaminho(f.colecao, caminho);
      if (pedidoId === null) {
        resumo.foraDoEscopo += 1;
        ctx.sink.skip(caminho, f.fonte, null, 'fora-do-escopo: não é um documento sob pedidos/');
        continue;
      }
      const bloco = extrairBloco(f.fonte, doc.data() as Record<string, unknown>);
      const c = classificarBloco(bloco);
      acumular(resumo, c);
      if (c.classe === 'sem-bloco' || c.classe === 'modalidade-valida') continue;
      // `from` is null and `to` is the row: this script can never write — the
      // shape of the other read-only audits, so `field` greps by bucket.
      ctx.sink.change(
        caminho,
        c.classe,
        null,
        montarLinhaDoAchado(f.fonte, c.classe, pedidoId, bloco),
      );
    }
  }
  return resumo;
}

function imprimirResumo(f: DescricaoDaFonte, r: ResumoDaFonte): void {
  const valores = Object.entries(r.porModalidade)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([m, n]) => `'${m}'=${n}`)
    .join(' ');
  log(
    `[${NOME_DA_AUDITORIA}] ${f.caminho}: ${r.docs} doc(s), ${blocosPresentes(r)} bloco(s) ` +
      `(semBloco=${r.semBloco}${r.foraDoEscopo > 0 ? `, foraDoEscopo=${r.foraDoEscopo}` : ''})`,
  );
  log(
    `[${NOME_DA_AUDITORIA}]   balde 1 — modalidade AUSENTE: ${r.modalidadeAusente} ` +
      "(lê '1' FOB desde o #1164)",
  );
  log(
    `[${NOME_DA_AUDITORIA}]   balde 2 — modalidade INVÁLIDA (null, '', número, fora do enum): ` +
      `${r.modalidadeInvalida}` +
      (f.alimentaNota
        ? " (o parse do bloco FALHA: a NF-e perde o <transp> inteiro e cai em modFrete='9')"
        : ''),
  );
  if (r.blocoNaoMapa > 0) {
    log(`[${NOME_DA_AUDITORIA}]   bloco que não é um mapa: ${r.blocoNaoMapa}`);
  }
  log(`[${NOME_DA_AUDITORIA}]   válidos por valor: ${valores || '—'}`);
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is a read-only AUDIT (#1165), not a migration: it has no --apply path. The count ' +
        'is the deliverable; a non-zero bucket 1 gets its own one-time stamping script, and ' +
        'bucket 2 needs a human decision per document. Read the JSONL under out/.',
    );
  }
  const fontes = fontesSelecionadas(ctx.args.targets);

  let docsScanned = 0;
  let achados = 0;
  for (const f of fontes) {
    const r = await auditarFonte(ctx, f);
    imprimirResumo(f, r);
    docsScanned += r.docs;
    achados += r.modalidadeAusente + r.modalidadeInvalida + r.blocoNaoMapa;
  }

  log(
    `[${NOME_DA_AUDITORIA}] esperado: ZERO nos dois baldes — o campo Dart não é anulável, ` +
      'então qualquer número diferente de zero é o achado. Registre os números no #1208.',
  );
  log(`[${NOME_DA_AUDITORIA}] somente leitura: nenhum documento foi alterado.`);
  return { docsScanned, docsChanged: achados };
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

if (isMainModule(import.meta.url)) {
  await runMigration(NOME_DA_AUDITORIA, run, process.argv.slice(2), { reportOnly: true });
}

export { run };
