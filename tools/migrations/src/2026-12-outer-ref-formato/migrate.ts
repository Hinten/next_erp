import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { Andamento, caminharEscrevendo, type PaginaPlanejada } from '../caminhada';
import {
  escritasDe,
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
  type UpdateGuardado,
} from '../runner';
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
 *     --project <id> --apply [--escritas 96]   # write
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
 * downtime. The walk goes through `caminharEscrevendo` (`../caminhada.ts`): the
 * next page is read while this one's writes run, and ONE pool of `--escritas`
 * guarded writes (default 96; it was 16 per page) serves every page. Each page
 * is still logged in walk order once its writes settled.
 *
 * ⚠️ A write fires every trigger watching the document once the functions are
 * deployed. Run it BEFORE the functions deploy — see the runbook.
 */

const PAGE_SIZE = 300;

/** How many sample paths the report prints per `desconhecido` motivo. */
const AMOSTRAS = 5;

/** `--target a,b` → those targets, in walk order; none → all. */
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
    .limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const q: Query = cursor ? base.startAfter(cursor) : base;
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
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

/**
 * `--report-only`: classify everything, write and log nothing, print the census
 * per target × field. This is what decides the window slot — how many values
 * are actually off-format, where, and which `desconhecido` need a human before
 * anything is written.
 */
async function runReport(ctx: MigrationContext, alvos: readonly Alvo[]): Promise<MigrationSummary> {
  const linhas = ['[outer-ref-formato] REPORT'];
  let docsScanned = 0;

  for (const alvo of alvos) {
    const inicio = performance.now();
    const bloqueados = camposBloqueados(alvo);
    const tallies = new Map(alvo.campos.map((c) => [c.caminho, novoTally()]));
    let doAlvo = 0;

    for await (const docs of paginas(ctx, alvo)) {
      for (const doc of docs) {
        doAlvo += 1;
        docsScanned += 1;
        const { observacoes } = planejarDocumento(alvo.campos, doc.data(), bloqueados);
        for (const o of observacoes) {
          const tally = tallies.get(o.campo);
          if (tally) registrar(tally, doc.ref.path, o);
        }
      }
    }

    const segundos = ((performance.now() - inicio) / 1000).toFixed(1);
    linhas.push(`  ${alvo.colecao} (${alvo.escopo}) — ${doAlvo} documento(s), ${segundos} s`);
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

  // eslint-disable-next-line no-console -- the report IS the deliverable
  console.log(linhas.join('\n'));
  return { docsScanned, docsChanged: 0 };
}

// ------------------------------------------------------- dry-run / --apply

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

/** Exported for `migrate.test.ts`; the entrypoint guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const alvos = resolverAlvos(ctx.args.targets);
  if (ctx.reportOnly) return runReport(ctx, alvos);

  let docsScanned = 0;
  let docsChanged = 0;
  let docsComPatch = 0;
  let conflitos = 0;
  let avisos = 0;
  let retidos = 0;
  const resumo: string[] = [];

  for (const alvo of alvos) {
    const bloqueados = camposBloqueados(alvo);
    let doAlvo = 0;
    let mudadosDoAlvo = 0;

    const andamento = new Andamento({ rotulo: `outer-ref-formato ${alvo.colecao}` });
    await caminharEscrevendo(
      paginas(ctx, alvo),
      (docs): PaginaPlanejada<UpdateGuardado, boolean> => {
        const registros: Registro[] = [];
        const itens: UpdateGuardado[] = [];

        for (const doc of docs) {
          docsScanned += 1;
          andamento.lidos += 1;
          doAlvo += 1;
          const data = doc.data();
          const plano = planejarDocumento(alvo.campos, data, bloqueados);

          for (const o of plano.observacoes) {
            if (o.veredito.tipo === 'normalizavel' && bloqueados.has(o.campo)) retidos += 1;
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
          docsComPatch += 1;
          registros.push({ tipo: 'escrita', path: doc.ref.path, campos, item: itens.length });
          itens.push({ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime });
        }

        return {
          escritas: itens,
          // Log the page in walk order once its writes settled — `caminharEscrevendo`
          // rethrows a fault only after every planned page is logged.
          emitir: (resultados) => {
            // Log the page in walk order BEFORE surfacing a fault, so the JSONL records
            // every write that did land. A write that faulted or never started is not
            // logged — the pass is idempotent, a re-run re-reads it.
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
                  r.campos.map((c) => c.campo).join(','),
                  null,
                  'corrida: documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito',
                );
                continue;
              }
              for (const c of r.campos) ctx.sink.change(r.path, c.campo, c.de, c.para);
              docsChanged += 1;
              andamento.escritos += 1;
              mudadosDoAlvo += 1;
            }
          },
        };
      },
      (item: UpdateGuardado) => ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime),
      { escritas: escritasDe(ctx), andamento, medirEscritas: ctx.apply },
    );

    resumo.push(
      `  ${alvo.colecao.padEnd(24)} ${String(doAlvo).padStart(8)} lidos  ${String(mudadosDoAlvo).padStart(8)} escritos`,
    );
  }

  const bloqueadosTodos = alvos.flatMap((a) =>
    [...camposBloqueados(a)].map((c) => `${a.colecao}.${c}`),
  );
  // eslint-disable-next-line no-console -- operator-facing run summary
  console.log(
    [
      `[outer-ref-formato] ${docsScanned} documento(s) lidos; ${docsComPatch} precisam de escrita; ` +
        `${docsChanged} ${ctx.apply ? 'escritos' : 'seriam escritos (dry-run)'}.`,
      ...resumo,
      `  valores desconhecidos (não alterados): ${avisos}${avisos > 0 ? ' — procure "skip" no JSONL' : ''}`,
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
  runMigration('outer-ref-formato', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
