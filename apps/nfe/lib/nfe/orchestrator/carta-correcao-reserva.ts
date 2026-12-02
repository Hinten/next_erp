/**
 * CC-e sequence reservation (#1676, #1094 F1b-4).
 *
 * SEFAZ keeps `(chNFe, tpEvento, nSeqEvento)` unique (MOC 7.0 rule 3P15-10 →
 * cStat 573), so the `nSeqEvento` IS the identity of a carta. It used to be
 * `count(concluido, aguardandoVinculo) + 1`, read outside any transaction:
 * two requests could pick the same N, a resend after a lost reply picked N + 1
 * and registered a SECOND carta, and a 573 — stored as `error`, which the count
 * skipped — made every retry send the same N and get 573 again, forever.
 *
 * Now every send is anchored by a reservation created in a transaction BEFORE
 * the send:
 *
 * - **`reservarSequenciaCce`** reads the nfev4 doc and the WHOLE (tiny)
 *   `cartacorrecao` subcollection and decides on that snapshot alone
 *   (`decidirReservaCce`): a carta in flight is answered, the latest held
 *   carta with the same text is reused, otherwise N = the highest sequence any
 *   record may hold at SEFAZ + 1 (`proximaSequenciaCce` — a max, never a count,
 *   so gaps in the imported legacy corpus cannot make it collide), created
 *   under the deterministic id `cce-NN-k`. Two racers that read the same
 *   snapshot compute the same id and collide on ALREADY_EXISTS (ADR 0011
 *   tier 0) whatever the database's phantom-read semantics; the loser re-runs
 *   and sees the winner.
 * - **`retomarReservaCce`** takes over an orphaned reservation (its send died
 *   with the request) after {@link CCE_RESERVA_ORFA_MS}, bumping `envios`, so
 *   two takeovers serialise on the record; past {@link MAX_ENVIOS_CCE} it closes
 *   the record instead.
 * - **`gravarDesfechoCce`** is the ONE writer of an outcome onto a record,
 *   guarded on its own `tx.get`: `concluido` is final (only a missing `nProt`
 *   or `xml_proc_evento` is filled in), a REGISTERED outcome — a SEFAZ fact
 *   about the `(chNFe, 110110, N)` key — overwrites any other estado, and every
 *   other outcome is a compare-and-set on the estado, `envios` and `retries`
 *   the caller read.
 *
 * ⚠️ Gaps are legal for a CC-e: MOC 7.0 Tabela 5-40 rule GA03 only bounds
 * `nSeqEvento` to 1–20 (the "último + 1" rule, P13-14, is the prorrogação
 * event's). That is what lets a record whose outcome is UNKNOWN hold its
 * sequence: skipping a number costs one of twenty, re-using one SEFAZ may hold
 * costs a 573 and a consSit.
 */
import type { Firestore } from 'firebase-admin/firestore';

import { coerceToMillis } from '@delfrance/core/datetime';
import { cartaCorrecaoCollection, nfev4Collection } from '@delfrance/data/admin/collections';
import { isAlreadyExists } from '@delfrance/data/admin';
import {
  type CartaCorrecao,
  ESTADO_ENVI_NFE_MSG,
  ESTADO_NFE,
  type EstadoEnviNFeMsg,
  type NotaFiscalEletronica,
} from '@delfrance/schemas';

import { NFeCartaCorrecaoError, NFeOrchestratorError, NFePedidoNotFoundError } from './errors';

/**
 * How long an `aguardandoEnvio` reservation is presumed to belong to a live
 * request. Past it, a same-text resubmit or the sweep takes it over. It must
 * outlive the request that made it — App Hosting's 300 s ceiling plus margin
 * (pinned by `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`);
 * a run holds at most a send and a consSit of 60 s each.
 */
export const CCE_RESERVA_ORFA_MS = 600_000;

/** Sends (and consSit re-checks) of one reservation before it is closed as `error`. */
export const MAX_ENVIOS_CCE = 5;

/** MOC 7.0 Tabela 5-40, rule GA03 (cStat 594): a CC-e `nSeqEvento` is 1–20. */
export const NSEQ_EVENTO_CCE_MAX = 20;

/** cStats that prove SEFAZ holds the event's sequence: registered (135/136) or duplicate (573). */
const CSTAT_OCUPA_SEQUENCIA: ReadonlySet<string> = new Set(['135', '136', '573']);

const { aguardandoEnvio, aguardandoVinculo, concluido, error } = ESTADO_ENVI_NFE_MSG;

/** A stored record with its doc id. Read through the soft parser, so legacy fields may be absent. */
export type RegistroCce = CartaCorrecao & { readonly id: string };

/** The reservation a send works on. */
export interface ReservaCce {
  readonly cceId: string;
  readonly nSeqEvento: number;
  /** The sanitized wire text — exactly what is (or was) sent as `<xCorrecao>`. */
  readonly xCorrecao: string;
  /** `envios` after this request's claim — the compare-and-set token of its outcome. */
  readonly envios: number;
  /**
   * The cStat stored on the reservation when it was taken over. `'573'` means
   * SEFAZ already holds the sequence: the takeover re-reads the consSit
   * instead of sending again.
   */
  readonly cStat: string | null;
}

/* -------------------------------------------------------------------------- */
/*                               Pure decisions                               */
/* -------------------------------------------------------------------------- */

/**
 * May SEFAZ hold this record's sequence? Every record does unless SEFAZ said
 * it did not: one in flight or registered, a duplicate (573), and one with NO
 * verdict at all — a send that died, a takeover that ran out of attempts, a
 * legacy CC-e whose reply Flutter never stored — since that event may well be
 * registered. Only a SEFAZ rejection of the record's ONLY send frees the
 * number. Two kinds of rejection say nothing about an earlier send, so they
 * keep it held:
 * - the record carries an `nProt` — SEFAZ registered it once (a 136 the
 *   re-check later saw rejected: a 656 or a paused service on the re-send);
 * - it was sent more than once (`envios > 1`) — a takeover only follows a send
 *   with no verdict, which may have registered it before the re-send was
 *   refused (656, 108/109, a changed certificate).
 *
 * ⚠️ A failure BEFORE the send (XSD, signature, produção guard) is closed with
 * no cStat too, so it also holds its number: it cannot be told apart from a
 * send that died, and a skipped number is legal (GA03 has no "último + 1").
 */
export function ocupaSequencia(
  r: Pick<CartaCorrecao, 'estado' | 'cStat'> & Partial<Pick<CartaCorrecao, 'nProt' | 'envios'>>,
): boolean {
  if (r.estado === concluido || r.estado === aguardandoVinculo || r.estado === aguardandoEnvio) {
    return true;
  }
  if (r.nProt != null && r.nProt !== '') return true;
  if (typeof r.envios === 'number' && r.envios > 1) return true;
  if (r.cStat == null || r.cStat === '') return true;
  return CSTAT_OCUPA_SEQUENCIA.has(r.cStat);
}

/** Registered at SEFAZ — linked (`concluido`) or awaiting its link (`aguardandoVinculo`). */
export function cceRegistrada(r: Pick<CartaCorrecao, 'estado'>): boolean {
  return r.estado === concluido || r.estado === aguardandoVinculo;
}

/** A stored `nSeqEvento`, or null when a malformed record carries none. */
function sequenciaDe(r: Pick<CartaCorrecao, 'nSeqEvento'>): number | null {
  const n: unknown = r.nSeqEvento;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * The next sequence: the highest one any record may hold
 * ({@link ocupaSequencia}) or any consSit showed SEFAZ holding
 * (`nSeqEventoSefazMax`), plus one. A MAX, never a count: the imported legacy
 * corpus has gaps (a CC-e the import could not read is not there), and a count
 * of a gappy set lands on a held number.
 */
export function proximaSequenciaCce(
  registros: ReadonlyArray<
    Pick<CartaCorrecao, 'estado' | 'cStat' | 'nSeqEvento' | 'nSeqEventoSefazMax'> &
      Partial<Pick<CartaCorrecao, 'nProt' | 'envios'>>
  >,
): number {
  let max = 0;
  for (const r of registros) {
    const n = sequenciaDe(r);
    if (n !== null && ocupaSequencia(r)) max = Math.max(max, n);
    const sefaz: unknown = r.nSeqEventoSefazMax;
    if (typeof sefaz === 'number' && Number.isInteger(sefaz)) max = Math.max(max, sefaz);
  }
  return max + 1;
}

/** The deterministic id of attempt `k` at sequence `nSeqEvento`. */
export function idReservaCce(nSeqEvento: number, k: number): string {
  return `cce-${String(nSeqEvento).padStart(2, '0')}-${String(k)}`;
}

/**
 * The first attempt suffix at `nSeqEvento` that no stored id uses — one above
 * the highest, so a deleted earlier attempt can never make two requests pick
 * an id that already exists.
 */
export function proximoSufixoCce(ids: readonly string[], nSeqEvento: number): number {
  const prefixo = `cce-${String(nSeqEvento).padStart(2, '0')}-`;
  let max = -1;
  for (const id of ids) {
    if (!id.startsWith(prefixo)) continue;
    const resto = id.slice(prefixo.length);
    if (/^[0-9]+$/.test(resto)) max = Math.max(max, Number(resto));
  }
  return max + 1;
}

/**
 * Is this `aguardandoEnvio` reservation orphaned — its request certainly over?
 * Its `ultima_modificacao` is a ms number, read through `coerceToMillis`
 * (never `Date.parse`, the #1653 NaN). An unreadable stamp is orphaned, and so
 * is one more than a grace period in the FUTURE: no clock skew is that large,
 * and trusting it would hold the NF-e's CC-e forever.
 */
export function reservaOrfa(
  r: Pick<CartaCorrecao, 'ultima_modificacao'>,
  agoraMs: number,
): boolean {
  const ms = coerceToMillis(r.ultima_modificacao);
  if (ms == null) return true;
  if (ms - agoraMs > CCE_RESERVA_ORFA_MS) return true;
  return agoraMs - ms >= CCE_RESERVA_ORFA_MS;
}

export type DecisaoReservaCce =
  /** A carta is in flight — this request sends nothing. */
  | { readonly tipo: 'em-andamento'; readonly registro: RegistroCce }
  /** An orphaned reservation of this same text: take it over (same N). */
  | { readonly tipo: 'retomar'; readonly registro: RegistroCce }
  /** The latest carta SEFAZ may hold is registered with this same text. */
  | { readonly tipo: 'reutilizar'; readonly registro: RegistroCce }
  /** N would pass 20 (GA03 / cStat 594). */
  | { readonly tipo: 'limite'; readonly nSeqEvento: number }
  /**
   * Reserve N under `id`. `esgotada` is an orphan of this same text that ran
   * out of attempts: it is closed as `error` in the same transaction, keeping
   * its number.
   */
  | {
      readonly tipo: 'reservar';
      readonly nSeqEvento: number;
      readonly id: string;
      readonly esgotada: RegistroCce | null;
    };

/**
 * Decide a CC-e request on one snapshot of the subcollection. Pure: the
 * transaction re-runs it on every attempt.
 *
 * 1. A reservation in flight answers the request — unless it is an orphan of
 *    this SAME text, which is taken over (or, out of attempts, closed and
 *    replaced). A DIFFERENT text waits even behind an orphan: a new carta
 *    replaces the previous one (MOC 7.0 §5.10), so the first must be resolved
 *    — and seen by the operator — before the second is sent (ADR 0011 tier 3).
 * 2. The latest carta SEFAZ may hold, if registered with this same text, is
 *    the answer: registering identical text again adds nothing. Only when
 *    NOTHING is known above it — no `nSeqEventoSefazMax` past it, since a carta
 *    there would be the one in force — and only for a carta this code
 *    reserved (`envios` set): an imported legacy record may sit below a
 *    legacy carta the import could not read, which a resend would surface as a
 *    573 rather than hide behind "already registered".
 * 3. Otherwise the next sequence.
 *
 * `xCorrecao` must already be the sanitized wire text (`sanitizeNFeText`):
 * that is what every record stores, so equal means "SEFAZ would receive the
 * same bytes" — case and wording still differ.
 */
export function decidirReservaCce(
  registros: readonly RegistroCce[],
  xCorrecao: string,
  agoraMs: number,
): DecisaoReservaCce {
  const emVoo = registros
    .filter((r) => r.estado === aguardandoEnvio)
    .sort((a, b) => (sequenciaDe(b) ?? 0) - (sequenciaDe(a) ?? 0));

  let esgotada: RegistroCce | null = null;
  for (const r of emVoo) {
    if (!reservaOrfa(r, agoraMs) || r.xCorrecao !== xCorrecao) {
      return { tipo: 'em-andamento', registro: r };
    }
  }
  // Every reservation in flight is an orphan of this text (normally one).
  const orfa = emVoo[0];
  if (orfa !== undefined) {
    if ((orfa.envios ?? 1) < MAX_ENVIOS_CCE) return { tipo: 'retomar', registro: orfa };
    esgotada = orfa;
  }

  const nSeqEvento = proximaSequenciaCce(registros);

  // With no reservation in flight: is the LATEST carta SEFAZ may hold this
  // text, registered? (An unknown-outcome record above it wins: its text may
  // be the one in force.) Skipped when an exhausted orphan of this text is
  // being replaced — the operator asked for it to be sent.
  if (esgotada === null) {
    let ultima: RegistroCce | null = null;
    for (const r of registros) {
      const n = sequenciaDe(r);
      if (n === null || !ocupaSequencia(r)) continue;
      const atual = ultima === null ? 0 : (sequenciaDe(ultima) ?? 0);
      // On a tie (a 573 attempt recorded at a number a registered carta holds)
      // the registered one is what SEFAZ has.
      const desempata =
        n === atual && cceRegistrada(r) && ultima !== null && !cceRegistrada(ultima);
      if (n > atual || desempata) ultima = r;
    }
    if (
      ultima !== null &&
      cceRegistrada(ultima) &&
      ultima.xCorrecao === xCorrecao &&
      // Nothing known above it (a consSit's `nSeqEventoSefazMax` included).
      sequenciaDe(ultima) === nSeqEvento - 1 &&
      // Reserved by this code — not an imported legacy record.
      typeof ultima.envios === 'number'
    ) {
      return { tipo: 'reutilizar', registro: ultima };
    }
  }

  if (nSeqEvento > NSEQ_EVENTO_CCE_MAX) return { tipo: 'limite', nSeqEvento };
  const k = proximoSufixoCce(
    registros.map((r) => r.id),
    nSeqEvento,
  );
  return { tipo: 'reservar', nSeqEvento, id: idReservaCce(nSeqEvento, k), esgotada };
}

/** The pt-BR `error` of a reservation closed after {@link MAX_ENVIOS_CCE} attempts. */
export function erroEnviosEsgotados(nSeqEvento: number, envios: number): string {
  return (
    `Envio da carta de correção nº ${String(nSeqEvento)} não confirmado pela SEFAZ após ` +
    `${String(envios)} tentativa(s). A sequência continua ocupada: ela pode ter sido registrada.`
  );
}

/* -------------------------------------------------------------------------- */
/*                                Transactions                                */
/* -------------------------------------------------------------------------- */

// A type alias, not an interface: it must be assignable to the handles'
// index-signature `PathContext`.
export type CceCtx = {
  readonly pedidoId: string;
  readonly nfeId: string;
};

function paraRegistro(ctx: CceCtx, id: string, raw: unknown): RegistroCce {
  const lido = cartaCorrecaoCollection.parseRead(raw, cartaCorrecaoCollection.docPath(ctx, id));
  return { ...lido, id };
}

function reservaDe(r: RegistroCce, envios: number): ReservaCce {
  return {
    cceId: r.id,
    nSeqEvento: r.nSeqEvento,
    xCorrecao: r.xCorrecao,
    envios,
    cStat: r.cStat ?? null,
  };
}

export type ResultadoReservaCce =
  /** A new reservation, or an orphan of this text taken over — send it. */
  | { readonly tipo: 'enviar'; readonly retomada: boolean; readonly reserva: ReservaCce }
  /** Answer from the record — in flight (`em-andamento`) or already registered (`reutilizada`). */
  | {
      readonly tipo: 'responder';
      readonly motivo: 'em-andamento' | 'reutilizada';
      readonly registro: RegistroCce;
    };

/** How many times a reservation re-runs after losing an ALREADY_EXISTS race. */
const RETENTATIVAS_JA_EXISTE = 2;

/**
 * Reserve the next CC-e sequence of an NF-e — or answer the request from the
 * subcollection without sending anything (see {@link decidirReservaCce}).
 *
 * `esperado` is the nfev4 doc the caller resolved its certificate for: the
 * transaction re-checks it on its own read, so a concurrent cancelamento or a
 * swapped chave aborts the reservation instead of sending for a stale NF-e.
 */
export async function reservarSequenciaCce(
  fs: Firestore,
  ctx: CceCtx,
  args: {
    readonly xCorrecao: string;
    readonly chave: string;
    readonly filialId: string;
    readonly tpEmis: number | null;
  },
): Promise<ResultadoReservaCce> {
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      return await reservarUmaVez(fs, ctx, args);
    } catch (err) {
      // Tier 0: a racer created the same `cce-NN-k` after our read. Re-run —
      // the next snapshot carries the winner. Anything else propagates.
      if (!isAlreadyExists(err) || tentativa >= RETENTATIVAS_JA_EXISTE) throw err;
    }
  }
}

async function reservarUmaVez(
  fs: Firestore,
  ctx: CceCtx,
  args: {
    readonly xCorrecao: string;
    readonly chave: string;
    readonly filialId: string;
    readonly tpEmis: number | null;
  },
): Promise<ResultadoReservaCce> {
  const { pedidoId, nfeId } = ctx;
  const nfeRef = nfev4Collection.docRef(fs, { pedidoId }, nfeId);
  const colecao = cartaCorrecaoCollection.ref(fs, ctx);

  return fs.runTransaction(async (tx) => {
    const nfeSnap = await tx.get(nfeRef);
    const lista = await tx.get(colecao);

    if (!nfeSnap.exists) throw new NFePedidoNotFoundError(pedidoId);
    const nota = nfeSnap.data() as NotaFiscalEletronica;
    if (nota.estado !== ESTADO_NFE.aprovada) {
      throw new NFeCartaCorrecaoError(
        `pedido '${pedidoId}' nfe '${nfeId}': estado='${nota.estado}' — ` +
          'apenas NF-e autorizada (aprovada) pode receber carta de correção.',
      );
    }
    if (nota.chave !== args.chave || nota.filialId !== args.filialId) {
      throw new NFeOrchestratorError(
        `pedido '${pedidoId}' nfe '${nfeId}': a NF-e mudou durante a carta de correção ` +
          '(chave ou filial) — envie novamente.',
      );
    }

    // Clock read INSIDE the callback: a retry re-derives staleness.
    const agora = Date.now();
    const registros = lista.docs.map((d) => paraRegistro(ctx, d.id, d.data()));
    const decisao = decidirReservaCce(registros, args.xCorrecao, agora);

    switch (decisao.tipo) {
      case 'em-andamento':
        return { tipo: 'responder', motivo: 'em-andamento', registro: decisao.registro };
      case 'reutilizar':
        return { tipo: 'responder', motivo: 'reutilizada', registro: decisao.registro };
      case 'limite':
        throw new NFeCartaCorrecaoError(
          `pedido '${pedidoId}' nfe '${nfeId}': a próxima carta de correção seria a sequência ` +
            `${String(decisao.nSeqEvento)}, acima do limite de ${String(NSEQ_EVENTO_CCE_MAX)} ` +
            'por NF-e (MOC 7.0, regra GA03) — nada foi enviado à SEFAZ.',
        );
      case 'retomar': {
        const envios = (decisao.registro.envios ?? 1) + 1;
        tx.update(
          cartaCorrecaoCollection.docRef(fs, ctx, decisao.registro.id),
          cartaCorrecaoCollection.parseMerge({ envios, ultima_modificacao: agora }),
        );
        return {
          tipo: 'enviar',
          retomada: true,
          reserva: reservaDe(decisao.registro, envios),
        };
      }
      case 'reservar': {
        if (decisao.esgotada !== null) {
          tx.update(
            cartaCorrecaoCollection.docRef(fs, ctx, decisao.esgotada.id),
            cartaCorrecaoCollection.parseMerge({
              estado: error,
              error: erroEnviosEsgotados(decisao.esgotada.nSeqEvento, decisao.esgotada.envios ?? 1),
              ultima_modificacao: agora,
            }),
          );
        }
        tx.create(
          cartaCorrecaoCollection.docRef(fs, ctx, decisao.id),
          cartaCorrecaoCollection.parse({
            xCorrecao: args.xCorrecao,
            nSeqEvento: decisao.nSeqEvento,
            xml_enviado: null,
            xml_retorno: null,
            cStat: null,
            xMotivo: null,
            nProt: null,
            error: null,
            tpEmis: args.tpEmis,
            proximaConsultaEm: null,
            retries: null,
            envios: 1,
            nSeqEventoSefazMax: null,
            xml_proc_evento: null,
            estado: aguardandoEnvio,
            timestamp: agora,
            ultima_modificacao: agora,
          }),
        );
        return {
          tipo: 'enviar',
          retomada: false,
          reserva: {
            cceId: decisao.id,
            nSeqEvento: decisao.nSeqEvento,
            xCorrecao: args.xCorrecao,
            envios: 1,
            cStat: null,
          },
        };
      }
    }
  });
}

export type ResultadoRetomadaCce =
  | { readonly tipo: 'retomada'; readonly reserva: ReservaCce }
  /** Closed: {@link MAX_ENVIOS_CCE} reached. */
  | { readonly tipo: 'esgotada'; readonly registro: RegistroCce }
  /** Not ours to take: resolved meanwhile, or still within its grace. */
  | { readonly tipo: 'resolvida' | 'em-andamento'; readonly registro: RegistroCce }
  | { readonly tipo: 'ausente' };

/**
 * Take over one orphaned reservation (the sweep's path; a same-text resubmit
 * takes over inside {@link reservarSequenciaCce}). Re-reads the record and
 * requires it still `aguardandoEnvio` and orphaned on THIS snapshot, so two
 * takeovers serialise: the loser finds a fresh stamp.
 */
export async function retomarReservaCce(
  fs: Firestore,
  ctx: CceCtx,
  cceId: string,
): Promise<ResultadoRetomadaCce> {
  const ref = cartaCorrecaoCollection.docRef(fs, ctx, cceId);
  return fs.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { tipo: 'ausente' };
    const r = paraRegistro(ctx, cceId, snap.data());
    if (r.estado !== aguardandoEnvio) return { tipo: 'resolvida', registro: r };
    const agora = Date.now();
    if (!reservaOrfa(r, agora)) return { tipo: 'em-andamento', registro: r };

    const envios = r.envios ?? 1;
    if (envios >= MAX_ENVIOS_CCE) {
      const patch = {
        estado: error,
        error: erroEnviosEsgotados(r.nSeqEvento, envios),
        ultima_modificacao: agora,
      };
      tx.update(ref, cartaCorrecaoCollection.parseMerge(patch));
      return { tipo: 'esgotada', registro: { ...r, ...patch } };
    }
    tx.update(
      ref,
      cartaCorrecaoCollection.parseMerge({ envios: envios + 1, ultima_modificacao: agora }),
    );
    return { tipo: 'retomada', reserva: reservaDe(r, envios + 1) };
  });
}

/** One outcome for one record. */
export interface DesfechoCce {
  /**
   * A SEFAZ fact about the `(chNFe, 110110, N)` key — 135, 136, a consSit that
   * shows this text at N, the 136 re-check's 573. It may overwrite any estado
   * but `concluido`.
   */
  readonly registrado: boolean;
  readonly patch: Partial<CartaCorrecao>;
  /** What the caller read before its SEFAZ call — the compare-and-set of a non-registered outcome. */
  readonly esperado: {
    readonly estado: EstadoEnviNFeMsg;
    readonly envios: number | null;
    readonly retries: number | null;
  };
}

export interface GravacaoCce {
  /** Did THIS outcome land? */
  readonly gravado: boolean;
  /** The record as it now stands (null: deleted meanwhile). */
  readonly registro: RegistroCce | null;
}

/**
 * Write one outcome onto a CC-e record — the only path that does (rule 7,
 * class C: a RecepcaoEvento round-trip, and maybe a consSit, sit between the
 * caller's read and this write). Every guard is re-derived from this
 * transaction's own read:
 * - `concluido` is FINAL: a registered outcome may only fill in a missing
 *   `nProt` / `xml_proc_evento`; anything else is dropped.
 * - a registered outcome overwrites any other estado — SEFAZ keeps the key
 *   unique, so it is the truth about this record whatever happened meanwhile.
 * - any other outcome lands only while the estado, `envios` and `retries` are
 *   still what the caller read; a takeover, a re-check or a concurrent outcome
 *   in between drops it, and the caller reports the live record.
 */
export async function gravarDesfechoCce(
  fs: Firestore,
  ctx: CceCtx,
  cceId: string,
  desfecho: DesfechoCce,
): Promise<GravacaoCce> {
  const ref = cartaCorrecaoCollection.docRef(fs, ctx, cceId);
  return fs.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { gravado: false, registro: null };
    const atual = paraRegistro(ctx, cceId, snap.data());

    let aplicar: Partial<CartaCorrecao> | null = null;
    if (atual.estado === concluido) {
      if (desfecho.registrado) {
        const preencher: Partial<CartaCorrecao> = {};
        if (atual.nProt == null && desfecho.patch.nProt != null) {
          preencher.nProt = desfecho.patch.nProt;
        }
        if (atual.xml_proc_evento == null && desfecho.patch.xml_proc_evento != null) {
          preencher.xml_proc_evento = desfecho.patch.xml_proc_evento;
        }
        if (Object.keys(preencher).length > 0) aplicar = preencher;
      }
    } else if (desfecho.registrado) {
      aplicar = desfecho.patch;
    } else if (
      atual.estado === desfecho.esperado.estado &&
      (atual.envios ?? null) === desfecho.esperado.envios &&
      (atual.retries ?? null) === desfecho.esperado.retries
    ) {
      aplicar = desfecho.patch;
    }

    if (aplicar === null) return { gravado: false, registro: atual };
    const patch = { ...aplicar, ultima_modificacao: Date.now() };
    tx.update(ref, cartaCorrecaoCollection.parseMerge(patch));
    return { gravado: true, registro: { ...atual, ...patch } };
  });
}
