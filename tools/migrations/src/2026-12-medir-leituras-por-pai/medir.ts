/* eslint-disable no-console -- a CLI probe: stdout is what the operator pastes back */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FieldPath, type Firestore, type Query } from 'firebase-admin/firestore';
import { migrationDb } from '../admin';
import { MigrationArgError, isMainModule } from '../runner';
import {
  formatarBytes,
  formatarMs,
  formatarTabela,
  percentil,
} from '../2026-12-medir-caminhadas-pedidos/medicao';
import { ALVOS, type Alvo } from './alvos';
import {
  ROTULO,
  codigoDeSaida,
  julgarLeituraPorPai,
  lerArgs,
  type Julgamento,
  type LeitorDePlano,
  type OpcoesDaSonda,
  type Veredicto,
} from './julgamento';

/**
 * `medir:leituras-por-pai` — a READ-ONLY probe (runbook:
 * `medir-leituras-por-pai.README.md`). It writes nothing to Firestore and has no
 * `--apply`.
 *
 * For every runtime read of ONE parent's subcollection in `alvos.ts` it asks
 * whether the read stays inside that parent, three ways:
 *  1. the CLASSIC read the app sends, through its pipeline PROXY
 *     (`db.pipeline().createFrom(query)`, explained with `analyze`): which index
 *     it rides, and how many rows it reads for what it returns;
 *  2. the same read as a pipeline WITHOUT the implicit `__name__` sort
 *     (`db.pipeline().collection(path)`) — the code-only alternative, for the
 *     reads whose shape has no clause a pipeline would have to carry;
 *  3. the classic read's own wall clock, `--reps` sequential `get()`s — the
 *     only evidence of the real request, since Enterprise refuses classic
 *     `explain()` and a proxy plan is the planner's answer for the PIPELINE.
 * Each parent is found through the subcollection's COLLECTION_GROUP key index:
 * one row, from a key bound at `<parent>/!` — a seek, not a scan.
 *
 * The controls (`papel: 'controle'`) are reads the problem does NOT apply to —
 * a subcollection with only a COLLECTION-scope key index (`itens`), one with
 * no key index at all — read under a parent the targets already found. They
 * show what a per-parent read costs when no COLLECTION_GROUP key index competes
 * for it, which is what each candidate fix would restore.
 *
 *   pnpm --filter @delfrance/migrations medir:leituras-por-pai --project <id>
 *        [--only pagamentos,orderML] [--reps 3] [--plans]
 *
 * Exit code (`codigoDeSaida`): 1 when any TARGET's classic read FAILs, 2 when
 * none does but one could not be judged, 0 only when every measured target
 * stayed inside its parent. After a fix, the run is the gate that it holds.
 */

/** The slice of `explainPlan.mjs` this probe uses beyond the verdict's. */
interface ModuloDoPlano extends LeitorDePlano {
  explainClassico(consulta: Query): Promise<unknown>;
  isGrpcCodedError(err: unknown): err is Error & { code: number };
}
const FUNCOES_DO_PLANO = [
  'parseAccessNodes',
  'indicesUsados',
  'contadoresDoCabecalho',
  'filtrosResiduaisSobre',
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

interface Contexto {
  db: Firestore;
  plano: ModuloDoPlano;
  opcoes: OpcoesDaSonda;
  arquivoDePlanos: string;
}

/** What one explained execution gave back. */
interface Explicacao {
  plano: string | null;
  linhas: number;
  ms: number;
  erro: string | null;
}

function guardarPlano(ctx: Contexto, rotulo: string, plano: string): void {
  appendFileSync(ctx.arquivoDePlanos, `\n===== ${rotulo} =====\n${plano}\n`);
  if (ctx.opcoes.imprimirPlanos) console.log(`\n----- plan: ${rotulo} -----\n${plano}`);
}

/**
 * One explain-analyze. A server rejection is reported; anything else rethrows
 * (root CLAUDE.md rule 6). A 0-row execution carries no plan (`plano: null`).
 */
async function explicar(
  ctx: Contexto,
  rotulo: string,
  executar: () => Promise<{ explainStats?: { text?: string }; results: readonly unknown[] }>,
): Promise<Explicacao> {
  const t0 = performance.now();
  try {
    const snap = await executar();
    const texto = snap.explainStats?.text ?? '';
    const plano = texto.trim() === '' ? null : texto;
    if (plano !== null) guardarPlano(ctx, rotulo, plano);
    return { plano, linhas: snap.results.length, ms: performance.now() - t0, erro: null };
  } catch (err) {
    if (!ctx.plano.isGrpcCodedError(err)) throw err;
    return {
      plano: null,
      linhas: 0,
      ms: performance.now() - t0,
      erro: `${err.code} ${err.message}`,
    };
  }
}

const EXPLICAR = { explainOptions: { mode: 'analyze', outputFormat: 'text' } } as const;

/** Group rows read to find parents: the first is a target's, the rest spares for the controls. */
const LINHAS_DA_DESCOBERTA = 20;

/**
 * The distinct parents of the first `<pai>/{id}/<sub>` documents in key order,
 * through the group's key index from the bound `<pai>/!/<sub>/!` — `!` sorts
 * below every id character the corpus uses — so the read seeks and returns
 * {@link LINHAS_DA_DESCOBERTA} rows at most. Rows past `<pai>` are dropped;
 * empty when no `<pai>` parent holds one.
 */
async function paisComDocumentos(db: Firestore, alvo: Alvo): Promise<string[]> {
  const snap = await db
    .collectionGroup(alvo.sub)
    .where(FieldPath.documentId(), '>=', db.doc(`${alvo.pai}/!/${alvo.sub}/!`))
    .limit(LINHAS_DA_DESCOBERTA)
    .select()
    .get();
  const ids: string[] = [];
  for (const d of snap.docs) {
    const pai = d.ref.parent.parent;
    if (pai === null || pai.parent.path !== alvo.pai) continue;
    if (!ids.includes(pai.id)) ids.push(pai.id);
  }
  return ids;
}

interface Linha {
  alvo: Alvo;
  paiId: string | null;
  classico: Julgamento | null;
  classicoErro: string | null;
  semOrdem: Julgamento | null;
  semOrdemErro: string | null;
  tempos: number[];
  docs: number | null;
}

function descrever(j: Julgamento): string {
  const n = (v: number | null) => (v === null ? '?' : String(v));
  const onde = [
    ...j.indices,
    ...j.fontes.map((f) => `TableScan ${f}`),
    ...j.particoes.map((p) => `partition ${p}`),
  ];
  return (
    `returned ${n(j.retornadas)}, index rows ${n(j.linhasDeIndice)}, entity rows ${n(j.linhasDeEntidade)}, ` +
    `bytes read ${j.bytesLidos === null ? '?' : formatarBytes(j.bytesLidos)}, read units ${n(j.unidadesDeLeitura)} — ` +
    `${onde.length === 0 ? '(no index, no source printed)' : onde.join(' | ')}`
  );
}

async function medirAlvo(ctx: Contexto, alvo: Alvo, paiId: string): Promise<Linha> {
  const pai = `${alvo.pai}/${paiId}`;
  const caminho = `${pai}/${alvo.sub}`;
  const consulta = alvo.forma.consulta(ctx.db.collection(caminho));
  const linha: Linha = {
    alvo,
    paiId,
    classico: null,
    classicoErro: null,
    semOrdem: null,
    semOrdemErro: null,
    tempos: [],
    docs: null,
  };

  const rotulo = `${alvo.pai}/{id}/${alvo.sub} — ${alvo.forma.rotulo}`;
  const classico = await explicar(ctx, `${rotulo} [classic proxy]`, () =>
    ctx.db.pipeline().createFrom(consulta).execute(EXPLICAR),
  );
  if (classico.erro !== null) linha.classicoErro = classico.erro;
  else if (classico.plano === null) linha.classicoErro = '0 rows: no plan';
  else linha.classico = julgarLeituraPorPai(classico.plano, alvo.sub, pai, ctx.plano);
  report(
    `${alvo.papel === 'controle' ? 'control ' : ''}${rotulo} [classic proxy]`,
    linha.classico,
    linha.classicoErro,
  );

  if (alvo.forma.semOrdem !== null) {
    const semOrdem = alvo.forma.semOrdem;
    const r = await explicar(ctx, `${rotulo} [pipeline, no sort]`, () =>
      semOrdem(ctx.db.pipeline().collection(caminho)).execute(EXPLICAR),
    );
    if (r.erro !== null) linha.semOrdemErro = r.erro;
    else if (r.plano === null) linha.semOrdemErro = '0 rows: no plan';
    else linha.semOrdem = julgarLeituraPorPai(r.plano, alvo.sub, pai, ctx.plano);
    report(`${rotulo} [pipeline, no sort]`, linha.semOrdem, linha.semOrdemErro);
  }

  for (let i = 0; i < ctx.opcoes.repeticoes; i += 1) {
    const t0 = performance.now();
    const snap = await consulta.get();
    linha.tempos.push(performance.now() - t0);
    linha.docs = snap.size;
  }
  return linha;
}

function report(rotulo: string, j: Julgamento | null, erro: string | null): void {
  if (j === null) {
    console.log(`UNPROVEN ${rotulo}: ${erro ?? 'no plan'}`);
    return;
  }
  console.log(`${ROTULO[j.veredicto].padEnd(8)} ${rotulo} (${j.detalhe}): ${descrever(j)}`);
}

function celula(j: Julgamento | null, erro: string | null): string {
  if (j === null) return erro === null ? '-' : 'UNPROVEN';
  const lidas = Math.max(j.linhasDeIndice ?? 0, j.linhasDeEntidade ?? 0);
  return `${ROTULO[j.veredicto]} ${lidas}/${j.retornadas ?? '?'}`;
}

/* --------------------------------- main ---------------------------------- */

async function main(argv: readonly string[]): Promise<void> {
  const opcoes = lerArgs(
    argv,
    ALVOS.map((a) => a.sub),
  );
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
  const arquivoDePlanos = resolve(outDir, `${stamp}-medir-leituras-por-pai-planos.txt`);
  writeFileSync(arquivoDePlanos, `medir:leituras-por-pai --project ${opcoes.projectId}\n`);
  const ctx: Contexto = { db, plano, opcoes, arquivoDePlanos };

  console.log(
    `[medir:leituras-por-pai] project=${opcoes.projectId} database=${process.env.FIREBASE_DATABASE_ID?.trim() || 'default'} ` +
      `reps=${opcoes.repeticoes}${opcoes.apenas === null ? '' : ` only=${[...opcoes.apenas].join(',')}`}`,
  );
  console.log(`[medir:leituras-por-pai] READ-ONLY. Every plan goes to ${arquivoDePlanos}`);

  // Enterprise refuses classic explain; Standard accepts it. Every verdict here
  // reads an Enterprise plan, so a Standard database is refused up front.
  if ((await plano.explainClassico(db.collection('pedidos').limit(1))) !== null) {
    throw new MigrationArgError(
      `${opcoes.projectId}: classic explain was ACCEPTED, so this is Firestore Standard. ` +
        'The probe judges Enterprise plans only; run it on the Enterprise copy.',
    );
  }

  const linhas: Linha[] = [];
  /** Parents the targets found, per parent collection — where the controls read. */
  const paisAchados = new Map<string, string[]>();
  const selecionados = ALVOS.filter((a) => opcoes.apenas === null || opcoes.apenas.has(a.sub));

  console.log('\n=== targets: one parent each, found through the group key index ===');
  const descobertas = new Map<string, string[]>();
  for (const alvo of selecionados.filter((a) => a.papel === 'alvo')) {
    const chave = `${alvo.pai}/${alvo.sub}`;
    const pais = descobertas.get(chave) ?? (await paisComDocumentos(db, alvo));
    descobertas.set(chave, pais);
    const paiId = pais[0] ?? null;
    if (paiId === null) {
      console.log(`EMPTY    ${alvo.pai}/{id}/${alvo.sub}: no such document in this database`);
      linhas.push({
        alvo,
        paiId: null,
        classico: null,
        classicoErro: 'no parent found',
        semOrdem: null,
        semOrdemErro: null,
        tempos: [],
        docs: null,
      });
      continue;
    }
    paisAchados.set(alvo.pai, [...(paisAchados.get(alvo.pai) ?? []), ...pais]);
    linhas.push(await medirAlvo(ctx, alvo, paiId));
  }

  console.log('\n=== controls: no COLLECTION_GROUP key index competes ===');
  for (const alvo of selecionados.filter((a) => a.papel === 'controle')) {
    // A parent with none of the control's documents returns 0 rows, and a 0-row
    // execution carries no plan: try a few parents the targets found.
    const candidatos = [...new Set(paisAchados.get(alvo.pai) ?? [])].slice(0, 5);
    let medida: Linha | null = null;
    for (const paiId of candidatos) {
      const l = await medirAlvo(ctx, alvo, paiId);
      medida = l;
      if (l.classico !== null) break;
    }
    if (medida === null) {
      console.log(
        `EMPTY    control ${alvo.pai}/{id}/${alvo.sub}: no target found a ${alvo.pai} parent`,
      );
      continue;
    }
    linhas.push(medida);
  }

  const tabela: string[][] = [
    [
      'role',
      'read',
      'classic proxy (rows read/returned)',
      'pipeline, no sort',
      'classic get p50',
      'max',
      'docs',
    ],
  ];
  for (const l of linhas) {
    const p50 = percentil(l.tempos, 50);
    tabela.push([
      l.alvo.papel,
      `${l.alvo.pai}/{id}/${l.alvo.sub} ${l.alvo.forma.rotulo}`,
      celula(l.classico, l.classicoErro),
      l.alvo.forma.semOrdem === null ? '(n/a)' : celula(l.semOrdem, l.semOrdemErro),
      formatarMs(p50),
      formatarMs(l.tempos.length === 0 ? null : Math.max(...l.tempos)),
      l.docs === null ? '-' : String(l.docs),
    ]);
  }
  console.log(`\n${formatarTabela(tabela)}`);
  console.log(
    'PASS* = read more rows than it returned, all inside the parent’s partition ' +
      '(a sort or filter over its own documents, not a scan beyond it).',
  );

  // The gate counts the TARGETS' classic reads only (`codigoDeSaida`).
  const doAlvo = linhas.filter((l) => l.alvo.papel === 'alvo');
  const veredicto = (l: Linha): Veredicto => l.classico?.veredicto ?? 'nao-provada';
  const medidas = doAlvo.filter((l) => l.paiId !== null);
  const contar = (...vs: Veredicto[]) => medidas.filter((l) => vs.includes(veredicto(l))).length;
  const naoProvadas = medidas.filter((l) => veredicto(l) === 'nao-provada');
  console.log(
    `\n[medir:leituras-por-pai] ${medidas.length} target read(s) measured: ` +
      `${contar('varre-o-grupo', 'varre-alem')} scan beyond their parent, ` +
      `${naoProvadas.length} UNPROVEN, ${contar('contida-com-sobra')} PASS*, ${contar('contida')} PASS; ` +
      `${doAlvo.length - medidas.length} EMPTY (no documents anywhere, nothing to scan). Plans in ${arquivoDePlanos}`,
  );
  const codigo = codigoDeSaida(
    doAlvo.map((l) => ({ vazio: l.paiId === null, veredicto: l.classico?.veredicto ?? null })),
  );
  if (codigo === 2) {
    console.log(
      `[medir:leituras-por-pai] INCOMPLETE (exit 2): ${
        naoProvadas.length === 0
          ? 'no target read was measured'
          : `${naoProvadas
              .map((l) => `${l.alvo.pai}/{id}/${l.alvo.sub} ${l.alvo.forma.rotulo}`)
              .join('; ')} could not be judged`
      }. This run is not a pass.`,
    );
  }
  if (codigo !== 0) process.exitCode = codigo;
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
