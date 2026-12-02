import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
  type UpdateGuardado,
} from '../runner';
import { CAMPOS_PLANO, planejarPedido, type Aviso, type Contagem } from './transform';

/**
 * One-time cleanup: re-key legacy `pedido.itens` (and the inner maps of
 * `itensDevolvidos`) from `produtos/<id>` paths to bare produto ids, and give
 * every legacy item the `produtoUid` the app writes on it. The decision and the
 * WHY live in `transform.ts`; the runbook is `pedido-itens-chaves.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves \
 *     --project <id> --report-only   # census: how many pedidos, of which kind
 *   pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves \
 *     --project <id>                 # dry-run: logs every intended change
 *   pnpm --filter @delfrance/migrations migrate:pedido-itens-chaves \
 *     --project <id> --apply         # write
 *
 * Idempotent: a re-run plans nothing for a pedido it already fixed.
 *
 * ---- Cost: one key-ordered walk of `pedidos`, riding the DECLARED key index
 * `pedidos(__name__ ASC)` (#1895, listed in `key-walks.json`) — Enterprise has
 * no implicit one, and without it every page re-scans the collection. The walk
 * is PROJECTED to {@link CAMPOS_PLANO}: no query can ask "has an item without a
 * produtoUid", so the test runs in code on each page.
 *
 * ---- Writes: each changed pedido is ONE guarded `update` of the whole
 * `itens` / `itensDevolvidos` field (root `CLAUDE.md` rule 7 tier 1 — the patch
 * is derived from this snapshot, so it asserts the snapshot's `updateTime`). A
 * field `update` REPLACES the map, which is what removes the old path keys; a
 * merge would keep them beside the new ones. {@link LIMITE_ESCRITAS} run at a
 * time per page.
 *
 * ⚠️ Every write fires `onPedidoChanged` and the stock sync (`itens` is in
 * `CAMPOS_OBSERVADOS`) when the functions are deployed. Run it BEFORE the
 * functions deploy — see the runbook.
 */

const PAGE_SIZE = 300;

/** Guarded writes in flight per page — see `tools/migrations/README.md` § Concurrency. */
const LIMITE_ESCRITAS = 16;

/** Page `pedidos` by document key, fetching only {@link CAMPOS_PLANO}. */
async function* paginasDePedidos(ctx: MigrationContext): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collection('pedidos')
      .select(...CAMPOS_PLANO)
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

function somar(total: Contagem, parcela: Contagem): void {
  total.chavesNormalizadas += parcela.chavesNormalizadas;
  total.chavesColapsadas += parcela.chavesColapsadas;
  total.produtoUidPreenchidos += parcela.produtoUidPreenchidos;
  total.produtoUidNormalizados += parcela.produtoUidNormalizados;
}

/**
 * One page's JSONL line, in WALK order: the page is planned first, its writes
 * run concurrently, and only then is it logged.
 */
type Registro =
  | { tipo: 'aviso'; path: string; aviso: Aviso }
  | {
      tipo: 'escrita';
      path: string;
      campos: Array<{ campo: string; de: unknown; para: unknown }>;
      item: number;
    };

/** Exported for `migrate.test.ts`; the entrypoint guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  let docsScanned = 0;
  let docsChanged = 0;
  let pedidosComPatch = 0;
  let pedidosComChavePath = 0;
  let conflitos = 0;
  let avisos = 0;
  const total: Contagem = {
    chavesNormalizadas: 0,
    chavesColapsadas: 0,
    produtoUidPreenchidos: 0,
    produtoUidNormalizados: 0,
  };

  for await (const docs of paginasDePedidos(ctx)) {
    const registros: Registro[] = [];
    const itens: UpdateGuardado[] = [];

    for (const doc of docs) {
      docsScanned += 1;
      const data = doc.data();
      const plano = planejarPedido(data);
      somar(total, plano.contagem);
      avisos += plano.avisos.length;
      if (plano.contagem.chavesNormalizadas > 0) pedidosComChavePath += 1;
      for (const aviso of plano.avisos)
        registros.push({ tipo: 'aviso', path: doc.ref.path, aviso });

      const campos = Object.entries(plano.patch).map(([campo, para]) => ({
        campo,
        de: data[campo],
        para,
      }));
      if (campos.length === 0) continue;
      pedidosComPatch += 1;
      if (ctx.reportOnly) continue;

      registros.push({ tipo: 'escrita', path: doc.ref.path, campos, item: itens.length });
      itens.push({ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime });
    }

    if (ctx.reportOnly) continue;

    const { resultados, primeiraFalha } = await ctx.writer.updateGuardedMany(
      itens,
      LIMITE_ESCRITAS,
    );

    // Log the page in walk order BEFORE surfacing a fault, so the JSONL records
    // every write that did land. A write that faulted or never started is not
    // logged as a change — the pass is idempotent, a re-run re-reads it.
    for (const r of registros) {
      if (r.tipo === 'aviso') {
        ctx.sink.skip(r.path, r.aviso.campo, r.aviso.valor, r.aviso.motivo);
        continue;
      }
      const resultado = resultados[r.item];
      if (resultado?.status !== 'fulfilled') continue;
      if (!resultado.value) {
        conflitos += 1;
        ctx.sink.skip(
          r.path,
          r.campos.map((c) => c.campo).join(','),
          null,
          'documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito',
        );
        continue;
      }
      for (const c of r.campos) ctx.sink.change(r.path, c.campo, c.de, c.para);
      docsChanged += 1;
    }

    if (primeiraFalha) throw primeiraFalha.reason;
  }

  // eslint-disable-next-line no-console -- operator-facing run summary
  console.log(
    [
      `[pedido-itens-chaves] ${docsScanned} pedido(s) lidos; ${pedidosComPatch} precisam de escrita` +
        ` (${pedidosComChavePath} com chave produtos/<id>).`,
      `  chaves normalizadas:        ${total.chavesNormalizadas}`,
      `  chaves colapsadas (concat): ${total.chavesColapsadas}`,
      `  produtoUid preenchidos:     ${total.produtoUidPreenchidos}`,
      `  produtoUid normalizados:    ${total.produtoUidNormalizados}`,
      `  avisos (não alterados):     ${avisos}${ctx.reportOnly ? '' : ' — procure "skip" no JSONL'}`,
      ...(conflitos > 0
        ? [
            `  ⚠️ ${conflitos} pedido(s) alterados por outro escritor entre a leitura e a escrita —` +
              ' NADA foi sobrescrito. Rode de novo: o passe é idempotente.',
          ]
        : []),
    ].join('\n'),
  );

  return { docsScanned, docsChanged };
}

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test (`runner.ts`).
if (isMainModule(import.meta.url)) {
  runMigration('pedido-itens-chaves', run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
