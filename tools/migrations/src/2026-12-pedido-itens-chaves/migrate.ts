import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { Andamento, caminharEscrevendo, type PaginaPlanejada } from '../caminhada';
import {
  escritasDe,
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
 *     --project <id> --apply [--escritas 96]   # write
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
 * merge would keep them beside the new ones.
 *
 * ---- Speed: this runs inside the cutover freeze, so its wall-clock time is
 * downtime. The first version read a page, wrote it 16 at a time, and only then
 * read the next: on the production copy (2026-12-03, from a laptop) that took
 * 56 min for 170,893 writes — 51 writes/s, every write ≈0.3 s of round trip.
 * The walk now goes through `caminharComEscritas` (`../caminhada.ts`): the next
 * page is read while this one's writes run, and ONE pool of `--escritas` writes
 * serves every page, so nothing drains at a page boundary. The JSONL is
 * unchanged, line for line: pages are still logged in walk order, each once its
 * writes settled. The runbook has the expected effect and how to read the
 * progress lines.
 *
 * ⚠️ Every write fires `onPedidoChanged` and the stock sync (`itens` is in
 * `CAMPOS_OBSERVADOS`) when the functions are deployed. Run it BEFORE the
 * functions deploy — see the runbook.
 */

/**
 * Pedidos per read page. A key walk is latency-bound, about 400 ms a page whatever its
 * size: `medir:pedidos` read a 30,000-pedido slice in about 47 s with pages of 300 and in
 * 12.6 s with pages of 1000, which comes to about 4.5 min against 72 s for the whole
 * collection (`migracacao-teste`, 2026-12-03, `medir-caminhadas-pedidos.README.md`). The
 * rows read, and so the cost, are the same.
 * `--apply` is bound by its writes, not its reads (runbook), so the bigger page shortens
 * the dry run and `--report-only`. A hard kill can leave up to `PAGINAS_ABERTAS` pages
 * (≈3,000 pedidos) written but unlogged.
 */
export const PAGE_SIZE = 1000;

/** A progress line every this many pedidos, rounded to whole pages. */
const PEDIDOS_POR_PROGRESSO = 6000;

/* -------------------------------------------------------------------------- */
/*                                   Walk                                     */
/* -------------------------------------------------------------------------- */

/** Page `pedidos` by document key, fetching only {@link CAMPOS_PLANO}. */
async function* paginasDePedidos(
  ctx: MigrationContext,
  tamanho: number,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collection('pedidos')
      .select(...CAMPOS_PLANO)
      .orderBy(FieldPath.documentId())
      .limit(tamanho);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < tamanho) return;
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
 * One page's JSONL lines, in WALK order: the page is planned first, its writes
 * run in the shared pool, and only once they settled is it logged.
 */
type Registro =
  | { tipo: 'aviso'; path: string; aviso: Aviso }
  | {
      tipo: 'escrita';
      path: string;
      campos: Array<{ campo: string; de: unknown; para: unknown }>;
      item: number;
    };

export interface OpcoesDaCaminhada {
  /** Guarded writes in flight across all pages; default `escritasDe(ctx)` (`--escritas`). */
  escritas?: number;
  /**
   * Pedidos per read page ({@link PAGE_SIZE}). The latency-model test passes 300,
   * the page the measured 56-minute run used.
   */
  tamanhoDaPagina?: number;
  /** Clock for the progress lines, in ms. Tests pass a virtual one. */
  agora?: () => number;
  /** Where progress and summary lines go. */
  registrar?: (linha: string) => void;
}

// eslint-disable-next-line no-console -- operator-facing progress and summary
const registrarNoConsole = (linha: string): void => console.log(linha);

/** Build the body `runMigration` runs; tests pin the width, clock and sink. */
export function criarRun(
  opcoes: OpcoesDaCaminhada = {},
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return (ctx) => executar(ctx, opcoes);
}

async function executar(
  ctx: MigrationContext,
  opcoes: OpcoesDaCaminhada,
): Promise<MigrationSummary> {
  const registrar = opcoes.registrar ?? registrarNoConsole;
  const escritasEmVoo = opcoes.escritas ?? escritasDe(ctx);
  const tamanho = opcoes.tamanhoDaPagina ?? PAGE_SIZE;
  // `lidos`, `escritos` and `conflitos` are this pass's docsScanned, docsChanged
  // and lost races — the meter's counters ARE the summary's.
  const andamento = new Andamento({
    rotulo: 'pedido-itens-chaves',
    registrar,
    paginasPorLinha: Math.max(1, Math.round(PEDIDOS_POR_PROGRESSO / tamanho)),
    ...(opcoes.agora ? { agora: opcoes.agora } : {}),
  });

  let pedidosComPatch = 0;
  let pedidosComChavePath = 0;
  let avisos = 0;
  const total: Contagem = {
    chavesNormalizadas: 0,
    chavesColapsadas: 0,
    produtoUidPreenchidos: 0,
    produtoUidNormalizados: 0,
  };

  const planejar = (docs: QueryDocumentSnapshot[]): PaginaPlanejada<UpdateGuardado, boolean> => {
    const registros: Registro[] = [];
    const escritas: UpdateGuardado[] = [];

    for (const doc of docs) {
      andamento.lidos += 1;
      const data = doc.data();
      const plano = planejarPedido(data);
      somar(total, plano.contagem);
      avisos += plano.avisos.length;
      if (plano.contagem.chavesNormalizadas > 0) pedidosComChavePath += 1;
      if (!ctx.reportOnly) {
        for (const aviso of plano.avisos)
          registros.push({ tipo: 'aviso', path: doc.ref.path, aviso });
      }

      const campos = Object.entries(plano.patch).map(([campo, para]) => ({
        campo,
        de: data[campo],
        para,
      }));
      if (campos.length === 0) continue;
      pedidosComPatch += 1;
      if (ctx.reportOnly) continue;

      registros.push({ tipo: 'escrita', path: doc.ref.path, campos, item: escritas.length });
      escritas.push({ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime });
    }

    return {
      escritas,
      // Log the page in walk order once its writes settled. A write that
      // faulted or never started is not logged as a change — the pass is
      // idempotent, a re-run re-reads it.
      emitir: (resultados) => {
        for (const r of registros) {
          if (r.tipo === 'aviso') {
            ctx.sink.skip(r.path, r.aviso.campo, r.aviso.valor, r.aviso.motivo);
            continue;
          }
          const resultado = resultados[r.item];
          if (resultado?.status !== 'fulfilled') continue;
          if (!resultado.value) {
            andamento.conflitos += 1;
            ctx.sink.skip(
              r.path,
              r.campos.map((c) => c.campo).join(','),
              null,
              'documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito',
            );
            continue;
          }
          for (const c of r.campos) ctx.sink.change(r.path, c.campo, c.de, c.para);
          andamento.escritos += 1;
        }
      },
    };
  };

  // Rule 7 tier 1, per document: `updateGuarded` asserts the snapshot's
  // `updateTime` and resolves `false` on a lost race — never an overwrite.
  // Every planned page is logged, in walk order, before a fault is rethrown,
  // so the JSONL records every write that did land.
  await caminharEscrevendo(
    paginasDePedidos(ctx, tamanho),
    planejar,
    (item: UpdateGuardado) => ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime),
    { escritas: escritasEmVoo, andamento, medirEscritas: ctx.apply, linhaFinal: false },
  );

  const { lidos: docsScanned, escritos: docsChanged, conflitos } = andamento;
  registrar(
    [
      `[pedido-itens-chaves] ${docsScanned} pedido(s) lidos; ${pedidosComPatch} precisam de escrita` +
        ` (${pedidosComChavePath} com chave produtos/<id>).`,
      `  chaves normalizadas:        ${total.chavesNormalizadas}`,
      `  chaves colapsadas (concat): ${total.chavesColapsadas}`,
      `  produtoUid preenchidos:     ${total.produtoUidPreenchidos}`,
      `  produtoUid normalizados:    ${total.produtoUidNormalizados}`,
      `  avisos (não alterados):     ${avisos}${ctx.reportOnly ? '' : ' — procure "skip" no JSONL'}`,
      `  tempo da caminhada:         ${andamento.tempo(escritasEmVoo, ctx.apply)}`,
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

/** The default body — `migrate.test.ts` imports it. */
export const run = criarRun();

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test (`runner.ts`).
if (isMainModule(import.meta.url)) {
  runMigration('pedido-itens-chaves', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
