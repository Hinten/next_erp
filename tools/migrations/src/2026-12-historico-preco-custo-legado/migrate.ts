import {
  FieldPath,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import {
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  parseArgs,
  runMigration,
} from '../runner';
import {
  type ColecaoLegada,
  COLECAO_ALVO,
  COLECOES_LEGADAS,
  type Decisao,
  decidir,
  type Modo,
  type PlanoLinha,
  planLinha,
  resolverModo,
  type Veredito,
} from './transform';

/**
 * #649 — carry the legacy `historicoDePrecos`/`historicoDeCusto` rows into
 * `historicoDeModificacoes` (so the "Histórico de preço/custo" button shows the
 * Flutter era), then delete the legacy rows that were converted. Two runs, in
 * this order — the purge reads targets the converter already COMMITTED:
 *
 *   pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado \
 *     --project <id> --report-only                   # census (converter view)
 *   pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado \
 *     --project <id> [--apply]                       # convert
 *   pnpm --filter @delfrance/migrations migrate:historico-preco-custo-legado \
 *     --project <id> --target purgar [--report-only | --apply]   # purge
 *
 * See `transform.ts` for the entry shape and every verdict, and
 * `historico-preco-custo-legado.README.md` for when to run it and how to verify.
 *
 * ---- ⚠️ WHEN. After the FINAL import, never before: the rows exist in the new
 * project only once the export lands, and the legacy app keeps writing the
 * source project until the window switches it off (root `CLAUDE.md` rule 8).
 * Nothing in this repo reads or writes the legacy rows, so neither run needs the
 * freeze — both can run once the apps are back on.
 *
 * ---- Cost: two COLLECTION-GROUP walks paged by document key, riding the
 * declared key indexes `historicoDePrecos(__name__ ASC)` and
 * `historicoDeCusto(__name__ ASC)` (`key-walks.json`, #1895) — without them every
 * page re-scans the whole group on Enterprise. Per page, two `getAll`s of point
 * reads (index-free): the distinct parent produtos (masked to one field — only
 * existence matters, and each produto is read once per run), and the target
 * entries of the rows that convert.
 *
 * ---- Writes. Converter: one full `set` per entry at its deterministic id
 * (`BatchWriter.set`, 400 per batch) — idempotent, a re-run rewrites the same
 * bytes, and an identical stored target is not rewritten at all (`ja-convertido`).
 * Purge: one atomic batch of deletes per page (`commitAtomic`, ≤ 300 ops). ⚠️
 * `BatchWriter` deliberately has no `delete` because a produto or estoque delete
 * cascades through a trigger. These two subcollections have NO trigger — nothing
 * in `apps/functions` listens on them or on `historicoDeModificacoes` — so a
 * delete here removes exactly the row named and fires nothing. Every deleted
 * row's full data goes to the JSONL first, so the apply log is also its backup.
 *
 * ---- Rule 7. Tier 0. The converter's entry is derived from the legacy row
 * alone (immutable: nothing writes it) at an id no other writer uses — the
 * trigger writes `historicoDeModificacoes` under CloudEvent ids. The purge's
 * check-then-delete cannot lose a race that matters: the only writers that could
 * move its inputs are the produto delete cascade (which deletes the legacy row
 * too) and the TTL policy (which never touches `precos`/`custo` rows — they carry
 * no `expiraEm`). Run live, the one residual is a produto deleted between this
 * run's existence read and its write: the converter then leaves one invisible
 * entry under a produto that no longer exists.
 */

export const PAGE_SIZE = 300;

/**
 * The one field a parent-produto read fetches. Only `exists` is used; the mask
 * keeps the read to one small field instead of the whole produto (fotos,
 * precos, integrações…).
 */
export const CAMPO_DE_EXISTENCIA = 'ultimaModificacao';

/** Above this many rows of one produto, the button (`limit(100)`, newest first) shows only part. */
export const LIMITE_DO_BOTAO = 100;

const NOME = 'historico-preco-custo-legado';

/** `--target` → the mode, or a `MigrationArgError`. */
export function modoDe(targets: readonly string[]): Modo {
  const modo = resolverModo(targets);
  if (typeof modo === 'object') throw new MigrationArgError(modo.erro);
  return modo;
}

/** A page read, SETTLED: a prefetch must never surface as an unhandled rejection. */
type Leitura = { snap: QuerySnapshot } | { falha: unknown };

function lerPagina(
  db: Firestore,
  colecao: ColecaoLegada,
  cursor: QueryDocumentSnapshot | undefined,
): Promise<Leitura> {
  let q: Query = db.collectionGroup(colecao).orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
  if (cursor) q = q.startAfter(cursor);
  // Recorded, never swallowed: rethrown at the `await` that consumes it.
  return q.get().then(
    (snap): Leitura => ({ snap }),
    (falha: unknown): Leitura => ({ falha }),
  );
}

/**
 * Page one legacy COLLECTION GROUP by document key, prefetching page k+1 while
 * the caller processes page k (the `historico-estoque-v2` shape). Key order is
 * path order, so one produto's rows are contiguous. The cursor is page k's last
 * key: a purge deleting page k does not move it.
 */
export async function* pagesByDocId(
  db: Firestore,
  colecao: ColecaoLegada,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let proxima = lerPagina(db, colecao, undefined);
  for (;;) {
    const leitura = await proxima;
    if ('falha' in leitura) throw leitura.falha;
    const { snap } = leitura;
    if (snap.empty) return;
    const ultima = snap.size < PAGE_SIZE;
    if (!ultima) proxima = lerPagina(db, colecao, snap.docs[snap.docs.length - 1]);
    yield snap.docs;
    if (ultima) return;
  }
}

interface Linha {
  doc: QueryDocumentSnapshot;
  data: unknown;
  plano: PlanoLinha;
  decisao: Decisao;
}

const caminhoDoAlvo = (produtoId: string, alvoId: string): string =>
  `produtos/${produtoId}/${COLECAO_ALVO}/${alvoId}`;

/**
 * Every page of one collection, decided. Reads the parent produtos the page
 * names that this run has not read yet (`existe`, run-scoped), then the targets
 * of the rows that convert under a live produto — one `getAll` each, none when
 * the page needs nothing.
 */
async function* linhasDecididas(
  ctx: MigrationContext,
  colecao: ColecaoLegada,
  modo: Modo,
  existe: Map<string, boolean>,
): AsyncGenerator<Linha[]> {
  const { db } = ctx;
  for await (const docs of pagesByDocId(db, colecao)) {
    const lidas = docs.map((doc) => {
      const data: unknown = doc.data();
      return { doc, data, plano: planLinha(colecao, doc.ref.path, data) };
    });

    const faltando = new Set<string>();
    for (const { plano } of lidas) {
      if (plano.produtoId !== null && !existe.has(plano.produtoId)) faltando.add(plano.produtoId);
    }
    if (faltando.size > 0) {
      const snaps = await db.getAll(...[...faltando].map((id) => db.doc(`produtos/${id}`)), {
        fieldMask: [CAMPO_DE_EXISTENCIA],
      });
      for (const snap of snaps) existe.set(snap.ref.id, snap.exists);
    }

    const alvos: string[] = [];
    for (const { plano } of lidas) {
      if (plano.tipo === 'converter' && existe.get(plano.produtoId) === true) {
        alvos.push(caminhoDoAlvo(plano.produtoId, plano.alvoId));
      }
    }
    const armazenados = new Map<string, unknown>();
    if (alvos.length > 0) {
      const snaps = await db.getAll(...alvos.map((p) => db.doc(p)));
      for (const snap of snaps) {
        if (snap.exists) armazenados.set(snap.ref.path, snap.data());
      }
    }

    yield lidas.map(({ doc, data, plano }) => {
      const produtoExiste = plano.produtoId !== null && existe.get(plano.produtoId) === true;
      const alvo =
        plano.tipo === 'converter'
          ? armazenados.get(caminhoDoAlvo(plano.produtoId, plano.alvoId))
          : undefined;
      return { doc, data, plano, decisao: decidir(modo, plano, produtoExiste, alvo) };
    });
  }
}

/** Per-collection tallies printed at the end of every run. */
interface Contagem {
  linhas: number;
  vereditos: Map<Veredito, number>;
  motivos: Map<string, number>;
  /** rows per produto — how many produtos have history, and how deep. */
  porProduto: Map<string, number>;
}

const conta = <K>(m: Map<K, number>, k: K): void => void m.set(k, (m.get(k) ?? 0) + 1);

function relatorio(colecao: ColecaoLegada, modo: Modo, c: Contagem): string {
  const profundidades = [...c.porProduto.values()];
  const maximo = profundidades.reduce((a, b) => Math.max(a, b), 0);
  const acimaDoBotao = profundidades.filter((n) => n > LIMITE_DO_BOTAO).length;
  const saida = [
    `[${NOME}] ${colecao} (${modo}) — ${c.linhas} linha(s) em ${c.porProduto.size} produto(s); ` +
      `máx. ${maximo} por produto; ${acimaDoBotao} produto(s) com mais de ${LIMITE_DO_BOTAO} ` +
      `(o botão de histórico mostra só as ${LIMITE_DO_BOTAO} mais recentes)`,
    ...[...c.vereditos.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `  ${k.padEnd(16)} ${String(n).padStart(8)}`),
  ];
  if (c.motivos.size > 0) {
    saida.push('  motivos de "pulado":');
    for (const [motivo, n] of [...c.motivos.entries()].sort((a, b) => b[1] - a[1])) {
      saida.push(`    ${String(n).padStart(8)}  ${motivo}`);
    }
  }
  return saida.join('\n');
}

/** Why a kept row was kept, for the JSONL. */
const RAZAO_DE_MANTER: Partial<Record<Veredito, string>> = {
  orfao: 'produto ausente — o conversor não grava sob produto inexistente; a purga apaga',
  'nao-convertido': 'sem entrada convertida — rode o conversor antes da purga',
  divergente: 'a entrada convertida difere da planejada — mantida, nunca apagada',
};

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const modo = modoDe(ctx.args.targets);
  const existe = new Map<string, boolean>();
  let docsScanned = 0;
  let docsChanged = 0;
  const relatorios: string[] = [];

  for (const colecao of COLECOES_LEGADAS) {
    const c: Contagem = {
      linhas: 0,
      vereditos: new Map(),
      motivos: new Map(),
      porProduto: new Map(),
    };

    for await (const linhas of linhasDecididas(ctx, colecao, modo, existe)) {
      const apagar: QueryDocumentSnapshot[] = [];
      for (const { doc, data, plano, decisao } of linhas) {
        docsScanned += 1;
        c.linhas += 1;
        conta(c.vereditos, decisao.veredito);
        if (plano.produtoId !== null) conta(c.porProduto, plano.produtoId);
        if (decisao.veredito === 'pulado' && plano.tipo === 'pular') conta(c.motivos, plano.motivo);
        // `--report-only` is a census: tally, never log a row, never write.
        if (ctx.reportOnly) continue;

        if (decisao.acao === 'gravar' && plano.tipo === 'converter') {
          const caminho = caminhoDoAlvo(plano.produtoId, plano.alvoId);
          // '*' = the whole document: a mint (or a rewrite of a stale one).
          ctx.sink.change(caminho, '*', null, plano.entrada);
          await ctx.writer.set(ctx.db.doc(caminho), { ...plano.entrada });
          docsChanged += 1;
        } else if (decisao.acao === 'apagar') {
          // Logged BEFORE the delete, with the row's full data: the JSONL is its backup.
          ctx.sink.change(doc.ref.path, '*', data, null);
          apagar.push(doc);
        } else if (decisao.veredito === 'pulado' && plano.tipo === 'pular') {
          ctx.sink.skip(doc.ref.path, '*', data, plano.motivo);
        } else {
          const razao = RAZAO_DE_MANTER[decisao.veredito];
          if (razao !== undefined) ctx.sink.skip(doc.ref.path, '*', data, razao);
        }
      }

      if (apagar.length > 0) {
        // One atomic batch per page (≤ PAGE_SIZE ops): a page is deleted whole or
        // not at all, and a re-run simply finds what is left. No-op in dry-run.
        await ctx.writer.commitAtomic((lote) => {
          for (const doc of apagar) lote.delete(doc.ref);
          return apagar.length;
        });
        docsChanged += apagar.length;
      }
    }

    relatorios.push(relatorio(colecao, modo, c));
  }

  // eslint-disable-next-line no-console -- the per-collection tally IS the operator's output
  console.log(relatorios.join('\n'));
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  // Validate `--target` BEFORE `runMigration` reads any credential.
  const modo = modoDe(parseArgs(argv).targets);
  runMigration(`${NOME}-${modo}`, run, argv, { reportOnly: true }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
