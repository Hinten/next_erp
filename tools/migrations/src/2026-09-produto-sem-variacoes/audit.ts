import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  emPiscinaOrdenada,
  isMainModule,
  runMigration,
} from '../runner';
import {
  classificarProduto,
  componentesDeMuitos,
  depositoIdDoRef,
  linhasDoResumoDeMuitos,
  montarLinha,
  PAPEIS_A_REVISAR,
  resumirEstoques,
  type DonoDeComposicao,
  type EstoqueBruto,
  type ProdutoBruto,
  type ProdutoSemVariacoesRow,
  type ResumoEstoque,
  type VereditoProduto,
} from './predicate';

/**
 * AUDIT (read-only): produtos that hold their OWN stock because they have no
 * variation children — the legacy "Produto Simples" shape — #1402.
 *
 *   pnpm --filter @delfrance/migrations audit:produto-sem-variacoes --project <id>
 *
 * ## Why
 *
 * #1398 settles that **a produto never holds available stock; the sellable unit
 * is always a child**. The legacy corpus disagrees — see the header of
 * `predicate.ts` for the two Flutter sources. This counts the disagreement, and
 * the count is what tells `migrate.ts` — the one-time conversion beside it — what
 * it has to handle. Run this FIRST: it is the only thing that reports how many
 * units are reserved (those stay on the parent) and how many estoque rows sit at
 * non-canonical doc ids, which are the two shapes the conversion cannot invent.
 *
 * `census-up-single.ts:9-15` puts the reason better than a restatement would:
 * *"'we think the corpus is empty' and 'we counted and it is empty' are not the
 * same claim, and only one of them survives being wrong."*
 *
 * ## No `--apply`, by construction
 *
 * Minting a produto document and relocating real inventory is not something a
 * census gets to do, and per root `CLAUDE.md` rule 8 a bulk write against
 * production belongs in the coordinated cutover window (#1402 is that step).
 * The flag is REJECTED rather than ignored, so nobody can assume it worked.
 *
 * ## One index per walk — the document key — and deliberately so
 *
 * Every walk here is a plain `orderBy(documentId())` key-order scan with the
 * tests done in memory, riding the DECLARED key indexes `produtos(__name__ ASC)`,
 * `pedidos(__name__ ASC)` and `balanco(__name__ ASC)` (#1895, listed in
 * `key-walks.json`). Enterprise has no implicit key index: without one every
 * page re-scans the whole collection (staging, #1895: 1,665 index rows read per
 * page of 300 on `pedidos`). Those key indexes are the ONLY ones this needs.
 *
 * ⚠️ `where('paiId','==',null)` looks cheaper and is a trap. On Firestore
 * ENTERPRISE an undeclared filter never throws `FAILED_PRECONDITION` — it
 * silently full-scans and bills data scanned (rule 1) — and `produtos(paiId ASC,
 * nome ASC)` exists but would then have to serve a query it was not declared
 * for. More to the point it would not help: this census must see EVERY produto
 * anyway, because "has children" is only knowable by observing some other
 * document's `paiId`.
 *
 * ## One pass, not N queries
 *
 * `census-up-single.ts:136` asks `where('paiId','==',<id>).limit(1)` per
 * candidate. That is right for its universe — a handful of Mercado Livre links —
 * and wrong for this one, where the candidate set is the whole catalogue and
 * that shape would cost one query per produto.
 *
 * Instead a single key-order pass buffers a compact record per produto and
 * derives, for free, three things a per-candidate query could not: which parents
 * have children (every child names its own parent), which produtos are named by
 * some kit's `componentesKitKeys`, and which `paiId`s point at nothing.
 *
 * ⚠️ That buffer is the one scaling limit here — roughly 200 bytes per produto,
 * so a 500k-produto catalogue is ~100MB of heap. The buffered count is printed;
 * if it is ever surprising, that is the number to react to.
 *
 * ## Optional passes
 *
 * Collateral questions cost extra reads (the first two a full collection scan
 * each), so they are opt-in and their columns read `null` — "not measured" — when they do not run.
 * `null` rather than `false`, because "no open pedido reserves against this" and
 * "we did not look" must never be the same value in a report someone sizes a
 * migration from.
 *
 *   --target pedidos     count open reservations per produto (scans `pedidos`)
 *   --target balancos    flag produtos inside an OPEN balanço (scans `balanco`)
 *   --target residuais   also read estoques for produtos that ALREADY have
 *                        children, to size the risk-2 residual
 *   --target familia-de-muitos
 *                        split the kit components naming a family of SEVERAL
 *                        children by who owns the composition, and list the ones
 *                        to review (no extra walk: one estoque read per distinct
 *                        component parent listed)
 *
 * Combine with commas: `--target pedidos,balancos,residuais`.
 */

/**
 * Documents per page of each key walk. A walk is latency-bound, about 400 ms a page
 * whatever its size: `medir:pedidos` read a 30,000-pedido slice in about 47 s at 300 a page
 * and in 12.6 s at 1000, which comes to about 4.5 min against 72 s for all of `pedidos`
 * (`migracacao-teste`, 2026-12-03, `medir-caminhadas-pedidos.README.md`). The rows read,
 * and so the cost, are the same.
 */
const PAGE_SIZE = 1000;

/**
 * How many `estoques` subcollection reads are in flight at once. Each is one
 * collection-scoped `get()` under ONE parent — index-free and bounded to that
 * parent's few rows — so the cost was never data scanned but wall-clock: one
 * awaited round trip per root produto, in series. The authoritative census
 * re-runs after `--apply`, inside the freeze, where that series is downtime.
 * 32 because these are reads only (no write ramp to respect) and it keeps the
 * client's channel pool unremarkable.
 */
export const CONCORRENCIA_ESTOQUE = 32;

/**
 * How many produtos one prefetch window covers. The reads for a window all
 * settle before its rows are classified and logged IN CORPUS ORDER, so the
 * JSONL, every counter and the kit max-fan-out tie-break (first `>` wins) are
 * exactly what the serial loop produced. A window, rather than one pool over
 * the whole catalogue, keeps at most this many `ResumoEstoque`s alive at once;
 * the cost is one drain of the pool per window (≈ one round trip per 1024).
 */
export const JANELA_ESTOQUE = 1024;

/*
 * ⚠️ The closed projection lists. Each walk below reads only these fields, and
 * under a `.select()` anything NOT listed comes back ABSENT — which is not a
 * neutral default here: an absent `ultimaModificacao` IS a finding (#1213), so a
 * field read in `lerProduto`/`predicate.ts` and forgotten here would report
 * "sem ultimaModificacao" on every produto, or turn into a silent `undefined`
 * elsewhere. Add the field here in the SAME change that starts reading it.
 * `audit.test.ts` runs against a fake that really projects, pins that every
 * top-level field a reader touches is listed, and pins that a projected run
 * equals an unprojected one on a corpus exercising every field.
 *
 * Why project at all: `produtos` carries media/anexo arrays, `precos` and
 * marketplace denorms, and `migrate.ts` already projects the same walk for that
 * reason. `pedidos` must still ship the whole `itens` map (its KEYS are the
 * answer, and Firestore cannot project keys), so that saving is partial.
 */

/** Read by `lerProduto` and by `lerCorpus` (`paiId`, `componentesKitKeys`). */
export const CAMPOS_PRODUTO_CENSO = [
  'nome',
  'sku',
  'paiId',
  'ehKit',
  'publicado',
  'ultimaModificacao',
  'componentesKitKeys',
] as const;

/**
 * The same walk under `--target familia-de-muitos`. The kit MAP is asked for only
 * there: it is the biggest field of the list, and no other number needs it.
 */
export const CAMPOS_PRODUTO_FAMILIA_DE_MUITOS = [
  ...CAMPOS_PRODUTO_CENSO,
  'ehKitVirtual',
  'componentesKit',
] as const;

/** Read by `contarReservasAbertas`, `reservaLegadaAberta` and `produtosDosItens`. */
export const CAMPOS_PEDIDO_RESERVA = [
  'estoqueAplicado.reservado',
  'dataIndisponivelEstoque',
  'dataRemocaoEstoque',
  'itens',
] as const;

/** Read by `lerDepositosEmBalanco`. */
export const CAMPOS_BALANCO = ['estado', 'depositoOuterRef'] as const;

/** Read by `lerEstoques` — exactly `EstoqueBruto` minus the doc id. */
export const CAMPOS_ESTOQUE = ['depositoOuterRef', 'quantidade', 'quantidadeReservada'] as const;

/** Above this, the in-memory buffer is worth a word in the output. */
const AVISO_BUFFER = 200_000;

/** Which verdicts get a JSONL row. The rest are counted only — see `run`. */
const VEREDITOS_RELATADOS: ReadonlySet<VereditoProduto> = new Set<VereditoProduto>([
  'simples-com-estoque',
  'simples-sem-estoque',
  'orfao',
]);

/**
 * Page any collection by document id — stable cursor, bounded memory. Rides the
 * collection's declared `__name__ ASC` key index (#1895, `key-walks.json`).
 */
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

/* -------------------------------------------------------------------------- */
/*                          Pass 1 — the produtos walk                        */
/* -------------------------------------------------------------------------- */

interface Corpus {
  /** Every produto, in the order read. */
  produtos: ProdutoBruto[];
  /** Every produto id that exists — answers "does this `paiId` point at anything?". */
  ids: Set<string>;
  /** Every id that some other produto names as its `paiId` → how many do. */
  paisComFilhos: Map<string, number>;
  /** produto id → how many OTHER produtos list it in `componentesKitKeys`. */
  referenciasDeKit: Map<string, number>;
  /** Every produto carrying a composition. `null` = not asked for. */
  composicoes: Array<Omit<DonoDeComposicao, 'nFilhos'>> | null;
}

/**
 * ⚠️ `Object.hasOwn` for `ultimaModificacao`, not `?? null`. An ABSENT key makes
 * the produto invisible to `/produtos`, whose `defaultQuery` orders by it and
 * whose `orderBy` skips documents missing the ordered field (#1213). A stored
 * `null` is fine. Collapsing the two would hide the finding.
 */
function lerProduto(doc: QueryDocumentSnapshot): ProdutoBruto {
  const data = doc.data() as Record<string, unknown>;
  return {
    id: doc.id,
    nome: data.nome,
    sku: data.sku,
    paiId: data.paiId,
    ehKit: data.ehKit,
    publicado: data.publicado,
    ultimaModificacao: Object.hasOwn(data, 'ultimaModificacao')
      ? data.ultimaModificacao
      : undefined,
  };
}

async function lerCorpus(ctx: MigrationContext, comComposicoes: boolean): Promise<Corpus> {
  const corpus: Corpus = {
    produtos: [],
    ids: new Set(),
    paisComFilhos: new Map(),
    referenciasDeKit: new Map(),
    composicoes: comComposicoes ? [] : null,
  };
  const campos = comComposicoes ? CAMPOS_PRODUTO_FAMILIA_DE_MUITOS : CAMPOS_PRODUTO_CENSO;

  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...campos))) {
    for (const doc of docs) {
      const data = doc.data() as Record<string, unknown>;
      corpus.ids.add(doc.id);
      corpus.produtos.push(lerProduto(doc));

      const paiId = data.paiId;
      if (typeof paiId === 'string' && paiId !== '') {
        corpus.paisComFilhos.set(paiId, (corpus.paisComFilhos.get(paiId) ?? 0) + 1);
      }

      if (corpus.composicoes) {
        const mapa = data.componentesKit;
        if (typeof mapa === 'object' && mapa !== null) {
          corpus.composicoes.push({
            kitId: doc.id,
            paiId: typeof paiId === 'string' && paiId !== '' ? paiId : null,
            ehKit: data.ehKit,
            ehKitVirtual: data.ehKitVirtual,
            componentesKit: mapa as Record<string, unknown>,
          });
        }
      }

      // `componentesKitKeys` is the array-contains index of `componentesKit`'s
      // map keys, written together and never one without the other
      // (`onProdutoDeleted.ts:73-78`). Reading the array avoids walking the map.
      const chaves = data.componentesKitKeys;
      if (Array.isArray(chaves)) {
        for (const chave of chaves) {
          if (typeof chave !== 'string' || chave === '') continue;
          corpus.referenciasDeKit.set(chave, (corpus.referenciasDeKit.get(chave) ?? 0) + 1);
        }
      }
    }
  }

  return corpus;
}

/* -------------------------------------------------------------------------- */
/*                          Pass 2 — the optional walks                       */
/* -------------------------------------------------------------------------- */

/**
 * How many pedidos currently hold a reservation against each produto.
 *
 * ## ⚠️ Two sources, because one of them is empty on the corpus that matters
 *
 * `estoqueAplicado` is the authoritative answer — it is the map the release
 * diffs against (`estoquePlan.ts:249-274`), so it says which pedido actually
 * holds a reservation rather than which estado *should* hold one.
 *
 * It is also **server-owned and written ONLY by `sincronizarEstoquePedido`**
 * (`pedido.ts:154-158`), and a Firestore import fires no Cloud Functions
 * triggers (root `CLAUDE.md` rule 8). So on the imported corpus — the one this
 * census exists to measure — every pre-cutover pedido carries no snapshot at
 * all, and keying on it alone would report a confident **0** for every produto:
 * "we measured, nothing reserves against this", about a corpus whose
 * reservations are real. That is the null-vs-zero collapse this whole report is
 * built to avoid, reproduced one level up.
 *
 * So a pedido with no snapshot falls back to the LEGACY marker the same
 * docblock names: `dataIndisponivelEstoque` set with `dataRemocaoEstoque`
 * still null — stock made unavailable and not yet physically removed. Its
 * reserved produtos are the `itens` map keys.
 *
 * ⚠️ The two sources are not equivalent and the report says which answered.
 * The snapshot is post-kit-expansion (it names COMPONENTS); `itens` names the
 * produto each LINE carries, so a legacy kit sale is counted against the kit
 * rather than its components. For sizing "which produtos have reservations
 * that will strand on a parent" that is the right granularity anyway — the
 * pedido line is what the release decrements — but it is a different question
 * from the one the snapshot answers, and conflating them silently would be the
 * same mistake in a smaller place.
 */
interface ReservasAbertas {
  /** produto id → how many pedidos hold a reservation against it. */
  porProduto: Map<string, number>;
  pedidosLidos: number;
  /** Pedidos answered by `estoqueAplicado.reservado`. */
  viaSnapshot: number;
  /** Pedidos answered by the legacy `dataIndisponivelEstoque` marker. */
  viaLegado: number;
}

/** The legacy marker: stock made unavailable, not yet removed. */
function reservaLegadaAberta(data: Record<string, unknown>): boolean {
  return data.dataIndisponivelEstoque != null && data.dataRemocaoEstoque == null;
}

/** The produto ids a pedido's `itens` map names — one per LINE, kits unexpanded. */
function produtosDosItens(data: Record<string, unknown>): string[] {
  const itens = data.itens;
  if (typeof itens !== 'object' || itens === null) return [];
  return Object.keys(itens as Record<string, unknown>).filter(
    // `'NONE'` / `''` are the schema's "no produto bound" keys (`pedido.ts:256`).
    (k) => k !== '' && k !== 'NONE',
  );
}

async function contarReservasAbertas(ctx: MigrationContext): Promise<ReservasAbertas> {
  const porProduto = new Map<string, number>();
  let pedidosLidos = 0;
  let viaSnapshot = 0;
  let viaLegado = 0;

  const contar = (produtoId: string): void => {
    porProduto.set(produtoId, (porProduto.get(produtoId) ?? 0) + 1);
  };

  // ⚠️ Under the projection a pedido whose `estoqueAplicado` has no `reservado`
  // comes back with no usable `reservado` either way (key absent, or `{}`), so it
  // still falls through to the legacy marker exactly as an unprojected read did.
  for await (const docs of pagesByDocId(
    ctx.db.collection('pedidos').select(...CAMPOS_PEDIDO_RESERVA),
  )) {
    for (const doc of docs) {
      pedidosLidos += 1;
      const data = doc.data() as Record<string, unknown>;

      const aplicado = data.estoqueAplicado;
      const reservado =
        typeof aplicado === 'object' && aplicado !== null
          ? (aplicado as Record<string, unknown>).reservado
          : null;

      if (typeof reservado === 'object' && reservado !== null) {
        const ids = Object.entries(reservado as Record<string, unknown>)
          .filter(([, qtd]) => typeof qtd === 'number' && Number.isFinite(qtd) && qtd > 0)
          .map(([produtoId]) => produtoId);
        if (ids.length > 0) {
          viaSnapshot += 1;
          for (const id of ids) contar(id);
        }
        // A snapshot that exists and reserves nothing is a MEASURED zero for
        // this pedido — the legacy fallback must not second-guess it.
        continue;
      }

      if (!reservaLegadaAberta(data)) continue;
      const ids = produtosDosItens(data);
      if (ids.length === 0) continue;
      viaLegado += 1;
      for (const id of ids) contar(id);
    }
  }

  return { porProduto, pedidosLidos, viaSnapshot, viaLegado };
}

/**
 * The depósitos covered by an OPEN balanço.
 *
 * ⚠️ An open balanço stores `estado: null` — the unstored `'aberto'`
 * (`balanco.ts:95-108`). Filtering in memory rather than with `where('estado','==',null)`
 * keeps the walk on its key index alone (no filter index) and treats an ABSENT
 * key the same as a stored null, which `balancoAceitaLancamento` also does.
 */
async function lerDepositosEmBalanco(ctx: MigrationContext): Promise<Set<string>> {
  const depositos = new Set<string>();

  for await (const docs of pagesByDocId(ctx.db.collection('balanco').select(...CAMPOS_BALANCO))) {
    for (const doc of docs) {
      const data = doc.data() as Record<string, unknown>;
      if (data.estado != null) continue;
      const depositoId = depositoIdDoRef(data.depositoOuterRef);
      if (depositoId != null) depositos.add(depositoId);
    }
  }

  return depositos;
}

/* -------------------------------------------------------------------------- */
/*                              Estoque per produto                           */
/* -------------------------------------------------------------------------- */

async function lerEstoques(ctx: MigrationContext, produtoId: string): Promise<ResumoEstoque> {
  const snap = await ctx.db
    .collection(`produtos/${produtoId}/estoques`)
    .select(...CAMPOS_ESTOQUE)
    .get();
  const brutos: EstoqueBruto[] = snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    return {
      docId: d.id,
      depositoOuterRef: data.depositoOuterRef,
      quantidade: data.quantidade,
      quantidadeReservada: data.quantidadeReservada,
    };
  });
  return resumirEstoques(produtoId, brutos);
}

/* -------------------------------------------------------------------------- */
/*            Kit components that name a family of SEVERAL children           */
/* -------------------------------------------------------------------------- */

/**
 * `--target familia-de-muitos`: the split the conversion's warning prints, then
 * one JSONL row per component of the roles to review (`PAPEIS_A_REVISAR`).
 * Returns how many rows it wrote.
 *
 * The component parent's OWN stock says which symptom the kit has: units there
 * mean it sells them, none means it publishes 0 whatever the variations hold.
 * One read per DISTINCT component parent listed, `CONCORRENCIA_ESTOQUE` at a time.
 *
 * ⚠️ It suggests no variation, on purpose: that choice is the operator's.
 */
async function relatarFamiliaDeMuitos(
  ctx: MigrationContext,
  corpus: Corpus,
  composicoes: NonNullable<Corpus['composicoes']>,
): Promise<number> {
  const nFilhosDe = (id: string): number => corpus.paisComFilhos.get(id) ?? 0;
  const achados = composicoes.flatMap((c) =>
    componentesDeMuitos({ ...c, nFilhos: nFilhosDe(c.kitId) }, nFilhosDe),
  );
  log(
    `[produto-sem-variacoes] ${achados.length} componente(s) de kit apontam para uma família de ` +
      `VÁRIOS filhos. Pelo papel do produto dono da composição:`,
  );
  for (const linha of linhasDoResumoDeMuitos(achados)) log(linha);

  const aRevisar = achados.filter((a) => PAPEIS_A_REVISAR.has(a.papel));
  const pais = [...new Set(aRevisar.map((a) => a.componenteId))];
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(pais, CONCORRENCIA_ESTOQUE, (id) =>
    lerEstoques(ctx, id),
  );
  const estoqueDoPai = new Map<string, ResumoEstoque>();
  pais.forEach((id, i) => {
    const lido = resultados[i];
    // No catch (rule 6): the pool only recorded the rejection.
    if (lido?.status !== 'fulfilled') throw primeiraFalha?.reason;
    estoqueDoPai.set(id, lido.value);
  });

  const produtoPorId = new Map(corpus.produtos.map((p) => [p.id, p]));
  const composicaoPorId = new Map(composicoes.map((c) => [c.kitId, c]));
  let comDisponivel = 0;
  let semDisponivel = 0;
  let naoLimitam = 0;
  let deFilhoUnico = 0;

  for (const { kitId, componenteId, papel } of aRevisar) {
    const kit = composicaoPorId.get(kitId)!;
    const estoque = estoqueDoPai.get(componenteId)!;
    const bruto = kit.componentesKit?.[componenteId];
    const entrada = (typeof bruto === 'object' && bruto !== null ? bruto : {}) as Record<
      string,
      unknown
    >;
    const kitEhFilhoUnico = kit.paiId != null && nFilhosDe(kit.paiId) === 1;

    // Counted apart, never filtered out: such a component does not bound the kit
    // today, and #1835 makes every component bound it.
    if (entrada.limitarEstoque === false) naoLimitam += 1;
    else if (estoque.moveriaTotal > 0) comDisponivel += 1;
    else semDisponivel += 1;
    if (kitEhFilhoUnico) deFilhoUnico += 1;

    const doKit = produtoPorId.get(kitId);
    const doComponente = produtoPorId.get(componenteId);
    ctx.sink.change(
      `produtos/${kitId}`,
      'kit-com-familia-de-muitos',
      texto(doKit?.sku) ?? '(sem sku)',
      {
        papel,
        kitId,
        kitNome: texto(doKit?.nome),
        kitSku: texto(doKit?.sku),
        kitPaiId: kit.paiId,
        kitEhFilhoUnico,
        kitPublicado: doKit?.publicado === true,
        ehKit: kit.ehKit === true,
        ehKitVirtual: kit.ehKitVirtual === true,
        componenteId,
        componenteNome: texto(doComponente?.nome),
        componenteSku: texto(doComponente?.sku),
        componenteFilhos: nFilhosDe(componenteId),
        quantidade: entrada.quantidade ?? null,
        limitarEstoque: entrada.limitarEstoque ?? null,
        disponivelNoPaiDoComponente: estoque.moveriaTotal,
        estoqueDoPaiDoComponente: estoque.linhas.map((l) => ({
          depositoId: l.depositoId,
          quantidade: l.quantidade,
          quantidadeReservada: l.quantidadeReservada,
          disponivel: l.disponivel,
        })),
      },
    );
  }

  log(
    `[produto-sem-variacoes] a REVISAR: ${aRevisar.length} componente(s), uma linha cada no JSONL ` +
      `(kit-com-familia-de-muitos). Em ${comDisponivel} o pai do componente tem unidades ` +
      `disponíveis (o kit vende essas); em ${semDisponivel} não tem (o kit publica 0, e uma ` +
      `venda deixa a linha do pai negativa); em ${naoLimitam} limitarEstoque=false (hoje o ` +
      `componente não limita o kit nem é baixado na venda)`,
  );
  log(
    `[produto-sem-variacoes] desses, ${deFilhoUnico} estão no filho único de um kit: a composição ` +
      `se corrige no pai`,
  );
  return aRevisar.length;
}

const texto = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/* -------------------------------------------------------------------------- */
/*                                    Run                                     */
/* -------------------------------------------------------------------------- */

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is a CENSUS, not a migration: it has no --apply path. Minting a produto and ' +
        'relocating real inventory belongs in the coordinated cutover window (#1402), per ' +
        'root CLAUDE.md rule 8. Read the JSONL under out/ and size the conversion from it.',
    );
  }

  const quer = (alvo: string): boolean => ctx.args.targets.includes(alvo);

  const corpus = await lerCorpus(ctx, quer('familia-de-muitos'));
  log(`[produto-sem-variacoes] ${corpus.produtos.length} produtos lidos`);
  if (corpus.produtos.length > AVISO_BUFFER) {
    log(
      `[produto-sem-variacoes] ⚠️ ${corpus.produtos.length} produtos em memória — ` +
        'acima do esperado; confira o uso de heap antes de confiar no resultado.',
    );
  }

  const reservas = quer('pedidos') ? await contarReservasAbertas(ctx) : null;
  if (reservas) {
    log(
      `[produto-sem-variacoes] ${reservas.pedidosLidos} pedido(s) lidos; ` +
        `${reservas.viaSnapshot} via estoqueAplicado, ${reservas.viaLegado} via o marcador legado ` +
        `(dataIndisponivelEstoque sem dataRemocaoEstoque); ` +
        `${reservas.porProduto.size} produto(s) com reserva aberta`,
    );
    if (reservas.viaSnapshot === 0 && reservas.pedidosLidos > 0) {
      // Expected on a freshly imported corpus and worth saying out loud: an
      // import fires no triggers, so nothing has written a snapshot yet.
      log(
        '[produto-sem-variacoes] nenhum pedido carrega estoqueAplicado — ' +
          'corpus recém-importado; a contagem vem inteira do marcador legado.',
      );
    }
  }
  // Nothing to measure at all ⇒ the column stays `null`, never 0.
  const reservasMedidas = reservas != null && reservas.pedidosLidos > 0;
  const depositosEmBalanco = quer('balancos') ? await lerDepositosEmBalanco(ctx) : null;
  if (depositosEmBalanco) {
    log(`[produto-sem-variacoes] ${depositosEmBalanco.size} depósito(s) com balanço aberto`);
  }
  const lerResiduais = quer('residuais');

  const porVeredito = new Map<VereditoProduto, number>();
  let docsChanged = 0;
  // ⚠️ TWO sets of accumulators, deliberately. `--target residuais` reports on
  // produtos that ALREADY have children — the conversion never touches one of
  // those — so folding them into the conversion totals would make "how many units
  // sit on a converted produto" depend on which flags the operator passed. Same corpus, same conversion, two different answers is the
  // exact failure this report exists to prevent.
  const conversao = { moveria: 0, ficariaNoPai: 0, naoCanonica: 0, depositoRuim: 0 };
  const residual = { produtos: 0, unidades: 0, naoCanonica: 0, depositoRuim: 0 };
  /**
   * Kit exposure — `referenciasDeKit` has been built for free on the pass-1 walk
   * since this script was written, and reached only the per-row
   * `nKitsQueReferenciam`. There was no headline, so the two questions a human
   * actually has to answer before the window were unanswerable from the report:
   *
   *  - **how many kit references name a produto the conversion converts** —
   *    since the conversion makes the EXISTING document the sole child (it keeps
   *    its id and its stock), every one of them stays valid and none is
   *    repointed. The line says so, so a rehearsal reading a large number does not
   *    mistake it for work (the 2026-12-03 corpus: 30 480);
   *  - **the WORST fan-out for a single produto** — ADR 0014 measured ~2 000 kits
   *    sharing one component on the printed-shirt catalogue. The conversion no
   *    longer repoints any of them, but a pointer stamped on a family that ALREADY
   *    exists fires `onProdutoChanged.reapontarKitsQueReferenciam` over every kit
   *    naming it, and whether that cascade fits inline is decided by this number.
   */
  const kits = { refsParaConverter: 0, maxPorProduto: 0, produtoMaisReferenciado: '' };

  const paiIdDe = (produto: ProdutoBruto): string | null =>
    typeof produto.paiId === 'string' && produto.paiId !== '' ? produto.paiId : null;
  // Only a root produto pays for the estoque read — and a root that already
  // has children only under `--target residuais`. It depends on the corpus and
  // the flags alone, so it is known before any read is issued.
  const precisaEstoque = (produto: ProdutoBruto): boolean =>
    paiIdDe(produto) == null && (!corpus.paisComFilhos.has(produto.id) || lerResiduais);

  /**
   * Classify, count and log ONE produto. Runs strictly in corpus order — the
   * prefetch below changes only WHEN `resumo` was read, never the order in which
   * rows reach the JSONL or the accumulators.
   */
  const processar = (produto: ProdutoBruto, resumo: ResumoEstoque | null): void => {
    const paiId = paiIdDe(produto);
    const temFilhos = corpus.paisComFilhos.has(produto.id);

    const veredito = classificarProduto({
      paiId,
      paiExiste: paiId != null && corpus.ids.has(paiId),
      temFilhos,
      resumo,
    });
    porVeredito.set(veredito, (porVeredito.get(veredito) ?? 0) + 1);

    // ⚠️ Counted for EVERY produto, above the `relatar` gate — the max fan-out is
    // a property of the corpus, and a produto whose verdict earns no JSONL row can
    // still be the one sitting in two thousand kits.
    const nKits = corpus.referenciasDeKit.get(produto.id) ?? 0;
    if (nKits > kits.maxPorProduto) {
      kits.maxPorProduto = nKits;
      kits.produtoMaisReferenciado = produto.id;
    }
    if (veredito === 'simples-com-estoque' || veredito === 'simples-sem-estoque') {
      kits.refsParaConverter += nKits;
    }

    const ehResiduoDeFamilia = veredito === 'ja-familia' && resumo?.temEstoque === true;

    const relatar = VEREDITOS_RELATADOS.has(veredito) || (ehResiduoDeFamilia && lerResiduais);
    if (!relatar) return;

    if (resumo) {
      const alvo = ehResiduoDeFamilia ? null : conversao;
      if (alvo) {
        alvo.moveria += resumo.moveriaTotal;
        alvo.ficariaNoPai += resumo.ficariaNoPaiTotal;
        if (resumo.nLinhasNaoCanonicas > 0) alvo.naoCanonica += 1;
        if (resumo.nDepositosIrreconheciveis > 0) alvo.depositoRuim += 1;
      } else {
        residual.produtos += 1;
        residual.unidades += resumo.quantidadeTotal;
        if (resumo.nLinhasNaoCanonicas > 0) residual.naoCanonica += 1;
        if (resumo.nDepositosIrreconheciveis > 0) residual.depositoRuim += 1;
      }
    }

    const emBalancoAberto =
      depositosEmBalanco == null || resumo == null
        ? null
        : resumo.linhas.some((l) => l.depositoId != null && depositosEmBalanco.has(l.depositoId));

    docsChanged += 1;
    registrar(
      ctx,
      montarLinha({
        produto,
        veredito,
        resumo,
        nKitsQueReferenciam: corpus.referenciasDeKit.get(produto.id) ?? 0,
        emBalancoAberto,
        nPedidosAbertosQueReservam: reservasMedidas
          ? (reservas!.porProduto.get(produto.id) ?? 0)
          : null,
      }),
    );
  };

  // Bounded, order-preserving prefetch: per window, the estoque reads run
  // `CONCORRENCIA_ESTOQUE` at a time; then the window is processed serially in
  // corpus order. Read-only, so there is no write race to tier (rule 7 n/a).
  for (let inicio = 0; inicio < corpus.produtos.length; inicio += JANELA_ESTOQUE) {
    const janela = corpus.produtos.slice(inicio, inicio + JANELA_ESTOQUE);
    const aLer = janela.filter(precisaEstoque);
    const { resultados, primeiraFalha } = await emPiscinaOrdenada(
      aLer,
      CONCORRENCIA_ESTOQUE,
      (produto) => lerEstoques(ctx, produto.id),
    );

    let proximoLido = 0;
    for (const produto of janela) {
      let resumo: ResumoEstoque | null = null;
      if (precisaEstoque(produto)) {
        const lido = resultados[proximoLido];
        proximoLido += 1;
        // A read that failed (or never started because another one had failed)
        // stops the run HERE: every produto before it in corpus order has been
        // logged — the same prefix the serial loop left — and nothing after it.
        // No catch (rule 6): the pool only recorded the rejection, and it is
        // rethrown unchanged.
        if (lido?.status !== 'fulfilled') throw primeiraFalha?.reason;
        resumo = lido.value;
      }
      processar(produto, resumo);
    }
  }

  log(
    `[produto-sem-variacoes] por veredito: ${
      [...porVeredito.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'nenhum'
    }`,
  );
  // ⚠️ Every line below is scoped to the CONVERSION — roots with no children.
  // `--target residuais` can only ADD the block after it; it never widens these.
  // ⚠️ The conversion moves NO stock: the produto it converts becomes the sole
  // child and keeps its rows, its reservations and its ledger. These two lines
  // size what stays put, never what moves.
  log(
    `[produto-sem-variacoes] unidades disponíveis nos produtos que viram filho único ` +
      `(ficam onde estão — a conversão não move estoque): ${conversao.moveria}`,
  );
  log(
    `[produto-sem-variacoes] unidades reservadas nesses produtos (reserva de pedido aberto — ` +
      `continua válida, no mesmo id): ${conversao.ficariaNoPai}`,
  );
  log(
    `[produto-sem-variacoes] produtos com linha de estoque não canônica: ${conversao.naoCanonica}; ` +
      `com depositoOuterRef irreconhecível: ${conversao.depositoRuim}`,
  );
  log(
    lerResiduais
      ? `[produto-sem-variacoes] RESÍDUO (fora da conversão): ${residual.produtos} família(s) já ` +
          `existente(s) ainda guardam ${residual.unidades} unidade(s) no pai — ` +
          `${residual.naoCanonica} com linha não canônica, ${residual.depositoRuim} com depósito irreconhecível`
      : '[produto-sem-variacoes] famílias existentes NÃO foram medidas (use --target residuais)',
  );
  log(
    `[produto-sem-variacoes] composições de kit que nomeiam um produto a converter: ` +
      `${kits.refsParaConverter} referência(s) — continuam válidas (o produto vira o filho ` +
      `único e mantém o id); a conversão não reaponta nenhuma`,
  );
  log(
    kits.maxPorProduto > 0
      ? `[produto-sem-variacoes] pior fan-out: o produto ${kits.produtoMaisReferenciado} é ` +
          `componente de ${kits.maxPorProduto} kit(s) — é este número que decide se o reaponte ` +
          `automático de uma família já existente cabe inline ou precisa de fila (ADR 0014 ` +
          `mediu ~2000 no pior caso)`
      : `[produto-sem-variacoes] nenhum produto é componente de kit`,
  );
  // No silent caps: say what was counted but not written out.
  log(
    `[produto-sem-variacoes] o JSONL traz apenas ${[...VEREDITOS_RELATADOS].join(', ')}` +
      `${lerResiduais ? ' e as famílias com resíduo' : ''}; 'filho' e 'ja-familia' são só contados.`,
  );
  if (!reservasMedidas) {
    log('[produto-sem-variacoes] reservas de pedido NÃO foram medidas (use --target pedidos)');
  }
  if (depositosEmBalanco == null) {
    log('[produto-sem-variacoes] balanços abertos NÃO foram medidos (use --target balancos)');
  }
  if (corpus.composicoes) {
    docsChanged += await relatarFamiliaDeMuitos(ctx, corpus, corpus.composicoes);
  } else {
    log(
      '[produto-sem-variacoes] componentes que apontam para uma família de vários filhos NÃO ' +
        'foram medidos (use --target familia-de-muitos)',
    );
  }

  return { docsScanned: corpus.produtos.length, docsChanged };
}

/**
 * One JSONL line per reported produto. Uses `sink.change` because the runner's
 * counters and log format are already wired to it — `from` carries the verdict
 * and `to` the forensic payload, rather than an intended write, since this
 * script can never write. Same shape as the #931 audit.
 */
function registrar(ctx: MigrationContext, row: ProdutoSemVariacoesRow): void {
  ctx.sink.change(row.produtoPath, row.veredito, row.sku ?? '(sem sku)', {
    produtoId: row.produtoId,
    nome: row.nome,
    sku: row.sku,
    paiId: row.paiId,
    ehKit: row.ehKit,
    publicado: row.publicado,
    semUltimaModificacao: row.semUltimaModificacao,
    estoque: row.estoque,
    nKitsQueReferenciam: row.nKitsQueReferenciam,
    emBalancoAberto: row.emBalancoAberto,
    nPedidosAbertosQueReservam: row.nPedidosAbertosQueReservam,
  });
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

if (isMainModule(import.meta.url)) {
  await runMigration('produto-sem-variacoes', run, process.argv.slice(2), { reportOnly: true });
}

export { run };
