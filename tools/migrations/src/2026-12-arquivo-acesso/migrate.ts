import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import {
  type DocumentReference,
  FieldPath,
  FieldValue,
  type Query,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase-admin/firestore';
import {
  ARQUIVO_ACESSO,
  ARQUIVO_ACESSO_FIELD,
  MENSAGEM_ARQUIVO_REF_FIELDS,
  WHATSAPP_VINCULO_MENSAGEM_ARQUIVO_FIELD,
  WHATSAPP_VINCULO_MENSAGEM_COLLECTION_GROUP,
} from '@delfrance/schemas';
import { isNotFound } from '../2026-12-arquivo-url-bucket/transform';
import {
  emPiscinaOrdenada,
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  parseArgs,
  runMigration,
} from '../runner';
import {
  ARQUIVO_CAMPOS,
  Censo,
  CLASSE,
  type Classe,
  decidirArquivo,
  decidirReversao,
  DONO_CAMPOS,
  donoComIdDeMensagem,
  idDeMensagemNaoReconhecido,
  lerCarimbosDoLog,
  LINHA_DE_PROJETO,
  objetoDaUrl,
  patchDeCarimbo,
  projetoDoLogDiverge,
  type Referencias,
  refsDeDono,
  refsDeFotoReferencia,
  type RefsDeDono,
  refsDeMensagem,
  type Relatorio,
  REVERSAO,
  TENTATIVAS,
  VEREDITO,
  type Veredito,
} from './transform';

/**
 * Census of the `arquivos` collection against the file-record classifier, and —
 * only with `--apply` — the one-time stamp `acesso: 'mensagem'` on the legacy
 * records a message points at and no product does. READ-ONLY by default.
 * Runbook: `tools/migrations/arquivo-acesso.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <id>
 *   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <id> --apply
 *   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <id> \
 *     --revert out/<stamp>-arquivo-acesso.jsonl [--apply]
 *
 * ---- Reads, and the index each one rides (root `CLAUDE.md` rule 1). Two
 * reference sets are built first, each from projected walks, never from one
 * query per arquivo:
 *
 *   named by a product   `produtos` and `tabMedi` by key (their `__name__` key
 *                        indexes), projected to the media fields; plus every
 *                        `produtos/{id}/fotosReferencia` document, read by an
 *                        unsorted pipeline with a limit (the group has no key
 *                        index, and a key-ordered page without one scans the
 *                        whole group every time) — once BEFORE and once AFTER
 *                        the owner walks, the union counting, so a photo that
 *                        moves between a gallery and the archive during those
 *                        walks is still seen;
 *   named by a message   the `mensagem` collection group by key (its group
 *                        `__name__` index), projected to the six ref fields;
 *                        plus the pending-contact copies, read as a RANGE over
 *                        the `mensagens` group's existing `arquivoId` index, so
 *                        only documents that carry an attachment are read.
 *
 * Then `arquivos` is walked by key (its `__name__` index), projected to the six
 * fields the decision reads. Every walk is projected except the
 * `fotosReferencia` read, which returns its (small) documents whole.
 *
 * ---- Writes (root `CLAUDE.md` rule 7, **tier 1**). The stamp is decided from
 * the document the walk read, so each write carries `lastUpdateTime` = that
 * snapshot's `updateTime`. A lost precondition re-reads the document and
 * re-decides against the same reference sets; a document that vanished is
 * skipped — `update` never creates. A second `--apply` writes nothing: a stamped
 * document is `ja-marcado`.
 *
 * ⚠️ The reference sets are a point-in-time reading. A product reference added
 * after the owner walks is not seen by this run; the precondition guards the
 * arquivo document, not the documents that name it. `--revert` undoes a stamp.
 *
 * ---- The log. Its first row names the project the run read
 * (`LINHA_DE_PROJETO`). `--revert` refuses a log written for another project:
 * ids are content hashes, so the same id can exist in two projects. Its
 * `change` rows are the stamps the run SAW land, and `--revert` undoes those
 * only: a stamp whose acknowledgement was lost has no `change` row (see the
 * logging block in `runArquivoAcesso`, and the runbook's Rollback section).
 */

const TAG = '[arquivo-acesso]';

const PAGE_SIZE = 300;

/** Guarded writes in flight per page — the package's usual ≈16. */
const CONCURRENCY = 16;

/** Documents per `getAll` in `--revert`. */
const LOTE_DE_LEITURA = 300;

/** A progress line every this many documents of a long walk. */
const DOCS_POR_AVISO = 50_000;

/**
 * Upper bound of the single unsorted `fotosReferencia` read. The collection is
 * written only by this app and holds the photos operators moved out of a
 * gallery. Past the bound the product set would be incomplete, so the run stops
 * rather than decide on part of it.
 */
export const FOTOS_REFERENCIA_MAX = 50_000;

/** Ids listed per gate on the console; the `out/` log always holds every one. */
const IDS_NO_CONSOLE = 50;

type Registrar = (linha: string) => void;

// eslint-disable-next-line no-console -- operator-facing run output
const noConsole: Registrar = (linha) => console.log(linha);

/* -------------------------------------------------------------------------- */
/*                                  CLI flags                                 */
/* -------------------------------------------------------------------------- */

/**
 * Strip this script's own `--revert <file>` (or `--revert=<file>`) from argv and
 * hand the rest to the shared parser, which still rejects unknown flags.
 */
export function separarRevert(argv: readonly string[]): {
  revert: string | null;
  resto: string[];
} {
  let revert: string | null = null;
  const resto: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--revert') {
      const valor = argv[i + 1];
      if (valor === undefined || valor.startsWith('--')) {
        throw new MigrationArgError('--revert requires the path of a previous run log.');
      }
      revert = valor;
      i += 1;
    } else if (arg.startsWith('--revert=')) {
      revert = arg.slice('--revert='.length);
    } else {
      resto.push(arg);
    }
  }
  if (revert !== null && revert.trim() === '') {
    throw new MigrationArgError('--revert requires the path of a previous run log.');
  }
  return { revert: revert === null ? null : revert.trim(), resto };
}

/**
 * Read the log `--revert` names and list the documents that run logged as
 * stamped.
 * Refuses a dry-run log: it lists what a run WOULD stamp, and undoing that
 * would remove stamps another run wrote. Refuses a log written for a project
 * other than `projectId`; a log that names no project is read, with a warning.
 */
export function lerLogDeRevert(caminho: string, projectId: string): string[] {
  if (basename(caminho).endsWith('-dryrun.jsonl')) {
    throw new MigrationArgError(
      `--revert ${caminho} is a dry-run log: nothing was written by that run. ` +
        'Pass the log of the --apply run (no -dryrun suffix).',
    );
  }
  const absoluto = resolve(caminho);
  if (!existsSync(absoluto)) {
    throw new MigrationArgError(`--revert: no such file ${absoluto}`);
  }
  const lido = lerCarimbosDoLog(readFileSync(absoluto, 'utf8'));
  const outros = projetoDoLogDiverge(lido.projetos, projectId);
  if (outros !== null) {
    throw new MigrationArgError(
      `--revert ${caminho} was written for project ${outros.join(', ')}, not ${projectId}. ` +
        'Pass the log of an --apply run on the same project.',
    );
  }
  if (lido.projetos.length === 0) {
    noConsole(
      `${TAG} ⚠️ --revert ${absoluto} names no project: make sure it was written for ${projectId}`,
    );
  }
  noConsole(
    `${TAG} --revert ${absoluto}: ${lido.ids.length} stamped document(s) listed` +
      (lido.linhasIlegiveis > 0 ? `, ${lido.linhasIlegiveis} unreadable line(s) ignored` : '') +
      (lido.abortado ? ' (that run ABORTED; its logged stamps did land)' : ''),
  );
  return lido.ids;
}

/* -------------------------------------------------------------------------- */
/*                                    Walks                                   */
/* -------------------------------------------------------------------------- */

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/**
 * Page a collection group by the VALUE of one string field, over that field's
 * own single-field index. Each page asks for values strictly above the last one
 * seen, so a run of documents sharing a value may be cut at a page boundary —
 * which is fine for the only use this has: collecting the SET of values.
 */
async function* pagesByStringField(
  base: Query,
  campo: string,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let acima = '';
  for (;;) {
    const snap = await base.where(campo, '>', acima).orderBy(campo).limit(PAGE_SIZE).get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    const ultimo: unknown = snap.docs[snap.docs.length - 1]!.get(campo);
    if (typeof ultimo !== 'string') {
      throw new Error(`${TAG} a string range over ${campo} returned a non-string value`);
    }
    acima = ultimo;
  }
}

/**
 * Every `fotosReferencia` document and what it names. The group has no key
 * index, so this is ONE unsorted read with a limit; past the limit the run
 * stops rather than decide on part of the set.
 */
async function lerFotosReferencia(
  ctx: MigrationContext,
): Promise<Array<{ caminho: string; refs: RefsDeDono }>> {
  const lidas = await ctx.db
    .pipeline()
    .collectionGroup('fotosReferencia')
    .limit(FOTOS_REFERENCIA_MAX + 1)
    .execute();
  if (lidas.results.length > FOTOS_REFERENCIA_MAX) {
    throw new Error(
      `${TAG} fotosReferencia holds more than ${FOTOS_REFERENCIA_MAX} documents: the single ` +
        'unsorted read cannot cover it. Declare a key index for the group and page it instead.',
    );
  }
  const saida: Array<{ caminho: string; refs: RefsDeDono }> = [];
  for (const linha of lidas.results) {
    const { id, ref } = linha;
    if (id === undefined || ref === undefined) continue;
    saida.push({ caminho: ref.path, refs: refsDeFotoReferencia(id, linha.data()) });
  }
  return saida;
}

/* -------------------------------------------------------------------------- */
/*                             The reference sets                             */
/* -------------------------------------------------------------------------- */

/** What the reference walks found besides the two sets. */
export interface Achados {
  produtos: number;
  tabMedi: number;
  fotosReferencia: number;
  /** Media ref values read on the product side. */
  refsDeProduto: number;
  /** Of those, the ones only the lenient reader understood. */
  refsSoTolerante: number;
  /** Product-side ref fields holding a value no reader takes. */
  refsIlegiveis: number;
  /** G-b: `produtos` / `tabMedi` whose own id reads like a message-media id. */
  gateB: string[];
  mensagens: number;
  /** Message media refs in neither encoding the orphan sweep matches. */
  refsForaDoPadrao: number;
  /** Pending-contact copies carrying an attachment, by parent collection. */
  copiasPorPai: Record<string, number>;
  idsDeProduto: number;
  idsDeMensagem: number;
}

async function coletarReferencias(
  ctx: MigrationContext,
  registrar: Registrar,
): Promise<{ referencias: Referencias; achados: Achados }> {
  const produto = new Set<string>();
  const mensagem = new Set<string>();
  const achados: Achados = {
    produtos: 0,
    tabMedi: 0,
    fotosReferencia: 0,
    refsDeProduto: 0,
    refsSoTolerante: 0,
    refsIlegiveis: 0,
    gateB: [],
    mensagens: 0,
    refsForaDoPadrao: 0,
    copiasPorPai: {},
    idsDeProduto: 0,
    idsDeMensagem: 0,
  };

  const somarDono = (caminho: string, refs: RefsDeDono): void => {
    for (const id of refs.ids) produto.add(id);
    achados.refsDeProduto += refs.refs;
    achados.refsSoTolerante += refs.soTolerante.length;
    achados.refsIlegiveis += refs.ilegiveis.length;
    for (const r of refs.soTolerante) ctx.sink.skip(caminho, r.campo, r.id, 'ref-so-tolerante');
    for (const campo of refs.ilegiveis) ctx.sink.skip(caminho, campo, null, 'ref-ilegivel');
  };

  // 1. The archived photos, BEFORE the owner walks — see `lerFotosReferencia`.
  const arquivadas = new Set<string>();
  const somarArquivadas = async (): Promise<void> => {
    for (const { caminho, refs } of await lerFotosReferencia(ctx)) {
      if (arquivadas.has(caminho)) {
        // Seen by the earlier read: its ids still count, its rows are not repeated.
        for (const id of refs.ids) produto.add(id);
        continue;
      }
      arquivadas.add(caminho);
      somarDono(caminho, refs);
    }
  };
  await somarArquivadas();

  // 2. The owners, by key, projected to their media fields.
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...DONO_CAMPOS))) {
    for (const doc of docs) {
      achados.produtos += 1;
      if (donoComIdDeMensagem(doc.id)) achados.gateB.push(doc.ref.path);
      somarDono(doc.ref.path, refsDeDono(doc.data()));
    }
  }
  for await (const docs of pagesByDocId(ctx.db.collection('tabMedi').select(...DONO_CAMPOS))) {
    for (const doc of docs) {
      achados.tabMedi += 1;
      if (donoComIdDeMensagem(doc.id)) achados.gateB.push(doc.ref.path);
      somarDono(doc.ref.path, refsDeDono(doc.data()));
    }
  }
  for (const caminho of achados.gateB) {
    ctx.sink.skip(caminho, '__name__', null, 'G-b:dono-com-id-de-mensagem');
  }
  registrar(`${TAG} owners read: ${achados.produtos} produtos, ${achados.tabMedi} tabMedi`);

  // 3. The archived photos again, AFTER the owner walks. Archiving a photo takes
  // it out of `fotos` and restoring puts it back, so a photo that moved while
  // the owners were being read is in ONE of the two readings, whichever way.
  await somarArquivadas();
  achados.fotosReferencia = arquivadas.size;
  registrar(`${TAG} fotosReferencia read (before and after the owners): ${arquivadas.size}`);

  // 4. The messages, by key, projected to the six ref fields.
  const mensagens = ctx.db.collectionGroup('mensagem').select(...MENSAGEM_ARQUIVO_REF_FIELDS);
  for await (const docs of pagesByDocId(mensagens)) {
    for (const doc of docs) {
      achados.mensagens += 1;
      const refs = refsDeMensagem(doc.data());
      for (const id of refs.ids) mensagem.add(id);
      achados.refsForaDoPadrao += refs.foraDoPadrao.length;
      for (const r of refs.foraDoPadrao) {
        ctx.sink.skip(doc.ref.path, r.campo, r.leituraTolerante, 'ref-fora-do-padrao');
      }
      if (achados.mensagens % DOCS_POR_AVISO === 0) {
        registrar(`${TAG}   … mensagem: ${achados.mensagens}`);
      }
    }
  }
  registrar(`${TAG} mensagem read: ${achados.mensagens}`);

  // 5. The pending-contact copies that carry an attachment (a bare arquivo id).
  const copias = ctx.db
    .collectionGroup(WHATSAPP_VINCULO_MENSAGEM_COLLECTION_GROUP)
    .select(WHATSAPP_VINCULO_MENSAGEM_ARQUIVO_FIELD);
  for await (const docs of pagesByStringField(copias, WHATSAPP_VINCULO_MENSAGEM_ARQUIVO_FIELD)) {
    for (const doc of docs) {
      const id: unknown = doc.get(WHATSAPP_VINCULO_MENSAGEM_ARQUIVO_FIELD);
      if (typeof id !== 'string' || id === '') continue;
      mensagem.add(id);
      const pai = doc.ref.parent.parent?.parent.id ?? '(raiz)';
      achados.copiasPorPai[pai] = (achados.copiasPorPai[pai] ?? 0) + 1;
    }
  }

  achados.idsDeProduto = produto.size;
  achados.idsDeMensagem = mensagem.size;
  return { referencias: { produto, mensagem }, achados };
}

/* -------------------------------------------------------------------------- */
/*                               Guarded writes                               */
/* -------------------------------------------------------------------------- */

interface Alvo {
  ref: DocumentReference;
  updateTime: Timestamp;
}

interface Desfecho {
  veredito: Veredito;
  /** Why a re-read document no longer calls for the write. */
  motivo?: string;
}

/**
 * One guarded write, rule 7 tier 1: `update(patch, { lastUpdateTime })`. On a
 * lost precondition the document is RE-READ and `aindaVale` decides again from
 * what is stored now — `null` to try once more with the new `updateTime`, or
 * the reason the write is no longer wanted. A document that is gone is
 * `deleted`: `update` never creates one.
 */
async function gravarGuardado(
  ctx: MigrationContext,
  alvo: Alvo,
  patch: Record<string, unknown>,
  campos: readonly string[],
  aindaVale: (data: Record<string, unknown>) => string | null,
): Promise<Desfecho> {
  let updateTime = alvo.updateTime;
  for (let tentativa = 1; ; tentativa += 1) {
    const gravou = await ctx.writer.updateGuarded(alvo.ref, patch, updateTime).then(
      (landed) => (landed ? VEREDITO.landed : null),
      (err: unknown) => {
        // Rule 6: a numeric gRPC code check, everything else rethrown.
        if (isNotFound(err)) return VEREDITO.deleted;
        throw err;
      },
    );
    if (gravou !== null) return { veredito: gravou };
    if (tentativa >= TENTATIVAS) return { veredito: VEREDITO.changedSinceRead };

    const [atual] = await ctx.db.getAll(alvo.ref, { fieldMask: [...campos] });
    if (atual === undefined || !atual.exists || atual.updateTime === undefined) {
      return { veredito: VEREDITO.deleted };
    }
    const motivo = aindaVale((atual.data() ?? {}) as Record<string, unknown>);
    if (motivo !== null) return { veredito: VEREDITO.reclassificado, motivo };
    updateTime = atual.updateTime;
  }
}

/* -------------------------------------------------------------------------- */
/*                              Census and stamp                              */
/* -------------------------------------------------------------------------- */

interface Carimbo extends Alvo {
  id: string;
  de: unknown;
}

/** What a logged row says about the record: its folder and object, never a token. */
function detalhe(data: Record<string, unknown>): Record<string, unknown> {
  return {
    pasta: data.filepath ?? null,
    objeto: objetoDaUrl(data.url).nome,
    filetype: data.filetype ?? null,
    uploadState: data.uploadState ?? null,
  };
}

/**
 * The census (and, with `--apply`, the stamp). Exported for `migrate.test.ts`;
 * the entrypoint guard below keeps imports inert.
 */
export function runArquivoAcesso(
  registrar: Registrar = noConsole,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async (ctx) => {
    // First row: the project this log belongs to — `--revert` checks it.
    ctx.sink.skip(
      LINHA_DE_PROJETO.path,
      LINHA_DE_PROJETO.field,
      ctx.args.projectId,
      LINHA_DE_PROJETO.reason,
    );
    const { referencias, achados } = await coletarReferencias(ctx, registrar);
    const censo = new Censo();
    const escrita = { carimbados: 0, deleted: 0, reclassificados: 0, changedSinceRead: 0 };

    for await (const docs of pagesByDocId(
      ctx.db.collection('arquivos').select(...ARQUIVO_CAMPOS),
    )) {
      const carimbos: Carimbo[] = [];
      for (const doc of docs) {
        const data = doc.data() as Record<string, unknown>;
        const decisao = decidirArquivo(doc.id, data, referencias);
        censo.somar(doc.id, data, decisao);
        const caminho = doc.ref.path;
        if (idDeMensagemNaoReconhecido(doc.id, data)) {
          // A row of its own, besides the verdict's: the report counts these apart.
          ctx.sink.skip(
            caminho,
            ARQUIVO_ACESSO_FIELD,
            detalhe(data),
            `id-de-mensagem-nao-reconhecido:${decisao.classe}`,
          );
        }
        if (decisao.classe === CLASSE.marcar) {
          carimbos.push({
            id: doc.id,
            ref: doc.ref,
            updateTime: doc.updateTime,
            de: data[ARQUIVO_ACESSO_FIELD] ?? null,
          });
        } else if (decisao.classe === CLASSE.restritoPorRegra && decisao.porProduto) {
          ctx.sink.skip(caminho, ARQUIVO_ACESSO_FIELD, detalhe(data), 'G-a:restrito+produto');
        } else if (decisao.classe === CLASSE.jaMarcado && decisao.porProduto) {
          ctx.sink.skip(caminho, ARQUIVO_ACESSO_FIELD, detalhe(data), 'ja-marcado+produto');
        } else if (
          decisao.classe === CLASSE.compartilhado ||
          decisao.classe === CLASSE.semReferencia
        ) {
          ctx.sink.skip(caminho, ARQUIVO_ACESSO_FIELD, detalhe(data), decisao.classe);
        }
      }

      const { resultados, primeiraFalha } = await emPiscinaOrdenada(carimbos, CONCURRENCY, (c) =>
        gravarGuardado(ctx, c, patchDeCarimbo(), ARQUIVO_CAMPOS, (data) => {
          const classe: Classe = decidirArquivo(c.id, data, referencias).classe;
          return classe === CLASSE.marcar ? null : classe;
        }),
      );
      // Log in INPUT order once every started write has settled, THEN rethrow —
      // so the JSONL holds every stamp this run SAW land before a fault.
      // ⚠️ That is not every stamp that landed. A commit whose acknowledgement
      // was lost leaves the stamp in the database with no `change` row: a
      // `reclassificado:ja-marcado` skip when the SDK's own retry met the stale
      // `lastUpdateTime` (code 9) and the re-read found the stamp, or no row at
      // all when the write was rejected. On the last attempt there is no
      // re-read, so that skip is `changed-since-read` instead. `--revert` reads
      // `change` rows only.
      carimbos.forEach((c, i) => {
        const r = resultados[i];
        if (r === undefined || r.status === 'rejected') return;
        const { veredito, motivo } = r.value;
        if (veredito === VEREDITO.landed) {
          ctx.sink.change(c.ref.path, ARQUIVO_ACESSO_FIELD, c.de, ARQUIVO_ACESSO.mensagem);
          escrita.carimbados += 1;
          return;
        }
        ctx.sink.skip(
          c.ref.path,
          ARQUIVO_ACESSO_FIELD,
          c.de,
          motivo === undefined ? veredito : `${veredito}:${motivo}`,
        );
        if (veredito === VEREDITO.deleted) escrita.deleted += 1;
        else if (veredito === VEREDITO.reclassificado) escrita.reclassificados += 1;
        else escrita.changedSinceRead += 1;
      });
      if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    }

    const relatorio = censo.relatorio();
    ctx.sink.skip('(relatorio)', 'resumo', { relatorio, achados, escrita }, 'resumo');
    for (const linha of linhasDoRelatorio(relatorio, achados, escrita, ctx.apply)) {
      registrar(linha);
    }
    return { docsScanned: relatorio.arquivos, docsChanged: escrita.carimbados };
  };
}

/** The console report. Exported so the test pins what the operator reads. */
export function linhasDoRelatorio(
  r: Relatorio,
  a: Achados,
  escrita: {
    carimbados: number;
    deleted: number;
    reclassificados: number;
    changedSinceRead: number;
  },
  apply: boolean,
): string[] {
  const n = (v: number) => String(v).padStart(8);
  const lista = (ids: readonly string[]) =>
    ids.length === 0
      ? []
      : [
          ...ids.slice(0, IDS_NO_CONSOLE).map((id) => `      ${id}`),
          ...(ids.length > IDS_NO_CONSOLE
            ? [`      … ${ids.length - IDS_NO_CONSOLE} more in the out/ log`]
            : []),
        ];
  const naoReconhecidos = r.idsDeMensagemNaoReconhecidos;
  const linhas = [
    `${TAG} REPORT — ${r.arquivos} arquivos`,
    '  references',
    `  ${n(a.produtos)} produtos · ${a.tabMedi} tabMedi · ${a.fotosReferencia} fotosReferencia`,
    `  ${n(a.refsDeProduto)} product media refs read → ${a.idsDeProduto} distinct arquivo ids`,
    `  ${n(a.refsSoTolerante)} of them understood by the lenient reader ONLY`,
    `  ${n(a.refsIlegiveis)} product ref fields holding a value no reader takes`,
    `  ${n(a.mensagens)} mensagem docs → ${a.idsDeMensagem} distinct arquivo ids (with the copies below)`,
    `  ${n(a.refsForaDoPadrao)} message media refs in NEITHER known encoding`,
    ...Object.entries(a.copiasPorPai)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
      .map(([pai, q]) => `  ${n(q)} pending copies with an attachment under ${pai}`),
    '  verdicts',
    ...Object.entries(r.porClasse).map(([classe, q]) => `  ${n(q)} ${classe}`),
    '  gates (both must be 0 before the rules that use the classifier ship)',
    `  ${n(r.gateA.length)} G-a  named by a product AND restricted by the classifier`,
    ...lista(r.gateA),
    `  ${n(a.gateB.length)} G-b  produtos / tabMedi whose own id reads like a message-media id`,
    ...lista(a.gateB),
    '  lists',
    `  ${n(r.l1Marcar)} L1   marcar — the stamp list`,
    `  ${n(r.l2Compartilhado)} L2   compartilhado — named by a product and a message; stays as it is`,
    `  ${n(r.porClasse[CLASSE.semReferencia])} L3   sem-referencia — named by nobody, by folder:`,
    ...Object.entries(r.l3SemReferenciaPorPasta).map(([pasta, q]) => `      ${n(q)} ${pasta}`),
    `  ${n(r.restritosEmMediaDireto)} restricted (or to be) whose object sits directly at media/<name>`,
    `  ${n(naoReconhecidos.aMarcar + naoReconhecidos.semCarimbo)} message-shaped ids (wa_…, chat_<128hex>) ` +
      `the classifier does NOT recognise: ${naoReconhecidos.aMarcar} to be stamped, ` +
      `${naoReconhecidos.semCarimbo} left without a stamp`,
    ...Object.entries(naoReconhecidos.semCarimboPorClasse).map(
      ([classe, q]) => `      ${n(q)} ${classe}`,
    ),
    `  ${n(r.marcadosDeProduto.length)} stamped AND named by a product (candidates for --revert)`,
    ...lista(r.marcadosDeProduto),
    '  id shape | first folder | object prefix',
    ...r.formas.map((f) => `  ${n(f.n)} ${f.forma} | ${f.pasta} | ${f.objeto}`),
    `${TAG} ${escrita.carimbados} ${apply ? 'stamped' : 'to stamp'}; skipped at write: ` +
      `${escrita.deleted} deleted, ${escrita.reclassificados} reclassificado, ` +
      `${escrita.changedSinceRead} changed-since-read`,
  ];
  const abertos = r.gateA.length + a.gateB.length;
  linhas.push(
    abertos === 0
      ? `${TAG} GATES: G-a = 0, G-b = 0`
      : `${TAG} ⛔ GATES NOT MET: G-a = ${r.gateA.length}, G-b = ${a.gateB.length} — read the ids above`,
  );
  if (a.refsForaDoPadrao > 0) {
    linhas.push(
      `${TAG} ⚠️ ${a.refsForaDoPadrao} message media ref(s) in an unknown encoding were NOT ` +
        'counted as references: read the ref-fora-do-padrao rows of the out/ log',
    );
  }
  return linhas;
}

/* -------------------------------------------------------------------------- */
/*                                   --revert                                 */
/* -------------------------------------------------------------------------- */

/**
 * Remove the stamp from the documents a previous `--apply` run logged. Same
 * guard as the stamp: `lastUpdateTime` from the read, re-read and re-decide on
 * a lost precondition, a vanished document skipped. Dry-run unless `--apply`.
 */
export function runRevert(
  ids: readonly string[],
  registrar: Registrar = noConsole,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async (ctx) => {
    const conta = { removidos: 0, semCarimbo: 0, ausentes: 0, changedSinceRead: 0 };
    const patch = { [ARQUIVO_ACESSO_FIELD]: FieldValue.delete() };
    const colecao = ctx.db.collection('arquivos');

    for (let inicio = 0; inicio < ids.length; inicio += LOTE_DE_LEITURA) {
      const lote = ids.slice(inicio, inicio + LOTE_DE_LEITURA);
      const snaps = await ctx.db.getAll(...lote.map((id) => colecao.doc(id)), {
        fieldMask: [ARQUIVO_ACESSO_FIELD],
      });
      const alvos: Alvo[] = [];
      for (const snap of snaps) {
        const data = snap.exists ? ((snap.data() ?? {}) as Record<string, unknown>) : null;
        const decisao = decidirReversao(data);
        if (decisao === REVERSAO.remover && snap.updateTime !== undefined) {
          alvos.push({ ref: snap.ref, updateTime: snap.updateTime });
          continue;
        }
        ctx.sink.skip(snap.ref.path, ARQUIVO_ACESSO_FIELD, null, decisao);
        if (decisao === REVERSAO.ausente) conta.ausentes += 1;
        else conta.semCarimbo += 1;
      }

      const { resultados, primeiraFalha } = await emPiscinaOrdenada(alvos, CONCURRENCY, (alvo) =>
        gravarGuardado(ctx, alvo, patch, [ARQUIVO_ACESSO_FIELD], (data) => {
          const decisao = decidirReversao(data);
          return decisao === REVERSAO.remover ? null : decisao;
        }),
      );
      alvos.forEach((alvo, i) => {
        const r = resultados[i];
        if (r === undefined || r.status === 'rejected') return;
        const { veredito, motivo } = r.value;
        if (veredito === VEREDITO.landed) {
          ctx.sink.change(alvo.ref.path, ARQUIVO_ACESSO_FIELD, ARQUIVO_ACESSO.mensagem, null);
          conta.removidos += 1;
          return;
        }
        ctx.sink.skip(
          alvo.ref.path,
          ARQUIVO_ACESSO_FIELD,
          ARQUIVO_ACESSO.mensagem,
          motivo === undefined ? veredito : `${veredito}:${motivo}`,
        );
        if (veredito === VEREDITO.deleted) conta.ausentes += 1;
        else if (veredito === VEREDITO.reclassificado) conta.semCarimbo += 1;
        else conta.changedSinceRead += 1;
      });
      if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    }

    registrar(
      `${TAG} --revert: ${conta.removidos} stamp(s) ${ctx.apply ? 'removed' : 'to remove'}; ` +
        `skipped: ${conta.semCarimbo} sem-carimbo, ${conta.ausentes} ausente, ` +
        `${conta.changedSinceRead} changed-since-read`,
    );
    return { docsScanned: ids.length, docsChanged: conta.removidos };
  };
}

if (isMainModule(import.meta.url)) {
  const main = async (): Promise<void> => {
    const { revert, resto } = separarRevert(process.argv.slice(2));
    if (revert === null) {
      await runMigration('arquivo-acesso', runArquivoAcesso(), resto);
      return;
    }
    // Parsed here too, so the log is checked against --project before anything is read.
    const { projectId } = parseArgs(resto);
    await runMigration(
      'arquivo-acesso-revert',
      runRevert(lerLogDeRevert(revert, projectId)),
      resto,
    );
  };
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
