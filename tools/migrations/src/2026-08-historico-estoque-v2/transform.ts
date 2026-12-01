/**
 * Pure transform for the `historicoEstoque` v1 → v2 reshape (ADR 0014).
 *
 * v1 stored `quantidade` / `quantidadeReservada` as a **signed delta for a
 * movement but the ABSOLUTE counted value for a balanço**, told apart only by
 * `ehBalanco`. A field whose meaning depends on a discriminator cannot be
 * summed, and summing the ledger is exactly what the Mercado Livre sweep now
 * does to answer "what was the stock at time T".
 *
 * v2 records a real signed delta on every row and adds the join keys the
 * collection never had:
 *
 * | v2 | from v1 |
 * |---|---|
 * | `movimento` / `movimentoReservada` | `quantidade` / `quantidadeReservada`, **except on a balanço** |
 * | `saldo` / `saldoReservada` | `quantidadeDepois` / `quantidadeReservadaDepois` |
 * | `parentId` / `depositoOuterRef` | the document PATH (never stored on the row) — or, under a legacy auto-id estoque, the PARENT estoque's own fields |
 *
 * ---- ⚠️ Auto-id estoques (migrations scan-audit, finding 14).
 *
 * The path only yields the keys when the estoque id is the canonical
 * `est-<produtoId>-<depositoId>` (`makeEstoqueUid`). The legacy corpus also
 * holds estoques at Firestore AUTO-ids — the Flutter balanço created a missing
 * estoque with `Estoque.references(...).save(parent: …)` (no docId) and wrote its
 * `HistoricoEstoque(ehBalanco: true)` under whichever estoque it kept. Leaving
 * those rows without `depositoOuterRef` does NOT fail open: the ML sweep's ledger
 * aggregate FILTERS on `depositoOuterRef`, so a keyless row is neither summed nor
 * counted by `countIf(not(exists('movimento')))` — the pair reads as unmoved and
 * the sweep can skip a send. The same row under a canonical estoque would force
 * one. So for those rows the keys come from the parent estoque document
 * ({@link chavesDoEstoque}): `parentId` from the PATH (authoritative), checked
 * against the estoque's stored `parentId`, and the depósito from the estoque's
 * stored `depositoOuterRef`, canonicalised and validated — never copied blind.
 * A parent that is missing, or whose fields do not resolve, is `sem-chaves`:
 * untouched and reported under its own verdict, apart from the junk bucket.
 *
 * Known residual: when an auto-id AND a canonical estoque coexist at one
 * (produto, depósito), both now feed the aggregate's Σmovimento while the sweep
 * reads one row's quantity, so opposite movements under the two could net to
 * zero. Rare — the legacy balanço deletes duplicate estoques — but possible.
 *
 * ---- ⚠️ The balanço is the case that cannot be assumed.
 *
 * A balanço's v1 `quantidade` is the counted value, so its delta is
 * `contado − anterior` and `anterior` is only knowable when the row also carries
 * `quantidadeAntes`. The pedido sync always wrote that pair; the read-free
 * manual path never did, and a balanço is exactly what the manual path writes.
 * So for most balanços the delta is **unrecoverable**, and this transform
 * **refuses to invent one**: it OMITS `movimento` and reports a skip.
 *
 * ⚠️ Omits — it does not write `movimento: null`. The ML sweep detects an
 * unreadable row with `countIf(not(exists('movimento')))`, so *absent* is the
 * one wire representation of "unknown" the fail-open path can see (ADR 0014).
 * An explicit null would read as present, be skipped by `sum` anyway, and land
 * the pair back in the silent-skip hole the counter exists to close. Zod still
 * surfaces it as `movimento: null` to readers — absent on the wire, null in the
 * model, both meaning unknown.
 *
 * An unknown reads as *fail OPEN* downstream (the sweep sends rather than
 * skips), which is the whole reason the v2 readers were written that way.
 * Guessing `contado` as if it were a delta would instead be silently wrong in
 * the one direction nothing can detect.
 *
 * ---- Idempotent: a row already carrying `movimento` is left alone, so a
 * re-run after a partial pass is a no-op on what already converted.
 */

/** A row's classification — what the migration decided and why. */
export type HistoricoV2Verdict =
  /** Already v2 (or already processed) — nothing to write. */
  | { kind: 'ja-migrado' }
  /** Not a stock-history row shape we recognize — left untouched, reported. */
  | { kind: 'sem-dados' }
  /**
   * A readable row whose join keys could not be established — neither from the
   * path nor from the parent estoque (see {@link MOTIVO_SEM_CHAVES}). Left
   * untouched, reported apart from `sem-dados` so `--report-only` sizes it.
   */
  | { kind: 'sem-chaves'; motivo: string }
  /** Converted; `patch` is the field set to merge. */
  | { kind: 'migrado'; patch: Record<string, unknown> }
  /**
   * Converted, but the signed delta could not be derived — `patch` carries
   * everything else and OMITS `movimento` entirely (see the module doc: absent
   * is what the sweep's fail-open counter looks for). `motivo` names why.
   */
  | { kind: 'movimento-desconhecido'; patch: Record<string, unknown>; motivo: string };

function numeroOuNull(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

/**
 * Derive `parentId` and `depositoOuterRef` from the document path —
 * `produtos/{produtoId}/estoques/{estoqueId}/historicoEstoque/{rowId}`, where
 * the estoque id is `est-<produtoId>-<depositoId>` (`makeEstoqueUid`).
 *
 * The depósito id is recovered by stripping the KNOWN prefix
 * `est-<produtoId>-` rather than by splitting on `-`: both ids may legally
 * contain hyphens, so a positional split would truncate them. Returns `null`
 * for anything that does not match, which the caller reports rather than
 * guessing at.
 */
export function chavesDoPath(path: string): { parentId: string; depositoId: string } | null {
  const partes = path.split('/').filter(Boolean);
  const i = partes.indexOf('produtos');
  if (i < 0 || partes.length < i + 4) return null;
  const parentId = partes[i + 1];
  const estoqueId = partes[i + 3];
  if (!parentId || !estoqueId) return null;
  const prefixo = `est-${parentId}-`;
  if (!estoqueId.startsWith(prefixo)) return null;
  const depositoId = estoqueId.slice(prefixo.length);
  return depositoId === '' ? null : { parentId, depositoId };
}

/**
 * The PARENT estoque fields {@link chavesDoEstoque} reads — and therefore the
 * `getAll` field mask the walk fetches the parent with. A field the decision
 * reads but the mask omits would arrive absent and silently change the verdict;
 * `transform.test.ts` pins that the decision reads nothing else.
 */
export const CAMPOS_DO_ESTOQUE_PAI = ['parentId', 'depositoOuterRef'] as const;

/** What the walk found at a row's parent estoque path (a point read). */
export type EstoquePai = { existe: false } | { existe: true; data: unknown };

/** Why a readable row got no join keys — the `sem-chaves` reasons, tallied by `--report-only`. */
export const MOTIVO_SEM_CHAVES = {
  pathForaDoProduto:
    'path fora de produtos/{p}/estoques/{e} — sem produto/estoque de onde ler as chaves',
  naoConsultado: 'estoque pai não consultado (erro do chamador)',
  estoqueAusente: 'estoque pai ausente — histórico órfão de um estoque apagado',
  estoqueIlegivel: 'estoque pai sem dados legíveis',
  parentIdDiverge: 'parentId do estoque pai diverge do produto do path',
  depositoIrreconhecivel:
    'depositoOuterRef do estoque pai ausente ou irreconhecível (não é depositos/<id>)',
} as const;

/**
 * The produto id and the parent estoque's document path of a row at
 * `…produtos/{p}/estoques/{e}/…`, or `null` when the path has no such parent.
 * The estoque path is what the walk point-reads when {@link chavesDoPath} fails.
 */
export function estoquePaiDoPath(path: string): { parentId: string; estoquePath: string } | null {
  const partes = path.split('/').filter(Boolean);
  const i = partes.indexOf('produtos');
  if (i < 0 || partes.length < i + 4 || partes[i + 2] !== 'estoques') return null;
  const parentId = partes[i + 1];
  const estoqueId = partes[i + 3];
  if (!parentId || !estoqueId) return null;
  return { parentId, estoquePath: partes.slice(0, i + 4).join('/') };
}

/**
 * The depósito id of a stored `depositoOuterRef`, or `null` unless it is EXACTLY
 * one `depositos/<id>` document in either accepted form (`documents/depositos/<id>`
 * or the bare `depositos/<id>`). A ref to another collection, a nested tail
 * (`depositos/d/sub/x`) or a non-string is refused — copying an unrecognised
 * pointer would turn a visible data problem into a plausible wrong join key
 * (the `deposito-outer-ref` pass's own rule).
 *
 * ⚠️ Matched on the RAW string, not through `toOuterRefOrNull`: that reader folds
 * empty segments, so `depositos//X` or `/documents/depositos/X/` would come out
 * as depósito X here while `deposito-outer-ref` classifies the very same value as
 * `desconhecido`. The two passes must agree on what one depósito is.
 */
export function depositoIdDoRef(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(?:documents\/)?depositos\/([^/]+)$/.exec(raw);
  return m ? m[1]! : null;
}

/**
 * The join keys of a row under a NON-canonical estoque id, from its parent
 * estoque document. `parentId` always comes from the PATH (where the row
 * actually lives); the estoque's stored `parentId` is only a cross-check — when
 * present (non-empty) and different, the row is refused rather than guessed.
 * Reads only {@link CAMPOS_DO_ESTOQUE_PAI} of the estoque.
 */
export function chavesDoEstoque(
  path: string,
  estoquePai: EstoquePai | undefined,
): { parentId: string; depositoId: string } | { motivo: string } {
  const local = estoquePaiDoPath(path);
  if (local == null) return { motivo: MOTIVO_SEM_CHAVES.pathForaDoProduto };
  if (estoquePai === undefined) return { motivo: MOTIVO_SEM_CHAVES.naoConsultado };
  if (!estoquePai.existe) return { motivo: MOTIVO_SEM_CHAVES.estoqueAusente };
  const data = estoquePai.data;
  if (data == null || typeof data !== 'object' || Array.isArray(data)) {
    return { motivo: MOTIVO_SEM_CHAVES.estoqueIlegivel };
  }
  const estoque = data as Record<string, unknown>;
  const parentIdGravado = estoque.parentId;
  if (
    parentIdGravado !== undefined &&
    parentIdGravado !== null &&
    parentIdGravado !== '' &&
    parentIdGravado !== local.parentId
  ) {
    return { motivo: MOTIVO_SEM_CHAVES.parentIdDiverge };
  }
  const depositoId = depositoIdDoRef(estoque.depositoOuterRef);
  if (depositoId == null) return { motivo: MOTIVO_SEM_CHAVES.depositoIrreconhecivel };
  return { parentId: local.parentId, depositoId };
}

/** A row that will never be written whatever the keys: junk, or already v2. */
function vereditoSemChaves(data: unknown): HistoricoV2Verdict | null {
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return { kind: 'sem-dados' };
  // Idempotence: v2 rows carry `movimento`. Present (even null-after-a-previous
  // partial pass is ambiguous, so only a NUMBER counts as converted) ⇒ skip.
  if (numeroOuNull((data as Record<string, unknown>).movimento) != null) {
    return { kind: 'ja-migrado' };
  }
  return null;
}

/**
 * The parent estoque path the walk must point-read for this row, or `null` when
 * it needs none: junk and already-v2 rows are decided without keys, a canonical
 * estoque id yields them from the path, and a path with no estoque parent has
 * nothing to read. Mirrors {@link planHistoricoV2}'s order exactly, so a row
 * this says needs no read never reaches the `naoConsultado` branch there.
 */
export function estoquePaiAConsultar(data: unknown, path: string): string | null {
  if (vereditoSemChaves(data) != null) return null;
  if (chavesDoPath(path) != null) return null;
  return estoquePaiDoPath(path)?.estoquePath ?? null;
}

/**
 * Classify + convert ONE `historicoEstoque` row. Pure: the caller supplies the
 * stored data, the document path and — for a row under a non-canonical estoque
 * id ({@link estoquePaiAConsultar}) — what it read at the parent estoque, and
 * decides what to write. A canonical estoque id never consults `estoquePai`.
 */
export function planHistoricoV2(
  data: unknown,
  path: string,
  estoquePai?: EstoquePai,
): HistoricoV2Verdict {
  const semChaves = vereditoSemChaves(data);
  if (semChaves != null) return semChaves;
  const row = data as Record<string, unknown>;

  let chaves = chavesDoPath(path);
  if (chaves == null) {
    const doEstoque = chavesDoEstoque(path, estoquePai);
    if ('motivo' in doEstoque) return { kind: 'sem-chaves', motivo: doEstoque.motivo };
    chaves = doEstoque;
  }

  const quantidade = numeroOuNull(row.quantidade);
  const reservada = numeroOuNull(row.quantidadeReservada);
  const depois = numeroOuNull(row.quantidadeDepois);
  const reservadaDepois = numeroOuNull(row.quantidadeReservadaDepois);
  const antes = numeroOuNull(row.quantidadeAntes);
  const reservadaAntes = numeroOuNull(row.quantidadeReservadaAntes);

  const base: Record<string, unknown> = {
    parentId: chaves.parentId,
    depositoOuterRef: `documents/depositos/${chaves.depositoId}`,
    saldo: depois,
    saldoReservada: reservadaDepois,
  };

  // A balanço stored ABSOLUTES in the delta fields (`ehBalanco: true`, or the
  // structured `tipo` when the row has one).
  const ehBalanco = row.ehBalanco === true || row.tipo === 'balanco';
  if (!ehBalanco) {
    // Every other row already held a signed delta — a straight rename. A row
    // with NO `quantidade` at all records nothing readable, so it takes the
    // unknown path rather than a confident 0. (A missing `quantidadeReservada`
    // is different and genuinely means 0: the reservation did not move.)
    if (quantidade == null) {
      return {
        kind: 'movimento-desconhecido',
        patch: base,
        motivo: 'movimentação sem quantidade — nada legível para converter (fail-open)',
      };
    }
    return {
      kind: 'migrado',
      patch: { ...base, movimento: quantidade, movimentoReservada: reservada ?? 0 },
    };
  }

  // Balanço: the delta is `contado − anterior`, and `anterior` is only on the
  // row when a transactional writer produced it.
  if (quantidade != null && antes != null) {
    return {
      kind: 'migrado',
      patch: {
        ...base,
        movimento: quantidade - antes,
        movimentoReservada:
          reservada != null && reservadaAntes != null ? reservada - reservadaAntes : null,
        // A balanço's counted value IS the resulting saldo, even when the row
        // never recorded `quantidadeDepois`.
        saldo: depois ?? quantidade,
        saldoReservada: reservadaDepois ?? reservada,
      },
    };
  }

  return {
    kind: 'movimento-desconhecido',
    // `movimento` / `movimentoReservada` are deliberately ABSENT from the patch.
    patch: {
      ...base,
      saldo: depois ?? quantidade,
      saldoReservada: reservadaDepois ?? reservada,
    },
    motivo:
      quantidade == null
        ? 'balanço sem quantidade contada'
        : 'balanço sem quantidadeAntes — o delta assinado não é recuperável (fail-open)',
  };
}
