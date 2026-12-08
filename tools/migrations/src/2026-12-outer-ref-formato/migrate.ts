import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  Andamento,
  caminharComEscritas,
  PAGINAS_ABERTAS,
  type PaginaPlanejada,
  PiscinaContinua,
} from '../caminhada';
import {
  emPiscinaOrdenada,
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
  type UpdateGuardado,
} from '../runner';
import { Cadencia, type Relogio, relogioReal } from './cadencia';
import { type Alvo, ALVOS } from './campos';
import { camposBloqueados } from './esquema';
import { camposLidos, type Observacao, paraLog, planejarDocumento, rotulo } from './transform';

/**
 * One-time pass: bring every stored document-reference field to ONE format —
 * `documents/<col>/<id>` (and, on the `regras` id lists, the bare id) — so the
 * schemas and the readers can then accept that format alone. The table is
 * `campos.ts`, the decision `transform.ts`, the write gate `esquema.ts`; the
 * runbook is `outer-ref-formato.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:outer-ref-formato \
 *     --project <id> --report-only          # census: every field × verdict, per target
 *   pnpm --filter @delfrance/migrations migrate:outer-ref-formato \
 *     --project <id>                        # dry-run: logs every intended change
 *   pnpm --filter @delfrance/migrations migrate:outer-ref-formato \
 *     --project <id> --apply [--escritas 160]  # write + the same census
 *   … --target produtos,tabMedi             # any of the above, on some targets only
 *
 * Idempotent: a written value is canonical on a re-run, so a second
 * `--report-only` must show zero `normalizavel` outside the blocked fields.
 *
 * ---- Cost. One key-ordered walk per target, riding its DECLARED key index
 * (`<col>(__name__ ASC)` at the target's scope, listed in `key-walks.json`;
 * Enterprise has no implicit one, and without it every page re-scans the
 * collection), PROJECTED to the target's ref fields (`camposLidos`). A full walk
 * is unavoidable: "not in canonical form" is no Firestore predicate. The report
 * prints each target's elapsed time — the window's budget for this pass.
 *
 * ---- Writes. Each changed document is ONE guarded `update()` of exactly the
 * fields that change (root `CLAUDE.md` rule 7 tier 1: the patch is derived from
 * this snapshot, so it asserts the snapshot's `updateTime`; a lost precondition
 * is logged and left for the re-run). An array field is written whole.
 *
 * ---- Speed: this runs inside the cutover freeze, so its wall-clock time is
 * downtime. {@link ALVOS_EM_PARALELO} targets are walked at once, largest first
 * ({@link MAIORES_PRIMEIRO}); every target is a different collection id, so no
 * document belongs to two of them. A walk is latency-bound (≈0.5 s a page at 300
 * and at 1000), so pages are read {@link LEITURA_POR_PAGINA} at a time.
 *
 * All the walks share ONE `PiscinaContinua` (`../caminhada.ts`): `--escritas` is
 * the total in flight whatever the number of targets, the targets take turns in
 * it, and `cadencia.ts` ramps and caps the starts per second. Sharing the pool
 * also shares the abort: the first failure anywhere stops every walk, the writes
 * on the wire settle and are logged, and that first error is rethrown.
 *
 * The JSONL is in walk order WITHIN a target; lines of different targets
 * interleave. Every mode prints the census, so the window needs no report before
 * `--apply`.
 *
 * ⚠️ A write fires every trigger watching the document once the functions are
 * deployed. Run it BEFORE the functions deploy — see the runbook.
 */

/** Documents per query. Costs the same round trip as 300 did. */
export const LEITURA_POR_PAGINA = 1000;

/**
 * Documents per planned-and-logged page: each read is cut into these. A hard
 * kill (Ctrl-C) can lose the JSONL lines of writes that landed in pages not yet
 * logged — at most `PAGINAS_ABERTAS` × this per target being walked, so
 * 4 × 3 × 250 = 3,000 documents, the bound `pedido-itens-chaves` already has.
 * With whole reads as pages it would be 12,000.
 */
export const DOCS_POR_FATIA = 250;

/** Targets walked at the same time. */
export const ALVOS_EM_PARALELO = 4;

/**
 * Guarded writes in flight, over all targets, without `--escritas`. Wider than
 * the shared `ESCRITAS_PADRAO` (96) because here `cadencia.ts` caps the rate: at
 * the slowest round trip measured (0.34 s), 160 is what reaches that cap.
 */
export const ESCRITAS_DO_PASSE = 160;

/** A progress line every this many logged slices (20,000 documents). */
const FATIAS_POR_LINHA = 80;

/**
 * The targets worth starting first, so no large walk is left running alone at
 * the end. Sizes on the production copy (2026-12): `mensagem` 355k, `pagamentos`
 * 189k, `pedidos` 172k, `clientes` 131k, `checkout` ≈98k, `arquivos` 63k,
 * `orderML` 50k, `produtos` 39k, `chat` 19k. `historicoEstadoPedido` is not
 * measured and has several rows per pedido, so it goes first. The order is a
 * hint only: it changes the time, never the result.
 */
const MAIORES_PRIMEIRO = [
  'historicoEstadoPedido',
  'mensagem',
  'pagamentos',
  'pedidos',
  'clientes',
  'checkout',
  'arquivos',
  'orderML',
  'produtos',
  'variacaoMercadoLivre',
  'produtoMercadoLivre',
  'variashopee',
  'prodshopee',
  'produtolojaintegrada',
  'imposto',
  'chat',
];

/** How many sample paths the report prints per `desconhecido` motivo. */
const AMOSTRAS = 5;

/** `--target a,b` → those targets, in table order; none → all. */
export function resolverAlvos(targets: readonly string[]): readonly Alvo[] {
  if (targets.length === 0) return ALVOS;
  const desconhecidos = targets.filter((t) => !ALVOS.some((a) => a.colecao === t));
  if (desconhecidos.length > 0) {
    throw new MigrationArgError(
      `--target desconhecido: ${desconhecidos.join(', ')}. ` +
        `Válidos: ${ALVOS.map((a) => a.colecao).join(', ')}`,
    );
  }
  return ALVOS.filter((a) => targets.includes(a.colecao));
}

/** `alvos` in the order the walks start: {@link MAIORES_PRIMEIRO}, then the rest. */
export function emOrdemDeCaminhada(alvos: readonly Alvo[]): Alvo[] {
  const posicao = (a: Alvo): number => {
    const i = MAIORES_PRIMEIRO.indexOf(a.colecao);
    return i < 0 ? MAIORES_PRIMEIRO.length : i;
  };
  return [...alvos].sort((a, b) => posicao(a) - posicao(b));
}

/** Page one target by document key, fetching only its ref fields. */
async function* paginas(
  ctx: MigrationContext,
  alvo: Alvo,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  const raiz =
    alvo.escopo === 'grupo'
      ? ctx.db.collectionGroup(alvo.colecao)
      : ctx.db.collection(alvo.colecao);
  const base = raiz
    .select(...camposLidos(alvo.campos))
    .orderBy(FieldPath.documentId())
    .limit(LEITURA_POR_PAGINA);
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const q: Query = cursor ? base.startAfter(cursor) : base;
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < LEITURA_POR_PAGINA) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/** Cut each read into slices of {@link DOCS_POR_FATIA}, in order. */
async function* fatiar<T>(paginasLidas: AsyncIterable<T[]>): AsyncGenerator<T[]> {
  for await (const docs of paginasLidas) {
    for (let i = 0; i < docs.length; i += DOCS_POR_FATIA) yield docs.slice(i, i + DOCS_POR_FATIA);
  }
}

// ------------------------------------------------------------------ report

class Contagem {
  private readonly m = new Map<string, number>();
  somar(chave: string, n = 1): void {
    this.m.set(chave, (this.m.get(chave) ?? 0) + n);
  }
  get(chave: string): number {
    return this.m.get(chave) ?? 0;
  }
  linha(): string {
    return [...this.m]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(', ');
  }
  get vazia(): boolean {
    return this.m.size === 0;
  }
}

/** What the report accumulates for one field of one target. */
interface Tally {
  vereditos: Contagem;
  formas: Contagem;
  cadeias: Contagem;
  motivos: Contagem;
  amostras: Map<string, string[]>;
}

const novoTally = (): Tally => ({
  vereditos: new Contagem(),
  formas: new Contagem(),
  cadeias: new Contagem(),
  motivos: new Contagem(),
  amostras: new Map(),
});

function registrar(tally: Tally, path: string, o: Observacao): void {
  const v = o.veredito;
  tally.vereditos.somar(v.tipo);
  if (v.tipo === 'canonico' || v.tipo === 'normalizavel') tally.cadeias.somar(v.cadeia);
  if (v.tipo === 'normalizavel') tally.formas.somar(v.forma);
  if (v.tipo === 'desconhecido') {
    tally.motivos.somar(v.motivo);
    const lista = tally.amostras.get(v.motivo) ?? [];
    if (lista.length < AMOSTRAS) {
      lista.push(`${path} ${rotulo(o.campo, o.indice)}=${JSON.stringify(paraLog(o.valor))}`);
    }
    tally.amostras.set(v.motivo, lista);
  }
}

/** One target's walk, as it accumulates. */
interface Caminhada {
  readonly alvo: Alvo;
  readonly bloqueados: ReadonlySet<string>;
  readonly tallies: ReadonlyMap<string, Tally>;
  lidos: number;
  /** Documents with a patch: what `--apply` has to write. */
  comPatch: number;
  escritos: number;
  ms: number;
}

const novaCaminhada = (alvo: Alvo): Caminhada => ({
  alvo,
  bloqueados: camposBloqueados(alvo),
  tallies: new Map(alvo.campos.map((c) => [c.caminho, novoTally()])),
  lidos: 0,
  comPatch: 0,
  escritos: 0,
  ms: 0,
});

/**
 * The census, per target × field: how many values are off-format, where, and
 * which `desconhecido` need a human. Every mode prints it; it describes the
 * documents as they were READ, so after `--apply` it is the state before.
 */
function linhasDoCenso(caminhadas: readonly Caminhada[]): string[] {
  const linhas: string[] = [];
  for (const { alvo, bloqueados, tallies, lidos, comPatch, ms } of caminhadas) {
    linhas.push(
      `  ${alvo.colecao} (${alvo.escopo}) — ${lidos} documento(s), ${comPatch} a escrever, ` +
        `${(ms / 1000).toFixed(1)} s`,
    );
    for (const [campo, t] of tallies) {
      const bloqueio = bloqueados.has(campo)
        ? '  ⛔ BLOQUEADO (o esquema ainda recusa a forma canônica)'
        : '';
      linhas.push(`    ${campo}${bloqueio}`);
      linhas.push(`      ${t.vereditos.vazia ? '(nenhum valor)' : t.vereditos.linha()}`);
      if (!t.formas.vazia) linhas.push(`      normalizavel por forma: ${t.formas.linha()}`);
      if (!t.cadeias.vazia) linhas.push(`      coleções apontadas: ${t.cadeias.linha()}`);
      for (const [motivo, exemplos] of t.amostras) {
        linhas.push(`      desconhecido ${motivo} (${t.motivos.get(motivo)}), ex.:`);
        for (const e of exemplos) linhas.push(`        ${e}`);
      }
    }
  }
  return linhas;
}

// -------------------------------------------------------------- the walks

/** One page's JSONL entry, in WALK order. */
type Registro =
  | { tipo: 'aviso'; path: string; campo: string; valor: unknown; motivo: string }
  | {
      tipo: 'escrita';
      path: string;
      campos: Array<{ campo: string; de: unknown; para: unknown }>;
      item: number;
    };

/** The stored value at a patch key (a dotted path), for the `from` of the log. */
function valorEm(data: Record<string, unknown>, chave: string): unknown {
  let atual: unknown = data;
  for (const s of chave.split('.')) {
    if (typeof atual !== 'object' || atual === null) return undefined;
    atual = (atual as Record<string, unknown>)[s];
  }
  return atual;
}

/** For tests: the width, and the clock the pace and the meter run on. */
export interface OpcoesDoPasse {
  alvosEmParalelo?: number;
  relogio?: Relogio;
}

/** Exported for `migrate.test.ts`; the entrypoint guard below keeps imports inert. */
export async function run(
  ctx: MigrationContext,
  { alvosEmParalelo = ALVOS_EM_PARALELO, relogio = relogioReal }: OpcoesDoPasse = {},
): Promise<MigrationSummary> {
  const caminhadas = resolverAlvos(ctx.args.targets).map(novaCaminhada);
  const escritas = ctx.args.escritas ?? ESCRITAS_DO_PASSE;
  let conflitos = 0;
  let avisos = 0;
  let retidos = 0;

  // One of each for ALL the targets: the write budget (and the abort), the pace,
  // and the meter, whose `escritas/s` is therefore the rate Firestore sees.
  const piscina = new PiscinaContinua<boolean>(escritas);
  const cadencia = new Cadencia(relogio);
  const andamento = new Andamento({
    rotulo: 'outer-ref-formato',
    agora: () => relogio.agora(),
    paginasPorLinha: FATIAS_POR_LINHA,
  });
  let fatiasEmitidas = 0;

  // The pace is waited for OUTSIDE the timed write, so p50/p95 stay round trips.
  const gravar = andamento.medirEscritas(
    (item: UpdateGuardado) => ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime),
    ctx.apply,
  );
  const escrever = async (item: UpdateGuardado): Promise<boolean> => {
    if (ctx.apply) {
      await cadencia.vez();
      // Something failed while this one waited its turn: it must not go out. The
      // pool already holds that failure; repeating it here only marks this item
      // as not written, so it is not logged.
      if (piscina.primeiraFalha !== undefined) throw piscina.primeiraFalha.reason;
    }
    return gravar(item);
  };

  const planejar = (
    c: Caminhada,
    docs: readonly QueryDocumentSnapshot[],
  ): PaginaPlanejada<UpdateGuardado, boolean> => {
    const registros: Registro[] = [];
    const itens: UpdateGuardado[] = [];

    for (const doc of docs) {
      c.lidos += 1;
      andamento.lidos += 1;
      const data = doc.data();
      const plano = planejarDocumento(c.alvo.campos, data, c.bloqueados);

      for (const o of plano.observacoes) {
        const tally = c.tallies.get(o.campo);
        if (tally) registrar(tally, doc.ref.path, o);
        if (o.veredito.tipo === 'normalizavel' && c.bloqueados.has(o.campo)) retidos += 1;
        if (o.veredito.tipo !== 'desconhecido') continue;
        avisos += 1;
        registros.push({
          tipo: 'aviso',
          path: doc.ref.path,
          campo: rotulo(o.campo, o.indice),
          valor: paraLog(o.valor),
          motivo: `desconhecido: ${o.veredito.motivo} — não alterado`,
        });
      }

      // BOTH sides go through `paraLog`: a rewritten array is written whole, so
      // `para` still carries any native reference kept in a blocked or
      // untouched sibling key, and the sink's JSON.stringify would throw on
      // it AFTER the write landed. `plano.patch` itself stays raw for Firestore.
      const campos = Object.entries(plano.patch).map(([campo, para]) => ({
        campo,
        de: paraLog(valorEm(data, campo)),
        para: paraLog(para),
      }));
      if (campos.length === 0) continue;
      c.comPatch += 1;
      registros.push({ tipo: 'escrita', path: doc.ref.path, campos, item: itens.length });
      itens.push({ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime });
    }

    // `--report-only` only counts: no write, no JSONL line.
    if (ctx.reportOnly) return { escritas: [], emitir: () => undefined };

    return {
      escritas: itens,
      // Called in walk order once the slice's writes settled, and BEFORE a fault
      // is rethrown, so the JSONL records every write that did land. A write that
      // faulted or never started is not logged — the pass is idempotent, a re-run
      // re-reads it.
      emitir: (resultados) => {
        for (const r of registros) {
          if (r.tipo === 'aviso') {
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
              r.campos.map((campo) => campo.campo).join(','),
              null,
              'corrida: documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito',
            );
            continue;
          }
          for (const campo of r.campos) ctx.sink.change(r.path, campo.campo, campo.de, campo.para);
          c.escritos += 1;
          andamento.escritos += 1;
        }
      },
    };
  };

  const ordem = emOrdemDeCaminhada(caminhadas.map((c) => c.alvo));
  const { primeiraFalha } = await emPiscinaOrdenada(ordem, alvosEmParalelo, async (alvo) => {
    const c = caminhadas.find((x) => x.alvo === alvo)!;
    const inicio = relogio.agora();
    const { primeiraFalha: falha } = await caminharComEscritas(
      fatiar(andamento.medirLeituras(paginas(ctx, alvo))),
      (docs) => planejar(c, docs),
      escrever,
      { escritasEmVoo: piscina, paginasAbertas: PAGINAS_ABERTAS },
      (estado) => {
        fatiasEmitidas += 1;
        andamento.observar({ ...estado, paginasEmitidas: fatiasEmitidas });
      },
    );
    c.ms = relogio.agora() - inicio;
    // Rejecting is what stops the next target from starting.
    if (falha !== undefined) throw falha.reason;
  });
  // The pool's failure is the FIRST one, whichever walk reported back first.
  const falha = piscina.primeiraFalha ?? primeiraFalha;
  if (falha !== undefined) throw falha.reason;
  andamento.linhaFinal(escritas, ctx.apply);

  const somar = (f: (c: Caminhada) => number) => caminhadas.reduce((n, c) => n + f(c), 0);
  const docsScanned = somar((c) => c.lidos);
  const docsComPatch = somar((c) => c.comPatch);
  const docsChanged = somar((c) => c.escritos);
  const bloqueadosTodos = caminhadas.flatMap((c) =>
    [...c.bloqueados].map((campo) => `${c.alvo.colecao}.${campo}`),
  );
  const desfecho = ctx.reportOnly
    ? 'nada foi escrito (report-only).'
    : `${docsChanged} ${ctx.apply ? 'escritos' : 'seriam escritos (dry-run)'}.`;
  // eslint-disable-next-line no-console -- the census and the run summary ARE the deliverable
  console.log(
    [
      `[outer-ref-formato] REPORT${ctx.apply ? ' (como lido, ANTES das escritas)' : ''}`,
      ...linhasDoCenso(caminhadas),
      `[outer-ref-formato] ${docsScanned} documento(s) lidos; ${docsComPatch} precisam de escrita; ${desfecho}`,
      ...(ctx.reportOnly
        ? []
        : caminhadas.map(
            (c) =>
              `  ${c.alvo.colecao.padEnd(24)} ${String(c.lidos).padStart(8)} lidos  ${String(c.escritos).padStart(8)} escritos`,
          )),
      `  valores desconhecidos (não alterados): ${avisos}${avisos > 0 && !ctx.reportOnly ? ' — procure "skip" no JSONL' : ''}`,
      ...(bloqueadosTodos.length > 0
        ? [
            `  ⛔ ${retidos} valor(es) fora do padrão RETIDOS em campos bloqueados (o esquema ainda ` +
              `recusa a forma canônica): ${bloqueadosTodos.join(', ')}`,
          ]
        : []),
      ...(conflitos > 0
        ? [
            `  ⚠️ ${conflitos} documento(s) alterados por outro escritor entre a leitura e a escrita —` +
              ' NADA foi sobrescrito. Rode de novo: o passe é idempotente.',
          ]
        : []),
    ].join('\n'),
  );

  return { docsScanned, docsChanged };
}

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test (`runner.ts`).
if (isMainModule(import.meta.url)) {
  runMigration('outer-ref-formato', (ctx) => run(ctx), process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
