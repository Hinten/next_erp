/** Fixtures shared by the link audit behavior tests and staging Explain tests. */
import { randomBytes } from 'node:crypto';
import type {
  BulkWriter,
  DocumentReference,
  Firestore,
  QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { MICROS_LOWER_BOUND } from '@delfrance/core/datetime';
import { deleteDocumentSubtree } from '@delfrance/data/admin';
import {
  avisoCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  CANAL_AVISO,
  SEVERIDADE_AVISO,
  SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO,
  TIPO_AVISO,
  chaveDeAviso,
} from '@delfrance/schemas';

import { contaRefForms } from '../anuncios/integracoesComProduto';
import { AVISOS_ABERTOS_MAX, chaveDoAviso, planoDoAviso } from './auditoriaNaoEnumerados';

/* --------------------------------- the run --------------------------------- */

/** Every id this suite writes starts with this — the scope of its stale sweep. */
const PREFIXO_DA_SUITE = 'e2e-ml1200-';
/** This run's prefix: `e2e-ml1200-<8 hex>`. */
const RUN = `${PREFIXO_DA_SUITE}${randomBytes(4).toString('hex')}`;

/** A leftover older than this is a crashed run's, never a live one's. */
const IDADE_SOBRA_MS = 2 * 60 * 60 * 1000;
/**
 * At most this many leftover links per ref form, and resolved witnesses, per
 * stale sweep — a run leaves eight links in one form and seven in the other, and
 * one witness, so one pass reclaims several crashed runs and the next run picks
 * up the rest, while the sweep stays well inside `beforeAll`'s hook timeout.
 */
const LIMITE_DE_SOBRAS = 50;
/** The walk's page size here — small, so every drain crosses several cursors. */
const PAGINA = 2;

/** The synthetic conta. No `integracao` doc ever exists for it. */
const X = `${RUN}-x`;
/** Shares X's WHOLE id as a prefix — the walk's `==` and the avisos conta filter's near-miss. */
const X2 = `${X}2`;
/** The other conta the drifted produto's array already carries. */
const OUTRA = `${RUN}-outra`;
/** `paiId` of the variation child — a parent that is never created. */
const PAI = `${RUN}-pai`;
/**
 * The neighbour conta just BELOW X in both ref forms (`…-w` sorts before `…-x`)
 * — the witness (e)'s walk floor stands on. An unbounded scan that stops at its
 * Limit reads only what sorts before X's first index entry plus the page, so
 * with nothing seeded below X a walk of every conta's links can read inside the
 * ceiling on the FIRST page (no cursor, so no cursor check) and pass on its
 * counters. X2 sits ABOVE X and OUTRA has no links: neither is that witness.
 */
const W = `${RUN}-w`;
/** Where W's links hang: a produto document that is never created. */
const PRODUTO_DO_VIZINHO = `${RUN}-v`;
/** W's links PER REF FORM — each form's run sorts just below X's same form. */
const LINKS_DO_VIZINHO_POR_FORMA = 3;

/** Produto ids — lower-case suffixes, so their key order is their letter order. */
const P = {
  /** Drifted family parent: a live link on X, but the array lost X (class 2). */
  derivado: `${RUN}-a`,
  /** Variation child with a live link (class 3). */
  filho: `${RUN}-b`,
  /** `paiId: ''` — neither null nor an id. */
  paiVazio: `${RUN}-c`,
  /** Healthy anchor — what the walk must call clean. */
  saudavel: `${RUN}-h`,
  /** Only a CLOSED link on X, and the array lacks X: the heal must refuse. */
  soFechado: `${RUN}-k`,
  /** A never-published link (no item id): noise, never a finding. */
  nuncaPublicado: `${RUN}-n`,
  /** The orphan: a live link whose produto document does not exist. */
  orfao: `${RUN}-o`,
} as const;

interface LinkSemeado {
  produtoId: string;
  linkId: string;
  conta: string;
  dados: Record<string, unknown>;
}

const forma = (conta: string, i: 0 | 1): string => contaRefForms(conta)[i]!;

/**
 * Every link, RAW — through the handle's `docRef`, never `set()`: the bare
 * `integracao/<id>` ref form and a link with no item id are legacy shapes the
 * link schema rejects, and they are exactly what the walk must still read.
 */
const LINKS: readonly LinkSemeado[] = [
  {
    produtoId: P.derivado,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-A', estado: 'a', contaOuterRef: forma(X, 0) },
  },
  {
    produtoId: P.derivado,
    linkId: 'l2',
    conta: X,
    dados: { id: 'MLB-A-velho', estado: 'c', contaOuterRef: forma(X, 1) },
  },
  {
    produtoId: P.filho,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-B', estado: 'a', contaOuterRef: forma(X, 1) },
  },
  {
    produtoId: P.paiVazio,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-C', estado: 'a', contaOuterRef: forma(X, 0) },
  },
  {
    produtoId: P.saudavel,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-H', estado: 'a', contaOuterRef: forma(X, 1) },
  },
  // X2's live link sits on the SAME produto: the `==` must not admit it into X's walk.
  {
    produtoId: P.saudavel,
    linkId: 'l2',
    conta: X2,
    dados: { id: 'MLB-H2', estado: 'a', contaOuterRef: forma(X2, 0) },
  },
  {
    produtoId: P.soFechado,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-K', estado: 'c', contaOuterRef: forma(X, 0) },
  },
  {
    produtoId: P.nuncaPublicado,
    linkId: 'l1',
    conta: X,
    dados: { estado: 'a', contaOuterRef: forma(X, 0) },
  },
  {
    produtoId: P.orfao,
    linkId: 'l1',
    conta: X,
    dados: { id: 'MLB-O', estado: 'a', contaOuterRef: forma(X, 1) },
  },
  // W, the neighbour BELOW X, alternating ref forms. CLOSED, so no link counts
  // toward W's membership and the deployed link trigger reads and writes
  // nothing for them (`planLinkChange` fast path) — on a produto never created.
  ...Array.from(
    { length: 2 * LINKS_DO_VIZINHO_POR_FORMA },
    (_, i): LinkSemeado => ({
      produtoId: PRODUTO_DO_VIZINHO,
      linkId: `l${i + 1}`,
      conta: W,
      dados: { id: `MLB-W${i + 1}`, estado: 'c', contaOuterRef: forma(W, i % 2 === 0 ? 0 : 1) },
    }),
  ),
];

/** X's links in `__name__` order — derived from the seed, never read back. */
function caminhosOrdenados(links: readonly LinkSemeado[]): string[] {
  return links
    .map((l) => ({ produtoId: l.produtoId, linkId: l.linkId }))
    .sort((a, b) =>
      a.produtoId === b.produtoId
        ? a.linkId < b.linkId
          ? -1
          : 1
        : a.produtoId < b.produtoId
          ? -1
          : 1,
    )
    .map(({ produtoId, linkId }) =>
      produtoMercadoLivreLinkCollection.docPath({ produtoId }, linkId),
    );
}

/** Every link of X, both ref forms. */
const CAMINHOS_DE_X = caminhosOrdenados(LINKS.filter((l) => l.conta === X));
/**
 * X's links PER STORED REF FORM, each in `__name__` order — what the audit's
 * walk reads, one form after the other (`contaRefForms(X)` order).
 */
const FORMAS_DE_X = contaRefForms(X).map((ref) => ({
  ref,
  caminhos: caminhosOrdenados(LINKS.filter((l) => l.conta === X && l.dados.contaOuterRef === ref)),
}));

/** Ids handed to cleanup BEFORE each write, so a half-done seed is still reclaimed. */
const escritos = { produtos: new Set<string>(), avisos: new Set<string>() };

/* --------------------------------- helpers --------------------------------- */

/** Exclusive upper bound of a prefix range — the last character incremented. */
function fimDoPrefixo(prefixo: string): string {
  return `${prefixo.slice(0, -1)}${String.fromCharCode(prefixo.charCodeAt(prefixo.length - 1) + 1)}`;
}

/**
 * Diagnostic output for the CI log — the plans and the read counters, which are
 * the calibration evidence for `explainPlan.mjs` (`no-console` allows only
 * `console.warn`/`error`, and this is neither).
 */
function relatar(linha: string): void {
  process.stdout.write(`${linha}\n`);
}

/**
 * A failure counter plus the FIRST rejection — `BulkWriter.delete` rejects per
 * document, never per batch, so the count alone would say "something failed"
 * with no cause (a permission or quota failure must be visible).
 */
interface Contagem {
  falhas: number;
  primeiroErro?: unknown;
}

/**
 * Queue one delete on `writer`. A per-document rejection is RECORDED, never
 * swallowed: counted, and the first one kept for the error a failed cleanup
 * throws — the `deleteDocumentSubtree` precedent (packages/data
 * `deleteSubtree.ts`, `firstError ??= err`). It does not rethrow there because
 * a delete promise is not awaited per document; the cleanup's verdict is.
 */
function apagar(writer: BulkWriter, ref: DocumentReference, contagem: Contagem): void {
  writer.delete(ref).catch((err: unknown) => {
    contagem.falhas += 1;
    contagem.primeiroErro ??= err;
  });
}

/** Fold the subtree reports into the shared count, once their writer has closed. */
function somarRelatorios(
  contagem: Contagem,
  relatorios: readonly Awaited<ReturnType<typeof deleteDocumentSubtree>>[],
): void {
  for (const r of relatorios) {
    contagem.falhas += r.failedDeletes;
    if (r.firstError !== undefined) contagem.primeiroErro ??= r.firstError;
  }
}

/** The first recorded rejection, as one log-safe line. */
function descreverErro(err: unknown): string {
  return isGrpcStatusError(err) ? `${err.code} ${err.message}` : String(err);
}

async function contasDo(db: Firestore, produtoId: string): Promise<unknown> {
  const snap = await produtoCollection.docRef(db, {}, produtoId).get();
  return (snap.data() as Record<string, unknown> | undefined)?.integracoesComProduto;
}

async function semearProduto(
  db: Firestore,
  produtoId: string,
  paiId: string | null,
  contas: string[],
): Promise<void> {
  escritos.produtos.add(produtoId);
  // Through the handle's validated `set()`: a COMPLETE produto (schema
  // defaults), so nothing else reading staging's produtos meets a half-shaped
  // one. `nome` carries the run prefix like every other id here.
  await produtoCollection.set(db, {}, produtoId, {
    nome: produtoId,
    paiId,
    integracoesComProduto: contas,
  });
}

/**
 * A per-run uid no operator has: the bell drops a row addressed to somebody
 * else (header, "Safety").
 */
const DESTINATARIO_NENHUM = `${RUN}-ninguem`;
/**
 * `criadoEm` of every seeded OPEN row — early 1973, so they sort LAST under a
 * newest-first read and never displace a real row from its page (header,
 * "Safety"; it does not HIDE them — `destinatarioUid` does). `MICROS_LOWER_BOUND`
 * because it is the smallest number the handle stores verbatim: below it
 * `microsSinceEpoch` reads a number as MILLISECONDS and stores it ×1000 (the
 * `1_000_000` this used to be landed as `1_000_000_000` — measured on staging,
 * 2026-10-09).
 */
const CRIADO_NO_INICIO_DOS_TEMPOS_US = MICROS_LOWER_BOUND;
/**
 * `resolvidoEm` of the RESOLVED witness — a FIXED value (2100-01-01, in µs), so
 * the stale sweep finds a crashed run's witness with one closed point on
 * `avisos(resolvidoEm)`, the `[null]` read's twin, instead of a document-key
 * range (see {@link varrerSobrasAntigas}). In the FUTURE on purpose: the daily
 * retention sweep (`sweepAvisosResolvidos`, apps/functions) deletes a resolved
 * row once `resolvidoEm < now − 90 days`, so a past sentinel would be in its
 * reach mid-run, and (d)/(e) need the witness to exist. Above
 * `MICROS_LOWER_BOUND`, so stored verbatim — (d) asserts it, because the point
 * read finds nothing the moment the handle rewrites it.
 */
const RESOLVIDO_SENTINELA_US = Date.UTC(2100, 0, 1) * 1000;

/**
 * An OPEN aviso row through the handle's validated `set()` — kept out of every
 * operator's bell (header, "Safety"). Never `escreverAviso`: that stamps
 * `criadoEm` now and addresses nobody, which is exactly what the bell shows.
 */
async function semearAvisoAberto(
  db: Firestore,
  chave: string,
  campos: Record<string, unknown>,
): Promise<void> {
  escritos.avisos.add(chave);
  await avisoCollection.set(db, {}, chave, {
    severidade: SEVERIDADE_AVISO.informativo,
    destinatarioUid: DESTINATARIO_NENHUM,
    criadoEm: CRIADO_NO_INICIO_DOS_TEMPOS_US,
    atualizadoEm: CRIADO_NO_INICIO_DOS_TEMPOS_US,
    resolvidoEm: null,
    ...campos,
  });
}

/**
 * An aviso row, already RESOLVED at {@link RESOLVIDO_SENTINELA_US}, through the
 * handle's validated `set()`.
 */
async function semearAvisoResolvido(
  db: Firestore,
  chave: string,
  campos: Record<string, unknown>,
): Promise<void> {
  escritos.avisos.add(chave);
  const agoraUs = Date.now() * 1000;
  await avisoCollection.set(db, {}, chave, {
    severidade: SEVERIDADE_AVISO.informativo,
    criadoEm: agoraUs,
    atualizadoEm: agoraUs,
    resolvidoEm: RESOLVIDO_SENTINELA_US,
    resolucaoMotivo: 'e2e-staging-seed',
    ...campos,
  });
}

/** The aviso fields `planoDoAviso` would write for this produto — minus the key parts. */
function avisoDoPlano(
  conta: string,
  produtoId: string,
  situacao: (typeof SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO)[keyof typeof SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO],
  itemId: string,
): Record<string, unknown> {
  const plano = planoDoAviso(conta, produtoId, situacao, new Set([itemId]));
  return {
    tipo: plano.tipo,
    canal: plano.canal,
    params: plano.params,
    motivo: plano.motivo,
    urlInterna: plano.urlInterna,
  };
}

/* --------------------------- the avisos it seeds --------------------------- */

const TIPO = TIPO_AVISO.anuncioForaDaSincronizacao;
const AVISO = {
  /** X's OPEN row, canal mercadoLivre — one of the two (d) must keep. */
  aberto1: chaveDoAviso(X, P.filho),
  /** X's other OPEN mercadoLivre row. */
  aberto2: chaveDoAviso(X, P.paiVazio),
  /** X's row, canal shopee — the read must project the stored canal. */
  outroCanal: chaveDoAviso(X, P.orfao),
  /** X2's row: X's whole id as a prefix — only the WHOLE conta segment tells them apart. */
  outraConta: chaveDoAviso(X2, P.saudavel),
  /** Same conta and entidade, ANOTHER tipo. */
  outroTipo: chaveDeAviso({
    tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
    conta: X,
    entidade: P.filho,
  }),
  /** This tipo and canal, no entidade — `<tipo>:X`, an id this producer never writes. */
  semEntidade: chaveDeAviso({ tipo: TIPO, conta: X }),
  /** This tipo and canal, a fourth segment — no `chaveDeAviso` output either. */
  segmentoExtra: `${chaveDoAviso(X, P.filho)}:x`,
  /**
   * X's row of this tipo and canal, RESOLVED: it would be one of X's rows were it
   * open, so the read must not return it — and it is the witness (e)'s floor
   * stands on: a range that runs past `[null]` into the resolved history scans it.
   */
  resolvido: chaveDoAviso(X, P.derivado),
} as const;

/** The rows seeded OPEN — every one of them is in the read's result. */
const AVISOS_ABERTOS: readonly string[] = [
  AVISO.aberto1,
  AVISO.aberto2,
  AVISO.outroCanal,
  AVISO.outraConta,
  AVISO.outroTipo,
  AVISO.semEntidade,
  AVISO.segmentoExtra,
];
/** The rows seeded RESOLVED — none of them is. */
const AVISOS_RESOLVIDOS: readonly string[] = [AVISO.resolvido];

/* ------------------------------ seed + cleanup ----------------------------- */

/** The two tipos this suite seeds — the only avisos its stale sweep may claim. */
const TIPOS_DA_SUITE: readonly string[] = [TIPO, TIPO_AVISO.estoqueAcimaDoDisponivel];

/** An aviso id this SUITE wrote: one of its tipos, then a suite-prefixed conta. */
function ehAvisoDaSuite(chave: string): boolean {
  return TIPOS_DA_SUITE.some((tipo) => chave.startsWith(`${tipo}:${PREFIXO_DA_SUITE}`));
}

/**
 * What the stale sweep reclaims: every produto (the root of its subtree) and
 * every aviso of this suite that `admitir` accepts. Shared by
 * {@link varrerSobrasAntigas} (admitting what is older than
 * {@link IDADE_SOBRA_MS}) and `afterAll` (admitting this run's ids — the check
 * that these reads REACH everything the seed writes: a leftover they cannot
 * reach stays on staging for good).
 *
 * ⚠️ No document-KEY range anywhere, and that is the point of its shape.
 * Neither collection has an index that LEADS with `__key__` (Enterprise creates
 * none), so a key range seeks nothing: the planner scans a whole index and cuts
 * the range in a residual Filter. On the plan proxy (the SDK's pipeline
 * translation, read as `lib/firebase/explainPlan.mjs` reads it) the produtos key
 * range this sweep used to open with read 221 index rows of
 * `produtos(paiId, integracoesComProduto, __key__)` to return 1, and its avisos
 * key ranges read every aviso through `avisos(resolvidoEm)` (staging,
 * 2026-10-09; `__planos__/faixa-de-avisos-por-where.txt` is that avisos shape).
 * Each read here is a closed range or point on a declared index instead, and
 * its proxy plan scanned exactly the rows it returned that same day:
 *  - the PRODUTOS are found through their links: the CG
 *    `produtoMercadoLivre(contaOuterRef, __name__)` index over the suite's
 *    prefix in each ref form (a `• Limit`, no sort). Every produto the seed
 *    writes gets a link under a suite conta, and one subtree delete per produto
 *    takes it, its links and the trigger's history rows together — the links of
 *    a produto document that never existed too. A produto a crash left with no
 *    link yet (the seed's first writes) is the web e2e lanes' `e2e-` sweep's;
 *  - the OPEN avisos ride `avisos(resolvidoEm)` as the `[null]` point — the
 *    audit's own read, keys only — and are kept here by id;
 *  - the RESOLVED witness rides the same index as the
 *    `[RESOLVIDO_SENTINELA_US]` point, which is why it is seeded at that value.
 * A produto is claimed only when its OWN id carries the suite prefix: a suite
 * conta's link under any other produto would be a bug somewhere, never a reason
 * to delete a real produto's subtree on a shared project.
 */
async function encontrarSobras(
  db: Firestore,
  admitir: (snap: QueryDocumentSnapshot) => boolean,
): Promise<{ produtos: DocumentReference[]; avisos: DocumentReference[] }> {
  const produtos = new Map<string, DocumentReference>();
  for (const prefixoRef of contaRefForms(PREFIXO_DA_SUITE)) {
    const links = await produtoMercadoLivreLinkCollection
      .groupQuery(db)
      .where('contaOuterRef', '>=', prefixoRef)
      .where('contaOuterRef', '<', fimDoPrefixo(prefixoRef))
      .select()
      .limit(LIMITE_DE_SOBRAS)
      .get();
    for (const doc of links.docs.filter(admitir)) {
      const produtoId = doc.ref.parent.parent?.id;
      if (produtoId == null || !produtoId.startsWith(PREFIXO_DA_SUITE)) continue;
      produtos.set(produtoId, produtoCollection.docRef(db, {}, produtoId));
    }
  }
  const avisos: DocumentReference[] = [];
  const pontos: readonly { resolvidoEm: number | null; limite: number }[] = [
    // The whole bell, keys only — capped where the audit caps the same read.
    { resolvidoEm: null, limite: AVISOS_ABERTOS_MAX + 1 },
    { resolvidoEm: RESOLVIDO_SENTINELA_US, limite: LIMITE_DE_SOBRAS },
  ];
  for (const { resolvidoEm, limite } of pontos) {
    const snap = await avisoCollection
      .ref(db, {})
      .where('resolvidoEm', '==', resolvidoEm)
      .select()
      .limit(limite)
      .get();
    for (const doc of snap.docs) {
      if (ehAvisoDaSuite(doc.id) && admitir(doc)) avisos.push(doc.ref);
    }
  }
  return { produtos: [...produtos.values()], avisos };
}

/**
 * Reclaim THIS suite's leftovers from a crashed run — anything under
 * {@link PREFIXO_DA_SUITE} older than {@link IDADE_SOBRA_MS}, so a concurrent
 * live run is never touched — found by {@link encontrarSobras}, whose every read
 * is bounded. Best-effort: it logs and moves on; the verified cleanup is
 * `afterAll`'s.
 */
async function varrerSobrasAntigas(db: Firestore): Promise<number> {
  const corte = Date.now() - IDADE_SOBRA_MS;
  const velho = (snap: QueryDocumentSnapshot): boolean => snap.createTime.toMillis() < corte;
  const writer = db.bulkWriter();
  const contagem: Contagem = { falhas: 0 };
  const relatorios: Awaited<ReturnType<typeof deleteDocumentSubtree>>[] = [];
  let removidos = 0;
  try {
    const { produtos, avisos } = await encontrarSobras(db, velho);
    for (const produto of produtos) {
      const relatorio = await deleteDocumentSubtree(db, produto, { writer });
      relatorios.push(relatorio);
      removidos += relatorio.documentsDeleted;
    }
    for (const aviso of avisos) {
      apagar(writer, aviso, contagem);
      removidos += 1;
    }
  } finally {
    await writer.close();
  }
  // Only final now: the subtree reports count failures their (shared) writer
  // settled during `close()`.
  somarRelatorios(contagem, relatorios);
  if (contagem.falhas > 0) {
    relatar(
      `[staging] stale sweep: ${contagem.falhas} delete(s) failed — the next run retries; ` +
        `first: ${descreverErro(contagem.primeiroErro)}`,
    );
  }
  return removidos;
}

async function semearProdutosELinks(db: Firestore): Promise<void> {
  await semearProduto(db, P.derivado, null, [OUTRA]);
  await semearProduto(db, P.filho, PAI, []);
  await semearProduto(db, P.paiVazio, '', [X]);
  await semearProduto(db, P.saudavel, null, [X]);
  await semearProduto(db, P.soFechado, null, [OUTRA]);
  await semearProduto(db, P.nuncaPublicado, null, []);
  // The orphan's id joins cleanup although no produto doc is written: its link
  // subcollection hangs under a missing parent, which `deleteDocumentSubtree`
  // reaches through `listCollections()`. W's produto is the same shape.
  escritos.produtos.add(P.orfao);
  escritos.produtos.add(PRODUTO_DO_VIZINHO);

  for (const l of LINKS) {
    await produtoMercadoLivreLinkCollection
      .docRef(db, { produtoId: l.produtoId }, l.linkId)
      .set(l.dados);
  }
}

async function semearAvisos(db: Firestore): Promise<void> {
  await semearAvisoAberto(
    db,
    AVISO.aberto1,
    avisoDoPlano(X, P.filho, SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao, 'MLB-B'),
  );
  await semearAvisoAberto(
    db,
    AVISO.aberto2,
    avisoDoPlano(X, P.paiVazio, SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.paiIdInvalido, 'MLB-C'),
  );
  await semearAvisoAberto(db, AVISO.outroCanal, {
    ...avisoDoPlano(X, P.orfao, SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.produtoAusente, 'MLB-O'),
    canal: CANAL_AVISO.shopee,
  });
  await semearAvisoAberto(
    db,
    AVISO.outraConta,
    avisoDoPlano(X2, P.saudavel, SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao, 'MLB-H2'),
  );
  await semearAvisoAberto(db, AVISO.outroTipo, {
    tipo: TIPO_AVISO.estoqueAcimaDoDisponivel,
    canal: CANAL_AVISO.mercadoLivre,
  });
  for (const chave of [AVISO.semEntidade, AVISO.segmentoExtra]) {
    await semearAvisoAberto(db, chave, { tipo: TIPO, canal: CANAL_AVISO.mercadoLivre });
  }
  await semearAvisoResolvido(
    db,
    AVISO.resolvido,
    avisoDoPlano(X, P.derivado, SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao, 'MLB-A'),
  );
}

/** Everything still standing after cleanup — empty when clean. */
async function sobras(db: Firestore): Promise<string[]> {
  const restos: string[] = [];
  for (const id of escritos.produtos) {
    const ref = produtoCollection.docRef(db, {}, id);
    if ((await ref.get()).exists) restos.push(ref.path);
    for (const col of await ref.listCollections()) {
      const um = await col.select().limit(1).get();
      if (!um.empty) restos.push(`${col.path}/…`);
    }
  }
  const links = await produtoMercadoLivreLinkCollection
    .groupQuery(db)
    .where('contaOuterRef', 'in', [...contaRefForms(X), ...contaRefForms(X2), ...contaRefForms(W)])
    .select()
    .get();
  restos.push(...links.docs.map((d) => d.ref.path));
  for (const chave of escritos.avisos) {
    if ((await avisoCollection.docRef(db, {}, chave).get()).exists) restos.push(`avisos/${chave}`);
  }
  return restos;
}

async function limpar(db: Firestore): Promise<void> {
  const writer = db.bulkWriter();
  const contagem: Contagem = { falhas: 0 };
  const relatorios: Awaited<ReturnType<typeof deleteDocumentSubtree>>[] = [];
  try {
    for (const id of escritos.produtos) {
      relatorios.push(
        await deleteDocumentSubtree(db, produtoCollection.docRef(db, {}, id), { writer }),
      );
    }
    for (const chave of escritos.avisos) {
      apagar(writer, avisoCollection.docRef(db, {}, chave), contagem);
    }
  } finally {
    // Every queued delete settles here — the subtree reports' failure counts are
    // only final once the shared writer has closed.
    await writer.close();
  }
  somarRelatorios(contagem, relatorios);
  if (contagem.falhas > 0) {
    throw new Error(
      `staging cleanup: ${contagem.falhas} delete(s) failed under ${RUN} — first: ` +
        descreverErro(contagem.primeiroErro),
      { cause: contagem.primeiroErro },
    );
  }
}

export {
  AVISO,
  AVISOS_ABERTOS,
  AVISOS_RESOLVIDOS,
  CAMINHOS_DE_X,
  FORMAS_DE_X,
  LINKS,
  OUTRA,
  P,
  PAGINA,
  PREFIXO_DA_SUITE,
  RESOLVIDO_SENTINELA_US,
  RUN,
  X,
  X2,
  contasDo,
  encontrarSobras,
  escritos,
  limpar,
  relatar,
  semearAvisos,
  semearProdutosELinks,
  sobras,
  varrerSobrasAntigas,
};
