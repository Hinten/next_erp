/* eslint-disable no-console -- a CLI probe: stdout is what the operator pastes back */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FieldPath,
  type DocumentReference,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { migrationDb } from '../admin';
import { MigrationArgError, emPiscinaOrdenada, isMainModule } from '../runner';
import { CAMPOS_DO_PEDIDO, ehContaMl } from '../2026-08-ml-pedido-pago-audit/predicate';
import { CAMPOS_PLANO } from '../2026-12-pedido-itens-chaves/transform';
import {
  FATIAS_SEQUENCIAIS,
  censoDoPago,
  chaveDeBalde,
  compararBaldes,
  faixasDaFatiaParalela,
  faixasHex,
  formatarBytes,
  formatarMs,
  formatarTabela,
  julgarConsultaDoPago,
  julgarConsultaIndexada,
  julgarLeituraPorPai,
  lerArgsMedicao,
  percentil,
  refDaGrafia,
  resumirCaminhada,
  rotuloFaixa,
  tamanhoDoDocumento,
  tempoDaCaminhada,
  type CensoPago,
  type FaixaDeChave,
  type MedidaDeCaminhada,
  type OpcoesMedicao,
  type ResumoDoPlano,
} from './medicao';

/**
 * `medir:pedidos` — a READ-ONLY probe that measures the whole-`pedidos` walks
 * before any of them is changed (runbook: `medir-caminhadas-pedidos.README.md`).
 * It writes nothing to Firestore and has no `--apply`.
 *
 * Three sections, each a question a proposed speed-up depends on:
 *  - `ranges`: does a key-range page — bounded at one end or both — seek on
 *    `pedidos (__name__ ASC)` and read only its own rows (`julgarPaginaPorChave`)?
 *    Only then, how many pedidos does each first-hex-digit range hold?
 *  - `pago`: does `where('estado','==','pago')`, read UNPAGED, ride an
 *    estado-led index, read only its result, and fit the 128 MiB per-query
 *    memory cap? The census of what it returns: how many ML-at-`pago`
 *    candidates, and how many of them an `(ehSaida, integracaoPedidoOuterRef,
 *    estado)` equality per conta would miss. Then one candidate's subcollection
 *    reads (do they stay inside the parent?) and the candidates' read time,
 *    sequential against a pool of 16.
 *  - `walk`: the bare walk's throughput in each script's own shape (page size,
 *    projection) and as 16 ranges over 8 workers, each variant on its OWN key
 *    slice so none reads rows another already pulled into a cache.
 *
 * Plans: Enterprise refuses classic `explain()`, so every plan is the SDK's
 * pipeline translation (`createFrom`) of the projection-LESS query, explained
 * with `analyze` (which executes it: billed like the read). They are judged by
 * the readers in `apps/mercado-livre/lib/firebase/explainPlan.mjs`, the one
 * copy every gate shares, and all of them are written to `out/`.
 *
 *   pnpm --filter @delfrance/migrations medir:pedidos --project <id>
 *        [--sections ranges,pago,walk] [--docs 30000] [--candidates 200] [--plans]
 */

/** The slice of `explainPlan.mjs` this probe uses — typed here; the module is plain JS. */
interface NoDeAcesso {
  type: string;
  line: number;
  identifier: string | null;
  partition: string | null;
  boundLines: string[];
}
interface ModuloDoPlano {
  parseAccessNodes(plan: string): NoDeAcesso[];
  indicesUsados(nos: readonly NoDeAcesso[]): string[];
  scansSemIdentificador(nos: readonly NoDeAcesso[]): {
    cheios: NoDeAcesso[];
    porParticao: NoDeAcesso[];
  };
  contadoresDoCabecalho(plan: string): Record<string, number>;
  sortsQueCortam(plan: string): Array<{ nome: string; linha: number }>;
  julgarPaginaPorChave(
    plan: string,
    opcoes: { escopo: 'COLLECTION' | 'COLLECTION_GROUP'; colecao: string; pagina: number },
  ): { motivos: Array<{ codigo: string; mensagem: string }> };
  indiceRe(
    escopo: 'COLLECTION' | 'COLLECTION_GROUP',
    colecao: string,
    campos: readonly string[],
    opcoes?: { prefixo?: boolean },
  ): RegExp;
  explainClassico(consulta: Query): Promise<unknown>;
  isGrpcCodedError(err: unknown): err is Error & { code: number };
}
const FUNCOES_DO_PLANO = [
  'parseAccessNodes',
  'indicesUsados',
  'scansSemIdentificador',
  'contadoresDoCabecalho',
  'sortsQueCortam',
  'julgarPaginaPorChave',
  'indiceRe',
  'explainClassico',
  'isGrpcCodedError',
] as const;

async function carregarModuloDoPlano(): Promise<ModuloDoPlano> {
  const especificador = new URL(
    '../../../../apps/mercado-livre/lib/firebase/explainPlan.mjs',
    import.meta.url,
  ).href;
  const mod = (await import(especificador)) as Record<string, unknown>;
  const faltando = FUNCOES_DO_PLANO.filter((f) => typeof mod[f] !== 'function');
  if (faltando.length > 0) {
    throw new Error(`explainPlan.mjs no longer exports ${faltando.join(', ')}; update medir.ts.`);
  }
  return mod as unknown as ModuloDoPlano;
}

const COLECAO = 'pedidos';
/** The page every pedidos walk uses today. */
const PAGINA = 300;
/** The pool the README prescribes for writes and reads alike. */
const PISCINA = 16;
/**
 * A proxy explain-analyze returns its rows as FULL documents (it cannot carry
 * the `select`), all held in this process at once. Above this many, the probe
 * skips it rather than risk running out of heap; the projected classic read
 * still answers whether the query runs and fits the 128 MiB cap.
 */
const LIMITE_DO_PROXY = 50_000;

interface Contexto {
  db: Firestore;
  plano: ModuloDoPlano;
  opcoes: OpcoesMedicao;
  arquivoDePlanos: string;
  /** Σ of the per-range counts, once `ranges` ran and its pages passed. */
  totalDaColecao: number | null;
}

function titulo(texto: string): void {
  console.log(`\n=== ${texto} ${'='.repeat(Math.max(0, 74 - texto.length))}`);
}

function guardarPlano(ctx: Contexto, rotulo: string, plano: string): void {
  appendFileSync(ctx.arquivoDePlanos, `\n===== ${rotulo} =====\n${plano}\n`);
  if (ctx.opcoes.imprimirPlanos) console.log(`\n----- plan: ${rotulo} -----\n${plano}`);
}

interface Explicacao {
  plano: string | null;
  linhas: ReadonlyArray<{ ref: DocumentReference | undefined }>;
  ms: number;
  erro: string | null;
}

/** One proxy explain-analyze. A server rejection is reported, anything else rethrows. */
async function explicar(ctx: Contexto, rotulo: string, consulta: Query): Promise<Explicacao> {
  const t0 = performance.now();
  try {
    const snap = await ctx.db
      .pipeline()
      .createFrom(consulta)
      .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
    const texto = snap.explainStats?.text ?? '';
    const plano = texto.trim() === '' ? null : texto;
    if (plano !== null) guardarPlano(ctx, rotulo, plano);
    return { plano, linhas: snap.results, ms: performance.now() - t0, erro: null };
  } catch (err) {
    if (!ctx.plano.isGrpcCodedError(err)) throw err;
    return {
      plano: null,
      linhas: [],
      ms: performance.now() - t0,
      erro: `${err.code} ${err.message}`,
    };
  }
}

function resumir(ctx: Contexto, plano: string): ResumoDoPlano {
  const nos = ctx.plano.parseAccessNodes(plano);
  const scans = ctx.plano.scansSemIdentificador(nos);
  const c = ctx.plano.contadoresDoCabecalho(plano);
  return {
    indices: ctx.plano.indicesUsados(nos),
    scansCheios: scans.cheios.length,
    scansPorParticao: scans.porParticao.length,
    resultados: c['results returned'] ?? null,
    linhasDeIndice: c['index row scanned'] ?? null,
    linhasDeEntidade: c['entity row scanned'] ?? null,
    bytesLidos: c['data bytes read'] ?? null,
    unidadesDeLeitura: c['read units'] ?? null,
    picoDeMemoria: c['request peak memory usage'] ?? null,
  };
}

function descrever(r: ResumoDoPlano): string {
  const n = (v: number | null) => (v === null ? '?' : String(v));
  return (
    `returned ${n(r.resultados)}, index rows ${n(r.linhasDeIndice)}, entity rows ${n(r.linhasDeEntidade)}, ` +
    `bytes read ${r.bytesLidos === null ? '?' : formatarBytes(r.bytesLidos)}, read units ${n(r.unidadesDeLeitura)}, ` +
    `peak memory ${r.picoDeMemoria === null ? '?' : formatarBytes(r.picoDeMemoria)} — rides ` +
    `${r.indices.length === 0 ? '(no index)' : r.indices.join(' | ')}` +
    (r.scansPorParticao > 0 ? ` + ${r.scansPorParticao} per-partition scan(s)` : '')
  );
}

/** A key-ordered page of `pedidos` inside `faixa`, as every walk here builds it. */
function consultaDaFaixa(
  db: Firestore,
  faixa: FaixaDeChave,
  limite: number | null,
  cursor: QueryDocumentSnapshot | DocumentReference | null,
  campos: readonly string[] | null,
): Query {
  let q: Query = db.collection(COLECAO);
  if (campos !== null) q = q.select(...campos);
  q = q.orderBy(FieldPath.documentId());
  if (cursor !== null) q = q.startAfter(cursor);
  else if (faixa.de !== null) q = q.startAt(faixa.de);
  if (faixa.ate !== null) q = q.endBefore(faixa.ate);
  if (limite !== null) q = q.limit(limite);
  return q;
}

/* ------------------------------- ranges ---------------------------------- */

async function secaoFaixas(ctx: Contexto): Promise<void> {
  titulo('ranges: key-range pages on pedidos (__name__ ASC)');
  const casos: Array<{ rotulo: string; faixa: FaixaDeChave }> = [
    { rotulo: 'first range, open below', faixa: { de: null, ate: '1' } },
    { rotulo: 'interior range', faixa: { de: '8', ate: '9' } },
    { rotulo: 'last range, open above', faixa: { de: 'f', ate: null } },
  ];
  let todasPassam = true;
  for (const caso of casos) {
    let cursor: DocumentReference | null = null;
    for (const pagina of ['page 1', 'page 2 (cursor)'] as const) {
      if (pagina === 'page 2 (cursor)' && cursor === null) break;
      const rotulo = `${caso.rotulo} ${rotuloFaixa(caso.faixa)} ${pagina}`;
      const ex = await explicar(
        ctx,
        rotulo,
        consultaDaFaixa(ctx.db, caso.faixa, PAGINA, cursor, null),
      );
      if (ex.plano === null) {
        todasPassam = false;
        console.log(
          ex.erro === null
            ? `EMPTY ${rotulo}: no rows, so no plan (unverified)`
            : `FAIL  ${rotulo}: refused, ${ex.erro}`,
        );
        break;
      }
      const v = ctx.plano.julgarPaginaPorChave(ex.plano, {
        escopo: 'COLLECTION',
        colecao: COLECAO,
        pagina: PAGINA,
      });
      const r = resumir(ctx, ex.plano);
      if (v.motivos.length === 0) {
        console.log(`PASS  ${rotulo} in ${formatarMs(ex.ms)}: ${descrever(r)}`);
      } else {
        todasPassam = false;
        console.log(`FAIL  ${rotulo} in ${formatarMs(ex.ms)}: ${descrever(r)}`);
        for (const m of v.motivos) console.log(`      [${m.codigo}] ${m.mensagem}`);
      }
      const ultima = ex.linhas[ex.linhas.length - 1]?.ref ?? null;
      cursor = ex.linhas.length === PAGINA ? ultima : null;
    }
  }

  if (!todasPassam) {
    console.log('Per-range counts SKIPPED: a bounded page did not prove a key seek.');
    return;
  }
  const faixas = faixasHex();
  const contagens: number[] = [];
  const t0 = performance.now();
  for (const faixa of faixas) {
    const snap = await consultaDaFaixa(ctx.db, faixa, null, null, null).count().get();
    contagens.push(snap.data().count);
  }
  const soma = contagens.reduce((a, b) => a + b, 0);
  ctx.totalDaColecao = soma;
  const media = soma / faixas.length;
  console.log(
    `\nPedidos per first-hex-digit range (16 count() calls, ${formatarMs(performance.now() - t0)}):`,
  );
  console.log(
    formatarTabela([
      ['range', 'pedidos', 'vs mean'],
      ...faixas.map((f, i) => {
        const n = contagens[i] ?? 0;
        return [rotuloFaixa(f), String(n), media > 0 ? `${((n / media) * 100).toFixed(0)}%` : '-'];
      }),
      ['total', String(soma), ''],
    ]),
  );
}

/* --------------------------------- pago ---------------------------------- */

interface LeituraDeCandidato {
  ms: number;
  plural: number;
  singular: number;
}

/** What ml-pedido-pago read per candidate until it moved to collection-group walks. */
async function lerCandidato(db: Firestore, id: string): Promise<LeituraDeCandidato> {
  const ref = db.collection(COLECAO).doc(id);
  const t0 = performance.now();
  const [plural, singular] = await Promise.all([
    ref.collection('pagamentos').get(),
    ref.collection('pagamento').get(),
  ]);
  return { ms: performance.now() - t0, plural: plural.size, singular: singular.size };
}

async function secaoPago(ctx: Contexto): Promise<void> {
  titulo('pago: where(estado == pago), read unpaged');
  const base = ctx.db.collection(COLECAO).where('estado', '==', ESTADO_PEDIDO.pago);

  let t0 = performance.now();
  const nPago = (await base.count().get()).data().count;
  console.log(`count(): ${nPago} pedidos at pago (${formatarMs(performance.now() - t0)})`);

  // 1. The read Step 2 would run (plus `ehSaida`, for the census), timed.
  let snap: QuerySnapshot | null = null;
  t0 = performance.now();
  try {
    snap = await base.select(...CAMPOS_DO_PEDIDO, 'ehSaida').get();
    const ms = performance.now() - t0;
    let bytes = 0;
    for (const d of snap.docs) bytes += tamanhoDoDocumento(d.ref.path, d.data());
    console.log(
      `classic read, projected, unpaged: ${snap.size} rows in ${formatarMs(ms)} ` +
        `(≈ ${formatarBytes(bytes)} of fields returned)`,
    );
  } catch (err) {
    if (!ctx.plano.isGrpcCodedError(err)) throw err;
    console.log(
      `FAIL  classic read, projected, unpaged: refused after ${formatarMs(performance.now() - t0)}: ` +
        `${err.code} ${err.message}`,
    );
  }

  // 2. Its plan, through the proxy (projection-less: an upper bound on memory).
  const rotulo = 'plan of estado == pago, unpaged (proxy, full documents)';
  const ex: Explicacao =
    nPago > LIMITE_DO_PROXY
      ? { plano: null, linhas: [], ms: 0, erro: null }
      : await explicar(ctx, 'estado == pago, unpaged', base);
  if (nPago > LIMITE_DO_PROXY) {
    console.log(
      `SKIP  ${rotulo}: ${nPago} rows > ${LIMITE_DO_PROXY}, too many full documents to hold here. ` +
        'The classic read above is the evidence; the plan is not.',
    );
  } else if (ex.plano === null) {
    console.log(
      ex.erro === null ? `EMPTY ${rotulo}: no rows, no plan` : `FAIL  ${rotulo}: ${ex.erro}`,
    );
  } else {
    const r = resumir(ctx, ex.plano);
    const v = julgarConsultaDoPago(
      r,
      ctx.plano.indiceRe('COLLECTION', COLECAO, ['estado ASC'], { prefixo: true }),
    );
    console.log(
      `${v.motivos.length === 0 ? 'PASS' : 'FAIL'}  ${rotulo} in ${formatarMs(ex.ms)}: ${descrever(r)}`,
    );
    for (const m of v.motivos) console.log(`      ✗ ${m}`);
    for (const a of v.avisos) console.log(`      ⚠ ${a}`);
    const sorts = ctx.plano.sortsQueCortam(ex.plano);
    if (sorts.length > 0) {
      console.log(
        `      ⚠ sort(s) that cut their input: ${sorts.map((s) => `${s.nome} (line ${s.linha})`).join(', ')}`,
      );
    }
    for (const no of ctx.plano.parseAccessNodes(ex.plano)) {
      if (no.boundLines.length > 0)
        console.log(`      ranges on ${no.identifier ?? no.type}: ${no.boundLines.join(' ')}`);
    }
  }

  if (snap === null) {
    console.log('Census, candidate reads and subcollection plans SKIPPED: the pago read failed.');
    return;
  }

  // 3. Census, through the audit's own `candidatoAuditoria`.
  const integracoes = await ctx.db.collection('integracao').get();
  const idsMl = new Set(integracoes.docs.filter((d) => ehContaMl(d.data())).map((d) => d.id));
  const censo = censoDoPago(
    snap.docs.map((d) => ({ id: d.id, dados: d.data() })),
    idsMl,
  );
  imprimirCenso(censo, idsMl.size);

  await baldesDaPropostaPorConta(ctx, censo, [...idsMl].sort());
  const leituras = await lerCandidatos(ctx, censo);
  await planosPorPai(ctx, censo, leituras);
}

function imprimirCenso(censo: CensoPago, contasMl: number): void {
  const fmt = (o: Record<string, number>) =>
    Object.entries(o)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ');
  console.log(`\nCensus of the ${censo.total} rows returned:`);
  console.log(
    `  rows the audit's in-memory test would reject (estado ≠ pago): ${censo.foraDoPago}` +
      (censo.foraDoPago === 0
        ? ' (the query returns nothing the test drops; the converse is the JSONL diff in Step 2)'
        : '  ✗ the query and the test DISAGREE'),
  );
  console.log(`  id formats: ${fmt(censo.formatosId)}`);
  console.log(`  ML contas: ${contasMl}; ML-at-pago candidates: ${censo.candidatos.length}`);
  console.log(`  candidates per conta: ${fmt(Object.fromEntries(censo.porConta))}`);
  console.log(`  ehSaida on candidates: ${fmt(censo.ehSaida)}`);
  console.log(`  conta ref spelling on candidates: ${fmt(censo.grafia)}`);
  console.log(
    `  candidates no (conta × ehSaida × spelling) equality reaches: ${censo.inalcancaveis}; ` +
      `with the canonical spelling only: ${censo.inalcancaveisSoCanonica}`,
  );
}

/**
 * The per-conta equality proposal, measured: explain its largest bucket and,
 * only if that rides an `(ehSaida, integracaoPedidoOuterRef, estado, …)` index
 * without reading beyond its result, `count()` every bucket against the census.
 */
async function baldesDaPropostaPorConta(
  ctx: Contexto,
  censo: CensoPago,
  contas: readonly string[],
): Promise<void> {
  titulo('pago: the per-conta equality proposal');
  const baldes = contas.flatMap((conta) =>
    [true, false].flatMap((ehSaida) =>
      (['canonica', 'nua'] as const).map((grafia) => ({
        conta,
        ehSaida,
        grafia,
        chave: chaveDeBalde(conta, ehSaida, grafia),
      })),
    ),
  );
  const consulta = (b: (typeof baldes)[number]) =>
    ctx.db
      .collection(COLECAO)
      .where('ehSaida', '==', b.ehSaida)
      .where('integracaoPedidoOuterRef', '==', refDaGrafia(b.conta, b.grafia))
      .where('estado', '==', ESTADO_PEDIDO.pago);

  const maior = [...baldes].sort(
    (a, b) => (censo.baldes.get(b.chave) ?? 0) - (censo.baldes.get(a.chave) ?? 0),
  )[0];
  if (maior === undefined || (censo.baldes.get(maior.chave) ?? 0) === 0) {
    console.log('No candidate sits in any bucket: nothing to explain, counts SKIPPED.');
    return;
  }
  const rotulo = `bucket ${maior.chave} (the largest)`;
  if ((censo.baldes.get(maior.chave) ?? 0) > LIMITE_DO_PROXY) {
    console.log(
      `SKIP  ${rotulo}: over ${LIMITE_DO_PROXY} rows for a full-document proxy; counts SKIPPED`,
    );
    return;
  }
  const ex = await explicar(ctx, rotulo, consulta(maior));
  if (ex.plano === null) {
    console.log(`FAIL  ${rotulo}: ${ex.erro ?? 'no rows, no plan'}; counts SKIPPED`);
    return;
  }
  const r = resumir(ctx, ex.plano);
  const v = julgarConsultaIndexada(
    r,
    ctx.plano.indiceRe(
      'COLLECTION',
      COLECAO,
      ['ehSaida ASC', 'integracaoPedidoOuterRef ASC', 'estado ASC'],
      { prefixo: true },
    ),
    'an (ehSaida, integracaoPedidoOuterRef, estado, …) index',
  );
  console.log(`${v.motivos.length === 0 ? 'PASS' : 'FAIL'}  ${rotulo}: ${descrever(r)}`);
  for (const m of v.motivos) console.log(`      ✗ ${m}`);
  if (v.motivos.length > 0) {
    console.log('Counts SKIPPED: each count() could scan beyond its bucket.');
    return;
  }

  const contados = new Map<string, number>();
  const t0 = performance.now();
  for (const b of baldes) contados.set(b.chave, (await consulta(b).count().get()).data().count);
  const diferencas = compararBaldes(censo.baldes, contados);
  const alcancados = [...contados.values()].reduce((a, b) => a + b, 0);
  const soCanonica = baldes
    .filter((b) => b.grafia === 'canonica')
    .reduce((s, b) => s + (contados.get(b.chave) ?? 0), 0);
  console.log(`${baldes.length} bucket count() calls in ${formatarMs(performance.now() - t0)}:`);
  console.log(
    `  the proposal reaches ${alcancados} of ${censo.candidatos.length} candidates ` +
      `(gap ${censo.candidatos.length - alcancados}); canonical spelling only: ${soCanonica} ` +
      `(gap ${censo.candidatos.length - soCanonica})`,
  );
  console.log(
    diferencas.length === 0
      ? '  every bucket count equals the census'
      : `  ✗ buckets where count() ≠ census: ${diferencas.map((d) => `${d.balde} ${d.contado}≠${d.esperado}`).join('; ')}`,
  );
}

/** Section C: the candidates' subcollection reads, half sequential, half through a pool of 16. */
async function lerCandidatos(
  ctx: Contexto,
  censo: CensoPago,
): Promise<Array<{ id: string; leitura: LeituraDeCandidato }>> {
  titulo('pago: candidate reads (pagamentos + pagamento per candidate)');
  const k = Math.min(ctx.opcoes.candidatos, censo.candidatos.length);
  const metade = Math.floor(k / 2);
  const sequenciais = censo.candidatos.slice(0, metade);
  const emPiscina = censo.candidatos.slice(metade, k);
  if (sequenciais.length === 0 || emPiscina.length === 0) {
    console.log(`Only ${censo.candidatos.length} candidate(s): too few to compare, SKIPPED.`);
    return [];
  }

  const lidas: Array<{ id: string; leitura: LeituraDeCandidato }> = [];
  let t0 = performance.now();
  for (const id of sequenciais) lidas.push({ id, leitura: await lerCandidato(ctx.db, id) });
  const msSequencial = performance.now() - t0;

  t0 = performance.now();
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(emPiscina, PISCINA, (id) =>
    lerCandidato(ctx.db, id),
  );
  const msPiscina = performance.now() - t0;
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
  resultados.forEach((r, i) => {
    const id = emPiscina[i];
    if (r?.status === 'fulfilled' && id !== undefined) lidas.push({ id, leitura: r.value });
  });

  const porCandidatoSeq = msSequencial / sequenciais.length;
  const porCandidatoPiscina = msPiscina / emPiscina.length;
  const latencias = lidas.slice(0, sequenciais.length).map((l) => l.leitura.ms);
  const total = censo.candidatos.length;
  console.log(
    formatarTabela([
      ['mode', 'candidates', 'wall', 'per candidate', `all ${total} at this rate`],
      [
        'sequential',
        String(sequenciais.length),
        formatarMs(msSequencial),
        `${porCandidatoSeq.toFixed(1)} ms (p50 ${formatarMs(percentil(latencias, 50))}, p95 ${formatarMs(percentil(latencias, 95))})`,
        formatarMs(porCandidatoSeq * total),
      ],
      [
        `pool of ${PISCINA}`,
        String(emPiscina.length),
        formatarMs(msPiscina),
        `${porCandidatoPiscina.toFixed(1)} ms (wall / n)`,
        formatarMs(porCandidatoPiscina * total),
      ],
    ]),
  );
  const comPlural = lidas.filter((l) => l.leitura.plural > 0).length;
  const comSingular = lidas.filter((l) => l.leitura.singular > 0).length;
  console.log(
    `  of ${lidas.length} read: ${comPlural} have pagamentos docs, ${comSingular} have pagamento docs`,
  );
  return lidas;
}

/** B5: does one pedido's subcollection read stay inside that pedido? */
async function planosPorPai(
  ctx: Contexto,
  censo: CensoPago,
  lidas: ReadonlyArray<{ id: string; leitura: LeituraDeCandidato }>,
): Promise<void> {
  titulo('pago: one candidate subcollection read, planned');
  const alvos: Array<{ sub: string; pais: string[] }> = [
    {
      sub: 'pagamentos',
      pais: lidas
        .filter((l) => l.leitura.plural > 0)
        .map((l) => l.id)
        .slice(0, 1),
    },
    {
      sub: 'pagamento',
      pais: lidas
        .filter((l) => l.leitura.singular > 0)
        .map((l) => l.id)
        .slice(0, 1),
    },
    // orderML is not read above; an ML pedido normally has its mirror, so try a few.
    { sub: 'orderML', pais: censo.candidatos.slice(0, 3) },
  ];
  for (const { sub, pais } of alvos) {
    if (pais.length === 0) {
      console.log(`EMPTY pedidos/{id}/${sub}: no candidate read above has one (unverified)`);
      continue;
    }
    let planejado = false;
    for (const [i, id] of pais.entries()) {
      const rotulo = `pedidos/{candidate ${i + 1}}/${sub}`;
      const ex = await explicar(ctx, rotulo, ctx.db.collection(COLECAO).doc(id).collection(sub));
      if (ex.erro !== null) {
        console.log(`FAIL  ${rotulo}: ${ex.erro}`);
        planejado = true;
        break;
      }
      if (ex.plano === null) continue;
      const r = resumir(ctx, ex.plano);
      const v = julgarLeituraPorPai(r);
      const rotuloVeredicto = { contida: 'PASS', 'varre-alem': 'FAIL', 'nao-provada': 'UNPROVEN' }[
        v.veredicto
      ];
      console.log(`${rotuloVeredicto.padEnd(5)} ${rotulo} (${v.detalhe}): ${descrever(r)}`);
      planejado = true;
      break;
    }
    if (!planejado)
      console.log(`EMPTY pedidos/{id}/${sub}: the candidates tried have none (unverified)`);
  }
}

/* --------------------------------- walk ---------------------------------- */

interface Variante {
  nome: string;
  pagina: number;
  campos: readonly string[] | null;
  faixas: readonly FaixaDeChave[];
  concorrencia: number;
}

/**
 * Walks one range page by page, up to `limite` documents, into `medida`.
 *
 * Sizing each page is the probe's own CPU, not walk time. With `adiados: null`
 * (a sequential variant) it runs inline and is added to `cpu.ms` for
 * {@link tempoDaCaminhada} to subtract — exact there, since no read is in flight
 * meanwhile. Under concurrency it would overlap other workers' reads, so the
 * pages are kept in `adiados` instead and sized after the timer stops.
 */
async function caminharFaixa(
  ctx: Contexto,
  v: Variante,
  faixa: FaixaDeChave,
  limite: number,
  medida: MedidaDeCaminhada,
  cpu: { ms: number },
  adiados: QueryDocumentSnapshot[][] | null,
): Promise<void> {
  let cursor: QueryDocumentSnapshot | null = null;
  let lidos = 0;
  while (lidos < limite) {
    const tamanho = Math.min(v.pagina, limite - lidos);
    const t0 = performance.now();
    const snap = await consultaDaFaixa(ctx.db, faixa, tamanho, cursor, v.campos).get();
    medida.msPorPagina.push(performance.now() - t0);
    medida.paginas += 1;
    medida.docs += snap.size;
    lidos += snap.size;
    if (adiados !== null) {
      adiados.push(snap.docs);
    } else {
      const t1 = performance.now();
      for (const d of snap.docs) medida.bytes += tamanhoDoDocumento(d.ref.path, d.data());
      cpu.ms += performance.now() - t1;
    }
    if (snap.size < tamanho) break;
    cursor = snap.docs[snap.docs.length - 1] ?? null;
  }
}

async function secaoCaminhada(ctx: Contexto): Promise<void> {
  titulo(`walk: bare walk throughput, up to ${ctx.opcoes.docs} pedidos per variant`);
  const [s0, s1, s2, s3] = FATIAS_SEQUENCIAIS;
  if (s0 === undefined || s1 === undefined || s2 === undefined || s3 === undefined) {
    throw new Error('FATIAS_SEQUENCIAIS must hold four slices.');
  }
  const variantes: Variante[] = [
    {
      nome: 'seq, page 300, ml-pedido-pago projection',
      pagina: 300,
      campos: CAMPOS_DO_PEDIDO,
      faixas: [s0],
      concorrencia: 1,
    },
    {
      nome: 'seq, page 300, pedido-itens-chaves projection',
      pagina: 300,
      campos: CAMPOS_PLANO,
      faixas: [s1],
      concorrencia: 1,
    },
    {
      nome: 'seq, page 300, full documents',
      pagina: 300,
      campos: null,
      faixas: [s2],
      concorrencia: 1,
    },
    {
      nome: 'seq, page 1000, ml-pedido-pago projection',
      pagina: 1000,
      campos: CAMPOS_DO_PEDIDO,
      faixas: [s3],
      concorrencia: 1,
    },
    {
      nome: '16 ranges × 8 workers, page 300, ml-pedido-pago projection',
      pagina: 300,
      campos: CAMPOS_DO_PEDIDO,
      faixas: faixasDaFatiaParalela(),
      concorrencia: 8,
    },
  ];

  const linhas: string[][] = [
    [
      'variant',
      'slice',
      'docs',
      'pages',
      'wall',
      'docs/s',
      'p50/page',
      'p95/page',
      '≈ data',
      'whole collection',
    ],
  ];
  for (const v of variantes) {
    const medida: MedidaDeCaminhada = {
      variante: v.nome,
      docs: 0,
      paginas: 0,
      ms: 0,
      msPorPagina: [],
      bytes: 0,
    };
    const cpu = { ms: 0 };
    // A concurrent variant holds its (projected) pages until the timer stops.
    const adiados: QueryDocumentSnapshot[][] | null = v.concorrencia > 1 ? [] : null;
    const porFaixa = Math.ceil(ctx.opcoes.docs / v.faixas.length);
    console.log(`… ${v.nome}`);
    const t0 = performance.now();
    const { primeiraFalha } = await emPiscinaOrdenada(v.faixas, v.concorrencia, (faixa) =>
      caminharFaixa(ctx, v, faixa, porFaixa, medida, cpu, adiados),
    );
    if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    medida.ms = tempoDaCaminhada(performance.now() - t0, cpu.ms, v.concorrencia);
    for (const pagina of adiados ?? []) {
      for (const d of pagina) medida.bytes += tamanhoDoDocumento(d.ref.path, d.data());
    }
    const r = resumirCaminhada(medida, ctx.totalDaColecao);
    const primeira = v.faixas[0];
    const ultima = v.faixas[v.faixas.length - 1];
    linhas.push([
      v.nome,
      primeira !== undefined && ultima !== undefined
        ? rotuloFaixa({ de: primeira.de, ate: ultima.ate })
        : '-',
      String(medida.docs),
      String(medida.paginas),
      formatarMs(medida.ms),
      r.docsPorSegundo.toFixed(0),
      formatarMs(r.p50),
      formatarMs(r.p95),
      formatarBytes(medida.bytes),
      r.estimativaMs === null ? '(run `ranges` for the total)' : formatarMs(r.estimativaMs),
    ]);
  }
  console.log(`\n${formatarTabela(linhas)}`);
}

/* --------------------------------- main ---------------------------------- */

async function main(argv: readonly string[]): Promise<void> {
  const opcoes = lerArgsMedicao(argv);
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    throw new MigrationArgError(
      'FIRESTORE_EMULATOR_HOST is set: the probe measures a real Enterprise database, not an emulator.',
    );
  }
  const plano = await carregarModuloDoPlano();
  const db = migrationDb(opcoes.projectId, opcoes.serviceAccountPath ?? undefined);

  const outDir = resolve(process.cwd(), 'out');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const arquivoDePlanos = resolve(outDir, `${stamp}-medir-pedidos-planos.txt`);
  writeFileSync(arquivoDePlanos, `medir:pedidos --project ${opcoes.projectId}\n`);
  const ctx: Contexto = { db, plano, opcoes, arquivoDePlanos, totalDaColecao: null };

  console.log(
    `[medir:pedidos] project=${opcoes.projectId} database=${process.env.FIREBASE_DATABASE_ID?.trim() || 'default'} ` +
      `sections=${[...opcoes.secoes].join(',')} docs=${opcoes.docs} candidates=${opcoes.candidatos}`,
  );
  console.log(`[medir:pedidos] READ-ONLY. Every plan goes to ${arquivoDePlanos}`);

  // Enterprise refuses classic explain; Standard accepts it. Every verdict here
  // reads an Enterprise plan, so a Standard database is refused up front.
  if ((await plano.explainClassico(db.collection(COLECAO).limit(1))) !== null) {
    throw new MigrationArgError(
      `${opcoes.projectId}: classic explain was ACCEPTED, so this is Firestore Standard. ` +
        'The probe judges Enterprise plans only; run it on the Enterprise copy.',
    );
  }

  const inicio = performance.now();
  if (opcoes.secoes.has('ranges')) await secaoFaixas(ctx);
  if (opcoes.secoes.has('pago')) await secaoPago(ctx);
  if (opcoes.secoes.has('walk')) await secaoCaminhada(ctx);
  console.log(
    `\n[medir:pedidos] done in ${formatarMs(performance.now() - inicio)}; plans in ${arquivoDePlanos}`,
  );
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof MigrationArgError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  }
}
