import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { caminharComEscritas, type EstadoCaminhada, type PaginaPlanejada } from '../caminhada';
import {
  isMainModule,
  MigrationArgError,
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
 * the dry run and `--report-only`.
 */
export const PAGE_SIZE = 1000;

/**
 * Guarded writes in flight, across all pages, when `--escritas` is not passed.
 *
 * Throughput ≈ escritas ÷ write latency. Measured from a laptop the latency is
 * ≈0.21–0.30 s, so 96 gives ≈320–460 writes/s: under Firestore's 500 ops/s
 * starting rate for a key range that has not been split for load (its 500/50/5
 * ramp guidance), which is what a key-ordered walk of a freshly imported
 * collection writes into. From a machine CLOSER to the region the same 96 means
 * a higher rate — watch the progress line's writes/s and p95.
 */
export const ESCRITAS_PADRAO = 96;
/** A ceiling, so a typo (`--escritas 960`) cannot stampede one key range. */
const ESCRITAS_MAXIMA = 256;

/**
 * Pages planned but not yet logged. Three keep a pool of ~100 fed while one page
 * drains and the next is read, and bound what a hard kill (Ctrl-C) can leave
 * unlogged to 3 pages (≈3,000 pedidos at {@link PAGE_SIZE}) whose writes landed —
 * re-running plans nothing for them, and the export is the backup.
 */
const PAGINAS_ABERTAS = 3;

/** A progress line every this many pedidos, rounded to whole pages. */
const PEDIDOS_POR_PROGRESSO = 6000;

/* -------------------------------------------------------------------------- */
/*                         This script's own CLI flag                         */
/* -------------------------------------------------------------------------- */

function lerEscritas(bruto: string | undefined): number {
  if (bruto === undefined || bruto.startsWith('--')) {
    throw new MigrationArgError('--escritas requires a value.');
  }
  const n = /^\d+$/.test(bruto) ? Number(bruto) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > ESCRITAS_MAXIMA) {
    throw new MigrationArgError(
      `--escritas must be an integer between 1 and ${ESCRITAS_MAXIMA}, got "${bruto}".`,
    );
  }
  return n;
}

/**
 * Strip `--escritas <n>` (guarded writes in flight) and hand the rest to the
 * shared contract, which still rejects every flag it does not know.
 */
export function parseArgsDaCaminhada(argv: readonly string[]): {
  escritas: number;
  resto: string[];
} {
  const resto: string[] = [];
  let escritas = ESCRITAS_PADRAO;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--escritas') {
      escritas = lerEscritas(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--escritas=')) {
      escritas = lerEscritas(arg.slice('--escritas='.length));
    } else {
      resto.push(arg);
    }
  }
  return { escritas, resto };
}

/* -------------------------------------------------------------------------- */
/*                                 Progress                                   */
/* -------------------------------------------------------------------------- */

/** One progress line's numbers — console only, never the JSONL. */
export interface Progresso {
  lidos: number;
  escritos: number;
  conflitos: number;
  /** Writes landed per second since the previous line. */
  escritasPorSegundo: number;
  /** Write round trips since the previous line, in ms; `null` with none. */
  latenciaP50: number | null;
  latenciaP95: number | null;
  /** Mean read time per page since the previous line, in ms. */
  leituraPorPagina: number | null;
  /** Writes queued for a slot. Near 0 → the reads are the limit, not the writes. */
  fila: number;
  decorridoMs: number;
}

const ms = (v: number | null) => (v === null ? '—' : `${Math.round(v)} ms`);

function duracao(msTotal: number): string {
  const s = Math.round(msTotal / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** Exported for `migrate.test.ts`. */
export function linhaDeProgresso(p: Progresso): string {
  return (
    `[pedido-itens-chaves] ${p.lidos} lidos · ${p.escritos} escritos · ${p.conflitos} conflitos · ` +
    `${Math.round(p.escritasPorSegundo)} escritas/s · escrita p50 ${ms(p.latenciaP50)} ` +
    `p95 ${ms(p.latenciaP95)} · leitura ${ms(p.leituraPorPagina)}/página · ` +
    `fila ${p.fila} · ${duracao(p.decorridoMs)}`
  );
}

/** Nearest-rank percentile; `null` for an empty sample. */
function percentil(amostra: readonly number[], q: number): number | null {
  if (amostra.length === 0) return null;
  const ordenada = [...amostra].sort((a, b) => a - b);
  return ordenada[Math.min(ordenada.length - 1, Math.ceil(q * ordenada.length) - 1)]!;
}

/* -------------------------------------------------------------------------- */
/*                                   Walk                                     */
/* -------------------------------------------------------------------------- */

/** Page `pedidos` by document key, fetching only {@link CAMPOS_PLANO}. */
async function* paginasDePedidos(
  ctx: MigrationContext,
  tamanho: number,
  aoLer: (ms: number) => void,
  agora: () => number,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collection('pedidos')
      .select(...CAMPOS_PLANO)
      .orderBy(FieldPath.documentId())
      .limit(tamanho);
    if (cursor) q = q.startAfter(cursor);
    const t0 = agora();
    const snap = await q.get();
    aoLer(agora() - t0);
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
  /** Guarded writes in flight across all pages ({@link ESCRITAS_PADRAO}). */
  escritas: number;
  /** Clock for the progress lines, in ms. Tests pass a virtual one. */
  agora?: () => number;
  /** Where progress and summary lines go. */
  registrar?: (linha: string) => void;
  /**
   * Pedidos per read page ({@link PAGE_SIZE}). The latency-model test passes 300,
   * the page the measured 56-minute run used.
   */
  tamanhoDaPagina?: number;
}

// eslint-disable-next-line no-console -- operator-facing progress and summary
const registrarNoConsole = (linha: string): void => console.log(linha);

/** Build the body `runMigration` runs, for a given `--escritas`. */
export function criarRun(
  opcoes: OpcoesDaCaminhada,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return (ctx) => executar(ctx, opcoes);
}

async function executar(
  ctx: MigrationContext,
  opcoes: OpcoesDaCaminhada,
): Promise<MigrationSummary> {
  const agora = opcoes.agora ?? (() => performance.now());
  const registrar = opcoes.registrar ?? registrarNoConsole;
  const tamanho = opcoes.tamanhoDaPagina ?? PAGE_SIZE;
  const paginasPorProgresso = Math.max(1, Math.round(PEDIDOS_POR_PROGRESSO / tamanho));
  const inicio = agora();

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

  // Progress since the previous line.
  let intervalo = {
    desde: inicio,
    escritos: 0,
    latencias: [] as number[],
    leituraMs: 0,
    leituras: 0,
  };

  const planejar = (docs: QueryDocumentSnapshot[]): PaginaPlanejada<UpdateGuardado, boolean> => {
    const registros: Registro[] = [];
    const escritas: UpdateGuardado[] = [];

    for (const doc of docs) {
      docsScanned += 1;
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
          intervalo.escritos += 1;
        }
      },
    };
  };

  // Rule 7 tier 1, per document: `updateGuarded` asserts the snapshot's
  // `updateTime` and resolves `false` on a lost race — never an overwrite.
  const escrever = async (item: UpdateGuardado): Promise<boolean> => {
    const t0 = agora();
    const aplicado = await ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime);
    if (ctx.apply) intervalo.latencias.push(agora() - t0);
    return aplicado;
  };

  const observar = (estado: EstadoCaminhada): void => {
    if (estado.paginasEmitidas % paginasPorProgresso !== 0) return;
    const t = agora();
    const segundos = (t - intervalo.desde) / 1000;
    registrar(
      linhaDeProgresso({
        lidos: docsScanned,
        escritos: docsChanged,
        conflitos,
        escritasPorSegundo: segundos > 0 ? intervalo.escritos / segundos : 0,
        latenciaP50: percentil(intervalo.latencias, 0.5),
        latenciaP95: percentil(intervalo.latencias, 0.95),
        leituraPorPagina: intervalo.leituras > 0 ? intervalo.leituraMs / intervalo.leituras : null,
        fila: estado.escritasAguardando,
        decorridoMs: t - inicio,
      }),
    );
    intervalo = { desde: t, escritos: 0, latencias: [], leituraMs: 0, leituras: 0 };
  };

  const aoLer = (msLeitura: number): void => {
    intervalo.leituraMs += msLeitura;
    intervalo.leituras += 1;
  };

  const { primeiraFalha } = await caminharComEscritas(
    paginasDePedidos(ctx, tamanho, aoLer, agora),
    planejar,
    escrever,
    { escritasEmVoo: opcoes.escritas, paginasAbertas: PAGINAS_ABERTAS },
    observar,
  );
  // Every page that was planned is logged by now, in walk order; surface the
  // fault only after that, so the JSONL records every write that did land.
  if (primeiraFalha) throw primeiraFalha.reason;

  const decorrido = agora() - inicio;
  registrar(
    [
      `[pedido-itens-chaves] ${docsScanned} pedido(s) lidos; ${pedidosComPatch} precisam de escrita` +
        ` (${pedidosComChavePath} com chave produtos/<id>).`,
      `  chaves normalizadas:        ${total.chavesNormalizadas}`,
      `  chaves colapsadas (concat): ${total.chavesColapsadas}`,
      `  produtoUid preenchidos:     ${total.produtoUidPreenchidos}`,
      `  produtoUid normalizados:    ${total.produtoUidNormalizados}`,
      `  avisos (não alterados):     ${avisos}${ctx.reportOnly ? '' : ' — procure "skip" no JSONL'}`,
      `  tempo da caminhada:         ${duracao(decorrido)}` +
        (ctx.apply && decorrido > 0
          ? ` (${Math.round(docsChanged / (decorrido / 1000))} escritas/s, ${opcoes.escritas} em voo)`
          : ''),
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
export const run = criarRun({ escritas: ESCRITAS_PADRAO });

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test (`runner.ts`).
if (isMainModule(import.meta.url)) {
  Promise.resolve()
    .then(() => {
      const { escritas, resto } = parseArgsDaCaminhada(process.argv.slice(2));
      return runMigration('pedido-itens-chaves', criarRun({ escritas }), resto, {
        reportOnly: true,
      });
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    });
}
