import {
  FieldPath,
  type DocumentReference,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  CAMPO_DO_LEITOR,
  censoDaSubcolecao,
  type ColecaoPai,
  descreverRemocao,
  idsPermitidosDepois,
  leitorConfere,
  type LinhaDoToken,
  type PlanoDaSubcolecao,
  planoDaSubcolecao,
  ROTULO_DO_REGISTRO,
  selecionarSubcolecoes,
  type Subcolecao,
  TAMANHO_DA_PAGINA,
  type TipoRelatorio,
  tipoRelatorioDe,
} from './transform';

/**
 * Prune the legacy OAuth token history the import carried into the new project
 * (#2248): keep exactly what a reader in this repo can still select, delete the
 * rest. Runbook: `tools/migrations/token-historico-legado.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:token-historico-legado \
 *     --project <project-id> --report-only   # census per subcollection; writes nothing
 *   pnpm --filter @delfrance/migrations migrate:token-historico-legado \
 *     --project <project-id>                 # dry-run: one row per document kept or deleted
 *   pnpm --filter @delfrance/migrations migrate:token-historico-legado \
 *     --project <project-id> --apply         # delete
 *
 * `--target tokenDuravel` (comma-separated) limits a run to the named
 * subcollections.
 *
 * ---- ⚠️ WHEN. Only AFTER the cutover (label `post-migration`). Before it, the
 * legacy app keeps appending a document per refresh on the SOURCE project, so an
 * earlier run is superseded; inside the window nothing needs it, since the
 * readers seek the newest token through an index. After it, this app is the
 * only writer, and it writes only `tokenDuravel/current`. Agents never run it.
 *
 * ---- ⚠️ No token body is ever read. The key walk projects `expires_in` for
 * `tokenDuravel` and NOTHING (`select()`) for every other subcollection; the
 * parent is read through a field mask of `tipo` alone; the census is `count()`.
 * A JSONL row carries the path, the subcollection and the parent's `tipo`.
 *
 * ---- The decision is proven against the live reader before anything is
 * deleted. For `tokenDuravel` the pass also runs the reader's own query
 * (`orderBy('expires_in', 'desc').limit(1)`), and the document Firestore answers
 * must be one the plan keeps. Every parent is decided first; one disagreement
 * aborts the run before its first delete.
 *
 * ---- Race (root `CLAUDE.md` rule 7). The deletes are blind deletes of named
 * documents (tier 0), but WHICH documents is derived from a read, so the
 * question is whether a later write can make a deleted document the reader's
 * pick. It cannot: after the cutover the only writer of these subcollections is
 * this app, it writes only `tokenDuravel/current`, and `current` is always kept.
 * A legacy document is never written again, so "not the newest" stays true. A
 * surprise anyway (a writer nobody knew of) is caught by the post-apply check —
 * a names-only walk of every touched parent plus the reader's query — never
 * trusted to the decision.
 *
 * ---- What it walks. The parents come from `listDocuments()` on `integracao`
 * and `metodo_pgto`, which also returns MISSING parents (orphans whose token
 * documents a walk over existing parents would never see). Each walk is per
 * parent, on the exact subcollection name, and rides a migration-only
 * `<subcollection> (__name__ ASC)` index (`tools/migrations/key-walks.json`):
 * Enterprise has no implicit key index, and `tokenDuravel` alone holds ~110k
 * documents under one parent.
 *
 * ---- Why a raw `WriteBatch`, not the runner's `BatchWriter`: the harness
 * withholds `delete` because a produto or estoque delete cascades through
 * triggers. No trigger in this codebase watches a token document (the
 * `integracao` and `metodo_pgto` triggers are on the parent document only), so
 * a delete here fires nothing.
 */

/** The runner's log name: the JSONL lands at `out/<stamp>-token-historico-legado[-dryrun].jsonl`. */
export const NOME_DA_PASSAGEM = 'token-historico-legado';

/** The live reader picked a document the plan would delete: nothing was deleted. */
export class LeitorDivergenteError extends Error {
  constructor(readonly divergencias: ReadonlyArray<{ caminho: string; leitor: string | null }>) {
    super(
      `${divergencias.length} subcoleção(ões) em que o leitor escolhe um documento que o plano ` +
        'apagaria: ' +
        divergencias.map((d) => `${d.caminho} (leitor: ${d.leitor ?? 'nenhum'})`).join(', ') +
        '. Nada foi apagado; investigue o formato de expires_in antes de rodar de novo.',
    );
    this.name = 'LeitorDivergenteError';
  }
}

/** After `--apply`, a parent holds a document outside what it may keep, or its reader picks one. */
export class TokenRemanescenteError extends Error {
  constructor(readonly remanescentes: ReadonlyArray<{ caminho: string; inesperados: number }>) {
    super(
      `${remanescentes.length} subcoleção(ões) com documentos fora do que o leitor escolhe depois ` +
        'de --apply: ' +
        remanescentes.map((r) => `${r.caminho} (${r.inesperados})`).join(', ') +
        '. Algo ainda escreve ali ou um delete não chegou; rode de novo.',
    );
    this.name = 'TokenRemanescenteError';
  }
}

/**
 * Every listed parent checks out, but a subcollection's collection group holds
 * more documents than they keep: some sit under a parent the listing did not
 * return, or under another collection. Carries counts only.
 */
export class TokenForaDaListagemError extends Error {
  constructor(
    readonly porSubcolecao: ReadonlyArray<{ subcolecao: string; esperado: number; grupo: number }>,
  ) {
    super(
      'documentos de token fora dos pais listados depois de --apply: ' +
        porSubcolecao
          .map((s) => `${s.subcolecao} (grupo ${s.grupo}, esperado ${s.esperado})`)
          .join(', ') +
        '. Esta passagem não os alcança e nada fora dos pais listados foi apagado; investigue.',
    );
    this.name = 'TokenForaDaListagemError';
  }
}

export interface OpcoesDaPassagem {
  /** Documents per key page, and per delete batch (≤ 500). */
  tamanhoDaPagina: number;
}

interface Pai {
  ref: DocumentReference;
  existe: boolean;
  tipo: TipoRelatorio;
}

interface Decisao {
  sub: Subcolecao;
  pai: Pai;
  linhas: LinhaDoToken[];
  plano: PlanoDaSubcolecao;
}

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

/**
 * Every parent of `colecao`, existing or not, with its `tipo` read through a
 * field mask: a parent may carry other legacy credential fields, and none of
 * them is pulled into this process.
 */
async function lerPais(
  ctx: MigrationContext,
  colecao: ColecaoPai,
  tamanho: number,
): Promise<Pai[]> {
  const refs = [...(await ctx.db.collection(colecao).listDocuments())].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const pais: Pai[] = [];
  for (let i = 0; i < refs.length; i += tamanho) {
    const snaps = await ctx.db.getAll(...refs.slice(i, i + tamanho), { fieldMask: ['tipo'] });
    for (const snap of snaps) {
      pais.push({
        ref: snap.ref,
        existe: snap.exists,
        tipo: tipoRelatorioDe(snap.exists, snap.exists ? (snap.get('tipo') as unknown) : undefined),
      });
    }
  }
  return pais;
}

/** The parents of every collection the selected subcollections hang off, read once each. */
async function lerPaisPorColecao(
  ctx: MigrationContext,
  subs: readonly Subcolecao[],
  tamanho: number,
): Promise<Map<ColecaoPai, Pai[]>> {
  const porColecao = new Map<ColecaoPai, Pai[]>();
  for (const { pai } of subs) {
    if (!porColecao.has(pai)) porColecao.set(pai, await lerPais(ctx, pai, tamanho));
  }
  return porColecao;
}

async function contar(pai: DocumentReference, sub: Subcolecao): Promise<number> {
  const snap = await pai.collection(sub.nome).count().get();
  return snap.data().count;
}

/**
 * The whole collection group, counted without the parent listing: the only check
 * that sees a token document under a parent `listDocuments()` did not return.
 */
async function contarGrupo(ctx: MigrationContext, sub: Subcolecao): Promise<number> {
  const snap = await ctx.db.collectionGroup(sub.nome).count().get();
  return snap.data().count;
}

/**
 * One page of a parent's subcollection in key order. The projection is
 * `expires_in` under the reader rule and EMPTY otherwise, so a token body is
 * never in the answer.
 */
function paginaDeChaves(
  pai: DocumentReference,
  sub: Subcolecao,
  tamanho: number,
  comCampo: boolean,
  cursor?: QueryDocumentSnapshot,
): Promise<QuerySnapshot> {
  const ordenada = pai.collection(sub.nome).orderBy(FieldPath.documentId());
  let q = (comCampo ? ordenada.select(CAMPO_DO_LEITOR) : ordenada.select()).limit(tamanho);
  if (cursor) q = q.startAfter(cursor);
  return q.get();
}

/** Walk a parent's subcollection by key with a cursor, collecting every row. */
async function caminhar(
  pai: DocumentReference,
  sub: Subcolecao,
  tamanho: number,
  comCampo: boolean,
): Promise<LinhaDoToken[]> {
  const linhas: LinhaDoToken[] = [];
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const pagina = await paginaDeChaves(pai, sub, tamanho, comCampo, cursor);
    for (const doc of pagina.docs) {
      linhas.push(
        comCampo ? { id: doc.id, expiresIn: doc.get(CAMPO_DO_LEITOR) as unknown } : { id: doc.id },
      );
    }
    if (pagina.size < tamanho) return linhas;
    cursor = pagina.docs[pagina.docs.length - 1];
  }
}

/** The reader's own query (`tokenStore.ts`): the id of the document it would pick, or `null`. */
async function escolhaDoLeitor(pai: DocumentReference, sub: Subcolecao): Promise<string | null> {
  const snap = await pai
    .collection(sub.nome)
    .orderBy(CAMPO_DO_LEITOR, 'desc')
    .limit(1)
    .select(CAMPO_DO_LEITOR)
    .get();
  return snap.docs[0]?.id ?? null;
}

/** Count every parent's subcollection and the whole group, per subcollection. Writes nothing. */
async function recensear(
  ctx: MigrationContext,
  subs: readonly Subcolecao[],
  pais: Map<ColecaoPai, Pai[]>,
): Promise<number> {
  const saida: string[] = [`[${NOME_DA_PASSAGEM}] CENSO`];
  let documentos = 0;
  for (const sub of subs) {
    const porPai: Array<{ existe: boolean; contagem: number }> = [];
    for (const pai of pais.get(sub.pai) ?? []) {
      porPai.push({ existe: pai.existe, contagem: await contar(pai.ref, sub) });
    }
    const censo = censoDaSubcolecao(porPai);
    const grupo = await contarGrupo(ctx, sub);
    documentos += censo.documentos;
    saida.push(
      `  ${`${sub.pai}/*/${sub.nome}`.padEnd(30)} contas ${String(censo.contas).padStart(4)} ` +
        `(${censo.orfas} órfã(s))  documentos ${String(censo.documentos).padStart(7)}  ` +
        `grupo (sem a listagem) ${String(grupo).padStart(7)}`,
    );
    if (grupo !== censo.documentos) {
      saida.push(
        `  ⚠️ DIVERGÊNCIA em ${sub.nome}: o grupo tem ${grupo} documento(s) e os pais listados ` +
          `somam ${censo.documentos}; esta passagem não alcança a diferença`,
      );
    }
  }
  log(saida.join('\n'));
  return documentos;
}

/**
 * Walk and decide every parent of every selected subcollection, then prove each
 * `tokenDuravel` plan against the live reader. Reads only. Throws
 * `LeitorDivergenteError` — before any row is logged or any delete issued — on
 * the first run where any parent disagrees.
 */
async function decidir(
  subs: readonly Subcolecao[],
  pais: Map<ColecaoPai, Pai[]>,
  tamanho: number,
): Promise<Decisao[]> {
  const decisoes: Decisao[] = [];
  const divergencias: Array<{ caminho: string; leitor: string | null }> = [];
  for (const sub of subs) {
    const comCampo = sub.regra === 'leitorPorExpiresIn';
    for (const pai of pais.get(sub.pai) ?? []) {
      const linhas = await caminhar(pai.ref, sub, tamanho, comCampo);
      if (linhas.length === 0) continue;
      const plano = planoDaSubcolecao(sub.regra, linhas);
      if (comCampo) {
        const leitor = await escolhaDoLeitor(pai.ref, sub);
        if (!leitorConfere(plano, linhas, leitor)) {
          divergencias.push({ caminho: `${pai.ref.path}/${sub.nome}`, leitor });
        }
      }
      decisoes.push({ sub, pai, linhas, plano });
    }
  }
  if (divergencias.length > 0) throw new LeitorDivergenteError(divergencias);

  const saida: string[] = [`[${NOME_DA_PASSAGEM}] PLANO`];
  for (const sub of subs) {
    const daSub = decisoes.filter((d) => d.sub === sub);
    const manter = daSub.reduce((a, d) => a + d.plano.manter.length, 0);
    const apagar = daSub.reduce((a, d) => a + d.plano.apagar.length, 0);
    const naoOrdenaveis = daSub.reduce(
      (a, d) => a + d.plano.manter.filter((m) => m.motivo === 'nao-ordenavel').length,
      0,
    );
    saida.push(
      `  ${`${sub.pai}/*/${sub.nome}`.padEnd(30)} contas ${String(daSub.length).padStart(4)}  ` +
        `manter ${String(manter).padStart(5)}  apagar ${String(apagar).padStart(7)}` +
        (naoOrdenaveis > 0 ? `  ⚠️ ${naoOrdenaveis} mantido(s) com expires_in não numérico` : ''),
    );
  }
  log(saida.join('\n'));
  return decisoes;
}

/** One `skip` row per document that stays: its reason, never a value. */
function registrarMantidos(ctx: MigrationContext, d: Decisao): void {
  for (const { id, motivo } of d.plano.manter) {
    ctx.sink.skip(
      `${d.pai.ref.path}/${d.sub.nome}/${id}`,
      ROTULO_DO_REGISTRO,
      { subcolecao: d.sub.nome, tipo: d.pai.tipo },
      motivo,
    );
  }
}

/**
 * Delete one parent's planned documents in batches. Each page's rows are logged
 * only AFTER its batch commits, so the log never claims a delete that did not
 * happen. A dry run logs the same rows and writes nothing.
 */
async function apagar(ctx: MigrationContext, d: Decisao, tamanho: number): Promise<number> {
  const { from, to } = descreverRemocao({ subcolecao: d.sub.nome, tipo: d.pai.tipo });
  const colecao = d.pai.ref.collection(d.sub.nome);
  for (let i = 0; i < d.plano.apagar.length; i += tamanho) {
    const ids = d.plano.apagar.slice(i, i + tamanho);
    if (ctx.apply) {
      const lote = ctx.db.batch();
      for (const id of ids) lote.delete(colecao.doc(id));
      await lote.commit();
      ctx.writer.registrarCommitExterno(ids.length);
    }
    for (const id of ids) ctx.sink.change(`${colecao.path}/${id}`, ROTULO_DO_REGISTRO, from, to);
  }
  return d.plano.apagar.length;
}

/**
 * After the deletes: every touched parent may hold only what it was allowed to
 * keep, and the reader must still pick one of those; each subcollection's group
 * must hold exactly what the listed parents hold.
 */
async function verificar(
  ctx: MigrationContext,
  subs: readonly Subcolecao[],
  decisoes: readonly Decisao[],
  tamanho: number,
): Promise<void> {
  const remanescentes: Array<{ caminho: string; inesperados: number }> = [];
  for (const d of decisoes) {
    const permitidos = idsPermitidosDepois(d.sub.regra, d.plano);
    const restantes = await caminhar(d.pai.ref, d.sub, tamanho, false);
    const inesperados = new Set(restantes.map((r) => r.id).filter((id) => !permitidos.has(id)));
    if (d.sub.regra === 'leitorPorExpiresIn') {
      // The walk already sees every remaining document; asking the reader too
      // checks the property itself, and catches a document written between the two.
      const leitor = await escolhaDoLeitor(d.pai.ref, d.sub);
      if (leitor !== null && !permitidos.has(leitor)) inesperados.add(leitor);
    }
    if (inesperados.size > 0) {
      remanescentes.push({
        caminho: `${d.pai.ref.path}/${d.sub.nome}`,
        inesperados: inesperados.size,
      });
    }
  }
  if (remanescentes.length > 0) throw new TokenRemanescenteError(remanescentes);

  // The parents are listed AGAIN and each one counted: a conta connected while
  // the pass ran is a new parent whose `current` belongs in the group, and a
  // count taken only over the parents walked earlier would call it unreachable.
  const paisAgora = await lerPaisPorColecao(ctx, subs, tamanho);
  const fora: Array<{ subcolecao: string; esperado: number; grupo: number }> = [];
  for (const sub of subs) {
    let esperado = 0;
    for (const pai of paisAgora.get(sub.pai) ?? []) esperado += await contar(pai.ref, sub);
    const grupo = await contarGrupo(ctx, sub);
    if (grupo !== esperado) fora.push({ subcolecao: sub.nome, esperado, grupo });
  }
  if (fora.length > 0) throw new TokenForaDaListagemError(fora);
}

/** The whole pass, with the page size injectable so tests can cross a page boundary. */
export async function executarHistoricoDeTokens(
  ctx: MigrationContext,
  opcoes: OpcoesDaPassagem,
): Promise<MigrationSummary> {
  const tamanho = opcoes.tamanhoDaPagina;
  const subs = selecionarSubcolecoes(ctx.args.targets);
  const pais = await lerPaisPorColecao(ctx, subs, tamanho);

  if (ctx.reportOnly) {
    const documentos = await recensear(ctx, subs, pais);
    return { docsScanned: documentos, docsChanged: 0 };
  }

  const decisoes = await decidir(subs, pais, tamanho);
  const lidos = decisoes.reduce((a, d) => a + d.linhas.length, 0);
  let apagados = 0;
  for (const d of decisoes) {
    registrarMantidos(ctx, d);
    apagados += await apagar(ctx, d, tamanho);
  }
  if (!ctx.apply) {
    log(`[${NOME_DA_PASSAGEM}] DRY-RUN: ${apagados} documento(s) seriam apagados`);
    return { docsScanned: lidos, docsChanged: apagados };
  }

  // The runner's "writes" counter counts its BatchWriter only; the deletes are counted here.
  log(
    `[${NOME_DA_PASSAGEM}] APAGADOS: ${apagados} documento(s) em ${decisoes.length} subcoleção(ões)`,
  );
  await verificar(ctx, subs, decisoes, tamanho);
  return { docsScanned: lidos, docsChanged: apagados };
}

/** The pass as the runner calls it. */
export function run(ctx: MigrationContext): Promise<MigrationSummary> {
  return executarHistoricoDeTokens(ctx, { tamanhoDaPagina: TAMANHO_DA_PAGINA });
}

if (isMainModule(import.meta.url)) {
  runMigration(NOME_DA_PASSAGEM, run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
