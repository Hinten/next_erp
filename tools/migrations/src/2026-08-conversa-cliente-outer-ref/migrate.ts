import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { ORIGEM_CONVERSA } from '@delfrance/schemas';
import { Andamento, caminharEscrevendo, type PaginaPlanejada } from '../caminhada';
import {
  type MigrationContext,
  type MigrationSummary,
  type UpdateGuardado,
  escritasDe,
  isMainModule,
  runMigration,
} from '../runner';
import {
  CAMPOS_CLIENTE,
  CAMPOS_CONVERSA,
  type ClienteRow,
  type ClientesPorUsuario,
  indexarClientesPorUsuario,
  planConversaClienteRef,
} from './transform';

/**
 * Backfill `chat/{id}.clienteOuterRef` from `usarioOuterRef`, so the inbox's
 * Cliente filter can be a single equality on one field. See `transform.ts` for
 * the mapping and for why an unmapped conversa is reported rather than guessed.
 *
 *   pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref \
 *     --project <project-id> --report-only  # pre-flight: counts every verdict
 *   pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref \
 *     --project <project-id>            # dry-run: logs every doc it would touch
 *   pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref \
 *     --project <project-id> --apply [--escritas 96]   # write
 *
 * Run `--report-only` FIRST. A dry-run enumerates documents; the numbers that
 * decide whether this is ready are how many land on `sem-cliente` and `ambiguo`,
 * because those need a human BEFORE an `--apply` run rather than after it. An
 * `ambiguo` count above zero means duplicated cliente identities exist in the
 * corpus, which is its own decision (#1067) and not this pass's to make.
 *
 * ---- ⚠️ WHEN. Inside the cutover window (root `CLAUDE.md` rule 8 / ADR 0013),
 * and **after** the legacy data import — the corpus has to be there to map. It
 * must also land **before** the `chat(clienteOuterRef, ultima_modificacao)`
 * index is relied on by `apps/web` (#1160), or the first operator to filter by
 * a customer sees a correct-looking but half-empty list. Running early is not
 * harmful — the pass is idempotent — it is simply not finished, because the
 * legacy app keeps writing the source project until the window switches it off.
 *
 * ---- ⚠️ This writes DATA ONLY, and only where the field is ABSENT. It never
 * overwrites a `clienteOuterRef` a live writer already set. Readers keep their
 * `usarioOuterRef` fallback (`useClienteLink`) exactly as it is: `sem-cliente`
 * and `ambiguo` conversas will still have no cliente ref after this runs, and
 * that fallback is what keeps them usable.
 *
 * ---- Cost, honestly: ONE root-collection scan of `clientes` to build the uid
 * index, then ONE root-collection scan of `chat`. Firestore Enterprise bills
 * DATA SCANNED, so the index is built once in memory rather than issuing a
 * `where('userCliente','in',…)` per conversa — that would be one query per
 * document and would need the `clientes(userCliente ASC)` index hit N times.
 * Both scans are paged by document key and ride the DECLARED key indexes
 * `clientes(__name__ ASC)` and `chat(__name__ ASC)` (#1895, listed in
 * `key-walks.json`). Enterprise has no implicit key index: without one every
 * page re-scans the whole collection (staging, #1895: 1,665 index rows read per
 * page of 300 on `pedidos`). Those key indexes are the ONLY ones this needs. A
 * `where` could not narrow the `chat` scan either: the documents that need
 * changing are the ones where a field is MISSING, and Firestore cannot query
 * for the absence of a field.
 *
 * Both walks are PROJECTED to the fields this pass reads (`CAMPOS_CLIENTE`,
 * {@link CAMPOS_CHAT}). A conversa carries `mensagensId` / `mensagensIdMap`,
 * which grow with the thread, so a whole-document page can be far larger than
 * the three scalars the decision needs. A projection does not change which index
 * serves the walk, and a projected snapshot still carries `updateTime` (the
 * Document proto always has `update_time`), which is what the tier-1 write below
 * asserts.
 *
 * ---- Wall time, inside the freeze: the writes, not the reads. Each `resolvido`
 * conversa is one guarded RPC (it cannot be batched — see `updateGuarded`). The
 * first version wrote them 16 at a time per page and read the next page only
 * after: on the production copy (2026-12, from a laptop) 1,580 writes took
 * 3 min 55 s. The walk now goes through `caminharEscrevendo`
 * (`../caminhada.ts`): the next page is read while this one's writes run, and
 * ONE pool of `--escritas` guarded writes (default 96) serves every page. The
 * JSONL is unchanged line for line: each page is logged in walk order once its
 * writes settled.
 */

const PAGE_SIZE = 300;

/**
 * What the `chat` walk fetches: the decision's fields plus `origem`, which this
 * module reads to route WhatsApp to its own pass. Nothing else leaves the server.
 */
export const CAMPOS_CHAT = ['origem', ...CAMPOS_CONVERSA] as const;

/** Page a root collection by document key, fetching only `campos`. */
async function* pagesByDocId(
  ctx: MigrationContext,
  colecao: string,
  campos: readonly string[],
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collection(colecao)
      .select(...campos)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/**
 * Read every `clientes` doc once and index it by the uid its `userCliente`
 * names. Built up front because the alternative — a lookup per conversa — turns
 * one scan into N queries against a collection this pass reads in full anyway.
 */
async function carregarIndice(ctx: MigrationContext): Promise<{
  indice: ClientesPorUsuario;
  clientesLidos: number;
}> {
  const rows: ClienteRow[] = [];
  for await (const docs of pagesByDocId(ctx, 'clientes', CAMPOS_CLIENTE)) {
    for (const doc of docs) rows.push({ id: doc.id, userCliente: doc.data().userCliente });
  }
  return { indice: indexarClientesPorUsuario(rows), clientesLidos: rows.length };
}

/**
 * `--report-only`: classify every conversa and print counts, writing nothing.
 * This answers what a dry-run cannot — how much of the corpus is mappable at
 * all, and whether any `ambiguo` exists, which is the one verdict that has to be
 * resolved by a human before `--apply`.
 */
async function runReport(ctx: MigrationContext): Promise<MigrationSummary> {
  const { indice, clientesLidos } = await carregarIndice(ctx);

  const veredito = new Map<string, number>();
  const motivos = new Map<string, number>();
  const conta = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);
  const ambiguos: string[] = [];
  let docsScanned = 0;

  for await (const docs of pagesByDocId(ctx, 'chat', CAMPOS_CHAT)) {
    for (const doc of docs) {
      docsScanned += 1;
      const d = doc.data();
      if (d.origem === ORIGEM_CONVERSA.whatsapp) {
        conta(veredito, 'whatsapp-passe-especifico');
        continue;
      }
      const v = planConversaClienteRef(
        { clienteOuterRef: d.clienteOuterRef, usarioOuterRef: d.usarioOuterRef },
        indice,
      );
      conta(veredito, v.kind);
      if (v.kind === 'ref-invalida') conta(motivos, v.motivo);
      if (v.kind === 'ambiguo' && ambiguos.length < 20) {
        ambiguos.push(`${doc.ref.path} → usuario ${v.usuarioId} → ${v.clienteIds.join(', ')}`);
      }
    }
  }

  const linhas = [
    '[conversa-cliente-outer-ref] REPORT',
    `  clientes indexados: ${clientesLidos} doc(s) → ${indice.size} usuario(s) referenciado(s)`,
    `  chat: ${docsScanned} conversa(s)`,
  ];
  for (const [k, n] of [...veredito.entries()].sort((a, b) => b[1] - a[1])) {
    linhas.push(`    ${k.padEnd(16)} ${String(n).padStart(8)}`);
  }
  for (const [motivo, n] of [...motivos.entries()].sort((a, b) => b[1] - a[1])) {
    linhas.push(`      ref-invalida: ${String(n).padStart(6)}  ${motivo}`);
  }
  if (ambiguos.length > 0) {
    linhas.push('  ⚠️ ambíguos (amostra) — cada um precisa de decisão humana (#1067):');
    for (const a of ambiguos) linhas.push(`      ${a}`);
  }

  // eslint-disable-next-line no-console -- the report IS the deliverable
  console.log(linhas.join('\n'));
  return { docsScanned, docsChanged: 0 };
}

/**
 * One line of a page's JSONL, in WALK order. The page is planned first, its
 * writes run concurrently, and only then is it logged — so the log reads in
 * document order whatever order the writes finished in.
 */
type Registro =
  | { tipo: 'skip'; path: string; campo: string; valor: unknown; motivo: string }
  /** A `resolvido` conversa; `item` indexes the page's `updateGuardedMany` input. */
  | { tipo: 'escrita'; path: string; para: string; item: number };

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.reportOnly) return runReport(ctx);

  const { indice } = await carregarIndice(ctx);

  let docsScanned = 0;
  let docsChanged = 0;
  let semCliente = 0;
  let ambiguos = 0;
  let invalidas = 0;
  let conflitos = 0;

  const andamento = new Andamento({ rotulo: 'conversa-cliente-outer-ref' });
  await caminharEscrevendo(
    pagesByDocId(ctx, 'chat', CAMPOS_CHAT),
    (docs): PaginaPlanejada<UpdateGuardado, boolean> => {
      const registros: Registro[] = [];
      const itens: UpdateGuardado[] = [];

      for (const doc of docs) {
        docsScanned += 1;
        andamento.lidos += 1;
        const d = doc.data();
        if (d.origem === ORIGEM_CONVERSA.whatsapp) {
          registros.push({
            tipo: 'skip',
            path: doc.ref.path,
            campo: 'origem',
            valor: d.origem,
            motivo: 'usar migrate:whatsapp-contato-cliente',
          });
          continue;
        }
        const verdict = planConversaClienteRef(
          { clienteOuterRef: d.clienteOuterRef, usarioOuterRef: d.usarioOuterRef },
          indice,
        );

        switch (verdict.kind) {
          case 'ja-normalizado':
          case 'sem-usuario':
            continue;

          case 'ref-invalida':
            invalidas += 1;
            registros.push({
              tipo: 'skip',
              path: doc.ref.path,
              campo: 'usarioOuterRef',
              valor: verdict.valor,
              motivo: verdict.motivo,
            });
            continue;

          case 'sem-cliente':
            // The contact was never paired with a cliente, or its cliente is gone.
            // A ref built from the uid would point at a doc that does not exist.
            semCliente += 1;
            registros.push({
              tipo: 'skip',
              path: doc.ref.path,
              campo: 'clienteOuterRef',
              valor: verdict.usuarioId,
              motivo: 'nenhum cliente aponta para este usuario',
            });
            continue;

          case 'ambiguo':
            // Duplicated cliente identity. Merging clientes is a human decision
            // (#1067), never a side effect of a backfill.
            ambiguos += 1;
            registros.push({
              tipo: 'skip',
              path: doc.ref.path,
              campo: 'clienteOuterRef',
              valor: verdict.clienteIds,
              motivo: `${verdict.clienteIds.length} clientes apontam para o usuario ${verdict.usuarioId}`,
            });
            continue;

          case 'resolvido':
            // ⚠️ tier 1 (root `CLAUDE.md` rule 7): the patch is DERIVED from this
            // snapshot, so it asserts the snapshot's `updateTime`. A blind update
            // holds `ja-normalizado` only at READ time, and the gap to the write
            // is real — `orderMessageImport.ts` sets `clienteOuterRef` on EXISTING
            // conversas inside its own watermark transaction, deriving the cliente
            // from `pedido.clientePedidoOuterRef` rather than the usuario hop used
            // here. When the two disagree, the loser must be REPORTED, not
            // silently overwritten — and the ML side’s guard cannot see a write
            // made outside its transaction.
            //
            // Running them concurrently changes nothing about that: each item
            // carries its OWN `lastUpdateTime`, and a page never names one
            // conversa twice (the walk is keyed by document id).
            registros.push({
              tipo: 'escrita',
              path: doc.ref.path,
              para: verdict.para,
              item: itens.length,
            });
            itens.push({
              ref: doc.ref,
              data: { clienteOuterRef: verdict.para },
              lastUpdateTime: doc.updateTime,
            });
            continue;
        }
      }

      return {
        escritas: itens,
        // Log the page in walk order once its writes settled — `caminharEscrevendo`
        // rethrows a fault only after every planned page is logged.
        emitir: (resultados) => {
          // Log the page in walk order BEFORE surfacing a fault, so the JSONL records
          // every write that did land. A write that faulted or never started is not
          // logged as a change: whether it landed is unknown, and the pass is
          // idempotent — a re-run re-reads it.
          for (const r of registros) {
            if (r.tipo === 'skip') {
              ctx.sink.skip(r.path, r.campo, r.valor, r.motivo);
              continue;
            }
            const resultado = resultados[r.item];
            if (resultado?.status !== 'fulfilled') continue;
            if (!resultado.value) {
              conflitos += 1;
              andamento.conflitos += 1;
              ctx.sink.skip(
                r.path,
                'clienteOuterRef',
                r.para,
                'documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito',
              );
              continue;
            }
            ctx.sink.change(r.path, 'clienteOuterRef', null, r.para);
            docsChanged += 1;
            andamento.escritos += 1;
          }
        },
      };
    },
    (item: UpdateGuardado) => ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime),
    { escritas: escritasDe(ctx), andamento, medirEscritas: ctx.apply },
  );

  if (conflitos > 0) {
    // eslint-disable-next-line no-console -- operator-facing run summary
    console.log(
      `[conversa-cliente-outer-ref] ${conflitos} conversa(s) alteradas por outro ` +
        `escritor entre a leitura e a escrita — NADA foi sobrescrito. O passe é ` +
        `idempotente: rode de novo e elas serão reavaliadas contra o valor atual.`,
    );
  }

  if (semCliente > 0 || ambiguos > 0 || invalidas > 0) {
    // eslint-disable-next-line no-console -- operator-facing run summary
    console.log(
      `[conversa-cliente-outer-ref] NÃO alteradas: ${semCliente} sem cliente, ${ambiguos} ` +
        `ambíguas, ${invalidas} com usarioOuterRef inválido. Procure "skip" no JSONL, ou rode ` +
        `--report-only para o resumo. As ambíguas indicam identidades de cliente duplicadas ` +
        `(#1067) e precisam de decisão humana; as demais continuam legíveis pela UI, que ainda ` +
        `resolve o cliente pelo usarioOuterRef.`,
    );
  }

  return { docsScanned, docsChanged };
}

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test: EVERY
// module in this package is named `migrate.ts`, so that shape answers "is the
// entrypoint called migrate.ts", not "is the entrypoint me" (`runner.ts:28-33`).
if (isMainModule(import.meta.url)) {
  runMigration('conversa-cliente-outer-ref', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
