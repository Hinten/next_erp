import {
  FieldPath,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';

import type { CartaCorrecao } from '@delfrance/schemas';

import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  auditarSequencias,
  classificarCaminho,
  COLECAO_LEGADA,
  converterCce,
  planejarEscrita,
  type Caminho,
  type EntradaAuditoria,
} from './transform';

/**
 * Import the legacy Flutter CC-es (`pedidos/{p}/nfev4/{n}/cce`) into the
 * `cartacorrecao` subcollection the port reads (#1681). Idempotent, dry-run by
 * default. Runbook: `tools/migrations/cce-cartacorrecao.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id> --report-only
 *   pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id>
 *   pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id> --apply
 *
 * ⚠️ **No lost-update guard, deliberately (rule 7, tier 0).** Each target is
 * `…/cartacorrecao/{legacy id}` — a deterministic id taken from the source,
 * which only this pass writes: the new app creates its CC-es with `add()`
 * (auto-ids), and its only in-place writer, the 136 re-check, touches
 * `aguardandoVinculo` records, which this pass never writes. So a whole-document
 * `set` of the recomputed record is the whole write, and a re-run converges.
 *
 * ⚠️ **The legacy `cce` documents are left in place.** Nothing reads them after
 * this pass, an NF-e delete removes them with the rest of its subtree, and a
 * delete here would be the one irreversible step of the run.
 */

/** The documents carry two XMLs each — a small page keeps the process's memory flat. */
const PAGE_SIZE = 100;

/** Pages by document key — a stable cursor and bounded memory. */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot<DocumentData>[]> {
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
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

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

function conta(mapa: Map<string, number>, chave: string): void {
  mapa.set(chave, (mapa.get(chave) ?? 0) + 1);
}

function linhas(mapa: Map<string, number>): string[] {
  return [...mapa.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([chave, n]) => `    ${chave.padEnd(28)} ${String(n).padStart(8)}`);
}

/**
 * The walk. Every refused document, every warning and every flagged NF-e is a
 * JSONL `skip` line in ALL modes — they are what a human must read before
 * `--apply`. `--report-only` differs from a dry-run only in never reading the
 * targets, so it reports what WOULD be written without saying whether the
 * target already holds it.
 */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const veredito = new Map<string, number>();
  const avisos = new Map<string, number>();
  const auditoria: EntradaAuditoria[] = [];
  let docsScanned = 0;
  let docsChanged = 0;

  for await (const docs of pagesByDocId(ctx.db.collectionGroup(COLECAO_LEGADA))) {
    const convertidos: Array<{
      caminho: Extract<Caminho, { dentro: true }>;
      registro: CartaCorrecao;
    }> = [];

    for (const doc of docs) {
      docsScanned += 1;
      const caminho = classificarCaminho(doc.ref.path);
      if (!caminho.dentro) {
        conta(veredito, 'fora-do-escopo');
        ctx.sink.skip(doc.ref.path, 'caminho', null, 'fora-do-escopo');
        continue;
      }

      const conversao = converterCce(doc.data(), doc.createTime.toMillis());
      if (!conversao.ok) {
        conta(veredito, conversao.motivo);
        ctx.sink.skip(doc.ref.path, 'cce', null, conversao.motivo);
        auditoria.push({
          nfe: caminho.nfe,
          tipo: 'recusada',
          nSeqEvento: conversao.nSeqEvento,
          podeOcupar: conversao.podeOcupar,
        });
        continue;
      }

      auditoria.push({ nfe: caminho.nfe, tipo: 'importada', registro: conversao.registro });
      conta(veredito, `convertida (${conversao.papel})`);
      for (const aviso of conversao.avisos) {
        conta(avisos, aviso);
        ctx.sink.skip(caminho.destino, 'aviso', null, aviso);
      }
      convertidos.push({ caminho, registro: conversao.registro });
    }

    if (ctx.reportOnly || convertidos.length === 0) continue;

    // One round trip per page for the targets — point reads, no second walk.
    const refs = convertidos.map((c) => ctx.db.doc(c.caminho.destino));
    const alvos = await ctx.db.getAll(...refs);
    for (const [i, { caminho, registro }] of convertidos.entries()) {
      const alvo = alvos[i];
      const ref = refs[i];
      if (alvo === undefined || ref === undefined) {
        throw new Error(`getAll returned ${alvos.length} snapshots for ${refs.length} refs`);
      }
      const armazenado = alvo.exists ? alvo.data() : undefined;
      const escrita = planejarEscrita(armazenado, registro);
      conta(veredito, escrita);
      if (escrita === 'ja-igual') continue;

      // `from` is the PREVIOUS record — on a `regravar` it is the only copy of
      // what an earlier run wrote, and the write is a whole-document `set`.
      ctx.sink.change(caminho.destino, `cartacorrecao (${escrita})`, armazenado ?? null, registro);
      await ctx.writer.set(ref, registro);
      docsChanged += 1;
    }
  }

  const sinalizadas = auditarSequencias(auditoria);
  const porMotivo = new Map<string, number>();
  for (const r of sinalizadas) {
    for (const m of r.motivos) conta(porMotivo, m);
    ctx.sink.skip(
      r.nfe,
      'nSeqEvento',
      { proxima: r.proxima, invisiveis: r.invisiveis },
      r.motivos.join(','),
    );
  }
  const nfes = new Set(auditoria.map((e) => e.nfe)).size;

  log(
    [
      `[cce-cartacorrecao] ${docsScanned} legacy CC-e documents, on ${nfes} NF-e`,
      ...linhas(veredito),
      ...(avisos.size > 0 ? ['  warnings on records that ARE written:', ...linhas(avisos)] : []),
    ].join('\n'),
  );
  if (sinalizadas.length > 0) {
    // ⚠️ Read these before --apply. `invisivel`: a CC-e this pass refused may
    // hold the sequence the app will send next — its first CC-e there may answer
    // 573, which the app resolves with one consSit (#1676). `esgotada`: the NF-e
    // is past SEFAZ's 20 CC-es, and the app refuses any new one.
    log(
      [
        `[cce-cartacorrecao] ⚠️ ${sinalizadas.length} NF-e whose next CC-e may not go ` +
          'through cleanly. Named in the JSONL (field "nSeqEvento"):',
        ...linhas(porMotivo),
      ].join('\n'),
    );
  }
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('cce-cartacorrecao', run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
