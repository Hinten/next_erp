import type { Firestore } from 'firebase-admin/firestore';

import {
  cartaCorrecaoNFe,
  consultarSituacaoNFeComXml,
  extrairEventosNFe,
  MAX_RECONCILE_ATTEMPTS,
  nextConsultaDelayMs,
  NFeEventoError,
  NFeProductionGuardError,
  NFeSignatureError,
  NFeTransportError,
  NFeXmlError,
  NFeXsdValidationError,
  RECONCILE_SWEEP_GRACE_MS,
  sanitizeNFeText,
  TP_EVENTO_CCE,
  type EventoRegistradoNFe,
  type SefazCall,
} from '@delfrance/integrations-nfe';
import { renderCartaCorrecao } from '@delfrance/integrations-nfe/danfe';
import { nowMicros } from '@delfrance/core/datetime';
import {
  type CartaCorrecao,
  ESTADO_ENVI_NFE_MSG,
  ESTADO_NFE,
  type NotaFiscalEletronica,
} from '@delfrance/schemas';

import { cartaCorrecaoCollection, nfev4Collection } from '@delfrance/data/admin/collections';

import type { NFeBaseRuntime, NFeRuntime } from '../runtime';
import { resolveFilialRuntime } from '../filial-cert';
import { noopTaskScheduler, type CceVinculoTaskPayload, type TaskScheduler } from '../tasks';
import {
  type CceCtx,
  type DesfechoCce,
  gravarDesfechoCce,
  type GravacaoCce,
  type RegistroCce,
  reservaOrfa,
  type ReservaCce,
  reservarSequenciaCce,
  retomarReservaCce,
} from './carta-correcao-reserva';
import type { DanfeArtifact } from './danfe';
import {
  NFeCartaCorrecaoError,
  NFeCceEmAndamentoError,
  NFeCceSequenciaOcupadaError,
  NFeDanfeError,
  NFeOrchestratorError,
  NFePedidoNotFoundError,
} from './errors';

/**
 * SEFAZ event cStat that means the CC-e was **accepted** — "evento registrado e
 * vinculado à NF-e". Only 135 is terminal-accepted. Mirrors the cancelamento
 * accept-set in `cancelar.ts`, but cancelamento also accepts 155/573 — CC-e
 * accepts only 135.
 */
export const CSTAT_CCE_ACEITA = '135';

/**
 * cStat 136 — "evento registrado, mas NÃO vinculado à NF-e". Non-terminal (#81):
 * SEFAZ recorded the event but hasn't attached it to the document yet (the NF-e
 * may still be propagating across SEFAZ environments). Instead of a hard
 * rejection we persist `aguardandoVinculo`, schedule an async re-send with the
 * SAME `nSeqEvento` (SEFAZ only increments the sequence on accept), and return a
 * **pending** result — the re-check resolves it to 135 (concluido) or, past the
 * attempt cap, to `error`.
 */
export const CSTAT_CCE_PENDENTE = '136';

/**
 * cStat 573 — "Duplicidade de evento" (MOC 7.0 rule 3P15-10): SEFAZ already
 * holds this `(chNFe, 110110, nSeqEvento)`, WHATEVER the text. On the 136
 * re-check it is our own carta (the 136 registered it) → concluido. On a
 * reservation's send it is resolved by reading the event back from a consSit
 * (`resolverDuplicidade`), never assumed (#1676).
 */
const CSTAT_CCE_DUPLICIDADE = '573';

/** The parsed outcome of one CC-e evento round-trip. */
interface CceSendOutcome {
  readonly signedEventoXml: string;
  readonly rawResponse: string;
  readonly cStat: string;
  readonly xMotivo: string;
  readonly nProt: string | null;
}

/**
 * Build the `SefazCall` + send one CC-e evento, returning the parsed outcome.
 * The CC-e ALWAYS routes to the home SEFAZ `RecepcaoEvento` (even for
 * SVC-authorized notas, tpEmis 6/7: the SVC doesn't serve CC-e, but authorized
 * documents are shared with the normal environment, which registers the event —
 * MOC 7.0 Anexo III §2.1.3.4-d). Shared by the first send and the cStat-136
 * re-check so both build the request identically.
 */
async function sendCceEvento(
  rt: NFeRuntime,
  chave: string,
  xCorrecao: string,
  nSeqEvento: number,
): Promise<CceSendOutcome> {
  const cceCall: SefazCall = {
    cert: rt.cert,
    agent: rt.agent,
    tpAmb: rt.tpAmb,
    url: rt.endpoints.RecepcaoEvento,
  };
  const res = await cartaCorrecaoNFe(cceCall, {
    chNFe: chave,
    cOrgao: chave.slice(0, 2),
    cnpj: chave.slice(6, 20),
    xCorrecao,
    nSeqEvento,
  });
  const ev = res.ret.retEvento?.[0]?.infEvento;
  return {
    signedEventoXml: res.signedEventoXml,
    rawResponse: res.rawResponse,
    cStat: ev?.cStat ?? res.ret.cStat,
    xMotivo: ev?.xMotivo ?? res.ret.xMotivo,
    nProt: ev?.nProt || null,
  };
}

/** Result of a carta de correção (CC-e) round-trip. */
export interface CartaCorrecaoServiceResult {
  readonly pedidoId: string;
  readonly nfeId: string;
  /** Event sequence number used for this CC-e (1, 2, 3, …). */
  readonly nSeqEvento: number;
  readonly cStat: string;
  readonly xMotivo: string;
  /** Event protocolo returned on cStat=135. */
  readonly nProt: string | null;
  /** `true` when SEFAZ registrou e vinculou (cStat 135). */
  readonly accepted: boolean;
  /**
   * `true` when SEFAZ registrou mas NÃO vinculou (cStat 136) — the CC-e is
   * `aguardandoVinculo` and an async re-send was scheduled. Mutually exclusive
   * with `accepted`. Both `false` only on the rejected path, which throws. #81.
   */
  readonly pending: boolean;
  /**
   * `true` when THIS request registered nothing new (#1676): the latest carta
   * already holds this text, or the carta this request's reservation sent
   * earlier was found registered (a 573 resolved through a consSit, or a
   * concurrent run's outcome).
   */
  readonly reused: boolean;
  /** The persisted `cartacorrecao` record id (so callers can reference it). */
  readonly cceId: string;
}

/** What one send of a reservation left behind. */
interface DesfechoDoEnvio {
  readonly gravacao: GravacaoCce;
  /** The carta was registered by an EARLIER send (consSit) or another run — not by this request. */
  readonly reused: boolean;
}

/**
 * Register a carta de correção eletrônica (CC-e) for a specific authorized NF-e
 * (RecepcaoEvento, `tpEvento=110110`).
 *
 * Targets the `nfev4` doc by **id**; only an **aprovada** NF-e can be
 * corrected. The certificate is resolved FIRST, so a certificate failure
 * reserves nothing. Then a transaction reserves the sequence
 * (`reservarSequenciaCce`, #1676) BEFORE anything reaches SEFAZ:
 *   - a carta of this NF-e still in flight → `NFeCceEmAndamentoError` (409),
 *     nothing sent;
 *   - the latest carta already registered with this same text → returned
 *     with `reused: true`, nothing sent;
 *   - otherwise a new `aguardandoEnvio` record at the next sequence (or an
 *     orphaned one of this same text, taken over at its own sequence) is sent.
 * The send's outcome lands on that record (`gravarDesfechoCce`):
 *   - **135** → `concluido`, `accepted:true` (route 200).
 *   - **136** → `aguardandoVinculo`, `pending:true`, a re-send with the SAME
 *     `nSeqEvento` is enqueued (route 200) — #81.
 *   - **573** → one consSit decides (`resolverDuplicidade`).
 *   - **any other cStat** → `error`, `NFeCartaCorrecaoError` (route 422).
 * A transport failure leaves the reservation `aguardandoEnvio` — SEFAZ may
 * have registered it — and propagates; the sweep or a same-text resubmit takes
 * it over once it is orphaned.
 *
 * The answer is always the record AS IT NOW STANDS (`respostaDoRegistro`), so a
 * run whose outcome lost a race reports the winner's.
 */
export async function cartaCorrecaoService(
  fs: Firestore,
  baseRt: NFeBaseRuntime,
  pedidoId: string,
  nfeId: string,
  xCorrecao: string,
  scheduler: TaskScheduler = noopTaskScheduler,
): Promise<CartaCorrecaoServiceResult> {
  console.debug(`[nfe/orchestrator] cartaCorrecaoService pedidoId='${pedidoId}' nfeId='${nfeId}'`);
  const ctx: CceCtx = { pedidoId, nfeId };

  const snap = await nfev4Collection.docRef(fs, { pedidoId }, nfeId).get();
  if (!snap.exists) {
    // The NF-e to correct doesn't exist (no emission for this pedido/slot) — 404.
    throw new NFePedidoNotFoundError(pedidoId);
  }
  const nota = snap.data() as NotaFiscalEletronica;
  if (!nota.chave) {
    throw new NFeOrchestratorError(
      `pedido '${pedidoId}' nfe '${nfeId}': persisted nfev4 doc has no chave — cannot emit CC-e.`,
    );
  }
  if (nota.estado === ESTADO_NFE.epecAprovado) {
    // Issue #86: the NF-e is only registered as an EPEC summary at the AN —
    // events can't attach until the full NF-e is authorized at the SEFAZ.
    throw new NFeCartaCorrecaoError(
      `pedido '${pedidoId}' nfe '${nfeId}': NF-e em EPEC (estado='p') — ` +
        'transmita a NF-e completa à SEFAZ antes de emitir carta de correção.',
    );
  }
  if (nota.estado !== ESTADO_NFE.aprovada) {
    throw new NFeCartaCorrecaoError(
      `pedido '${pedidoId}' nfe '${nfeId}': estado='${nota.estado}' — ` +
        'apenas NF-e autorizada (aprovada) pode receber carta de correção.',
    );
  }
  if (!nota.filialId) {
    throw new NFeOrchestratorError(
      `pedido '${pedidoId}' nfe '${nfeId}': nfev4 doc sem filialId — ` +
        'não é possível resolver o certificado da filial.',
    );
  }

  // The wire <xCorrecao> is sanitized (the builder drops SEFAZ-restricted
  // chars); store and compare that same value, so the record matches what
  // SEFAZ actually received (and the <xCorrecao> inside xml_enviado).
  const xCorrecaoWire = sanitizeNFeText(xCorrecao) ?? xCorrecao;

  // CC-e is signed + transmitted with the filial's own cert (or the env
  // fallback), even though it always routes to the home SEFAZ. Resolved BEFORE
  // the reservation: a certificate failure must not leave a reservation behind.
  const rt = await resolveFilialRuntime(fs, baseRt, nota.filialId);

  const reserva = await reservarSequenciaCce(fs, ctx, {
    xCorrecao: xCorrecaoWire,
    chave: nota.chave,
    filialId: nota.filialId,
    tpEmis: nota.tpEmis ?? null,
  });
  if (reserva.tipo === 'responder') {
    return respostaDoRegistro(ctx, reserva.registro, {
      reused: true,
      mesmoTexto: reserva.registro.xCorrecao === xCorrecaoWire,
    });
  }

  const { gravacao, reused } = await enviarReservaCce(
    fs,
    rt,
    ctx,
    nota.chave,
    reserva.reserva,
    scheduler,
  );
  if (gravacao.registro === null) {
    throw new NFeOrchestratorError(
      `pedido '${pedidoId}' nfe '${nfeId}': o registro da carta de correção ` +
        `'${reserva.reserva.cceId}' foi removido durante o envio.`,
    );
  }
  return respostaDoRegistro(ctx, gravacao.registro, { reused, mesmoTexto: true });
}

/**
 * The route's answer for a record as it stands. `concluido` → accepted,
 * `aguardandoVinculo` → pending; every other estado throws — in flight → 409,
 * a sequence SEFAZ holds for another carta → 422 `CCE_SEQUENCIA_OCUPADA`,
 * anything else → the rejection (422).
 */
function respostaDoRegistro(
  ctx: CceCtx,
  r: RegistroCce,
  opts: { readonly reused: boolean; readonly mesmoTexto: boolean },
): CartaCorrecaoServiceResult {
  const { pedidoId, nfeId } = ctx;
  const base = {
    pedidoId,
    nfeId,
    nSeqEvento: r.nSeqEvento,
    cStat: r.cStat ?? '',
    xMotivo: r.xMotivo ?? '',
    nProt: r.nProt ?? null,
    reused: opts.reused,
    cceId: r.id,
  };
  if (r.estado === ESTADO_ENVI_NFE_MSG.concluido) {
    return { ...base, accepted: true, pending: false };
  }
  if (r.estado === ESTADO_ENVI_NFE_MSG.aguardandoVinculo) {
    return { ...base, accepted: false, pending: true };
  }
  if (r.estado === ESTADO_ENVI_NFE_MSG.aguardandoEnvio) {
    const fase =
      r.cStat === CSTAT_CCE_DUPLICIDADE
        ? 'em verificação: a SEFAZ já tem esta sequência, e a confirmação de que é esta carta é feita automaticamente'
        : 'em envio à SEFAZ';
    // A different text waits behind it. An ORPHAN (its request is over) is
    // otherwise resolved only by the sweep, which runs in business hours — so
    // say how to finish it now: resubmitting ITS text takes it over.
    const outra = opts.mesmoTexto
      ? ''
      : reservaOrfa(r, Date.now())
        ? ' Ela ficou sem confirmação da SEFAZ: reenvie o texto dela para concluí-la agora, ou aguarde a ' +
          'verificação automática. Uma nova carta substitui a anterior, então só envie outra depois.'
        : ' Uma nova carta substitui a anterior — aguarde a conclusão desta antes de enviar outra.';
    throw new NFeCceEmAndamentoError(
      `Carta de correção nº ${String(r.nSeqEvento)} ${fase}; acompanhe na lista abaixo.${outra}`,
      r.nSeqEvento,
    );
  }
  if (r.cStat === CSTAT_CCE_DUPLICIDADE && r.nSeqEventoSefazMax != null) {
    throw new NFeCceSequenciaOcupadaError(
      r.error ?? `A SEFAZ já tem a sequência ${String(r.nSeqEvento)}.`,
      r.xMotivo ?? '',
      r.nSeqEvento,
      r.nSeqEventoSefazMax,
    );
  }
  throw new NFeCartaCorrecaoError(
    r.cStat
      ? `pedido '${pedidoId}' nfe '${nfeId}': carta de correção rejeitada por SEFAZ — cStat=${r.cStat} ${r.xMotivo ?? ''}`
      : `pedido '${pedidoId}' nfe '${nfeId}': ${r.error ?? 'carta de correção não registrada.'}`,
    r.cStat ?? undefined,
    r.xMotivo ?? undefined,
  );
}

/**
 * A failure raised BEFORE anything reached SEFAZ: the detEvento / envEvento
 * XSD gate on OUR request, the event builder, the signature, the produção
 * guards. Only then is the reservation closed at once; any other failure may
 * have happened after SEFAZ registered the event.
 */
function falhouAntesDoEnvio(err: unknown): boolean {
  if (err instanceof NFeXsdValidationError) {
    return err.rootKey === 'detEventoCCe' || err.rootKey === 'envEvento';
  }
  return (
    err instanceof NFeEventoError ||
    err instanceof NFeSignatureError ||
    err instanceof NFeProductionGuardError
  );
}

/**
 * Send one reservation and write its outcome. Shared by a fresh reservation, a
 * same-text takeover and the sweep's takeover. A reservation whose stored
 * cStat is already 573 is NOT sent again: SEFAZ holds the number, only the
 * consSit is re-read.
 */
async function enviarReservaCce(
  fs: Firestore,
  rt: NFeRuntime,
  ctx: CceCtx,
  chave: string,
  reserva: ReservaCce,
  scheduler: TaskScheduler,
): Promise<DesfechoDoEnvio> {
  const esperado = {
    estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio,
    envios: reserva.envios,
    retries: null,
  };
  if (reserva.cStat === CSTAT_CCE_DUPLICIDADE) {
    return resolverDuplicidade(fs, rt, ctx, chave, reserva, null);
  }

  let envio: CceSendOutcome;
  try {
    envio = await sendCceEvento(rt, chave, reserva.xCorrecao, reserva.nSeqEvento);
  } catch (err) {
    // Rule 6: only a failure known to precede the send closes the reservation
    // (its number stays held — see `ocupaSequencia`); every other one leaves it
    // `aguardandoEnvio` for a takeover, since SEFAZ may have registered it.
    if (falhouAntesDoEnvio(err)) {
      const motivo = err instanceof Error ? `${err.name}: ${err.message}` : 'falha';
      await gravarDesfechoCce(fs, ctx, reserva.cceId, {
        registrado: false,
        patch: {
          estado: ESTADO_ENVI_NFE_MSG.error,
          error: `Carta de correção não enviada à SEFAZ (${motivo}).`,
        },
        esperado,
      });
    }
    throw err;
  }

  const enviado = {
    xml_enviado: envio.signedEventoXml,
    xml_retorno: envio.rawResponse,
    cStat: envio.cStat,
    xMotivo: envio.xMotivo,
  };

  if (envio.cStat === CSTAT_CCE_ACEITA) {
    const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
      registrado: true,
      patch: {
        ...enviado,
        estado: ESTADO_ENVI_NFE_MSG.concluido,
        nProt: envio.nProt,
        error: null,
        proximaConsultaEm: null,
        retries: null,
      },
      esperado,
    });
    return { gravacao, reused: !gravacao.gravado };
  }

  if (envio.cStat === CSTAT_CCE_PENDENTE) {
    // A pending (136) CC-e is re-checked asynchronously: gate the earliest
    // re-send at now + backoff(0) + sweep grace (µs epoch), mirroring
    // nfeSchema's proximaConsultaEm.
    const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
      registrado: true,
      patch: {
        ...enviado,
        estado: ESTADO_ENVI_NFE_MSG.aguardandoVinculo,
        nProt: envio.nProt,
        error: null,
        proximaConsultaEm: nowMicros() + (nextConsultaDelayMs(0) + RECONCILE_SWEEP_GRACE_MS) * 1000,
        retries: 0,
      },
      esperado,
    });
    if (gravacao.gravado) {
      // Registered but not yet linked: re-send with the SAME nSeqEvento on the
      // reconciliarNfe queue (#81). Only the run whose write landed enqueues.
      await scheduler.enqueueCceVinculo({
        pedidoId: ctx.pedidoId,
        nfeId: ctx.nfeId,
        cceId: reserva.cceId,
        nSeqEvento: reserva.nSeqEvento,
        attempt: 0,
        scheduleAtMs: Date.now() + nextConsultaDelayMs(0),
      });
    }
    return { gravacao, reused: !gravacao.gravado };
  }

  if (envio.cStat === CSTAT_CCE_DUPLICIDADE) {
    return resolverDuplicidade(fs, rt, ctx, chave, reserva, envio);
  }

  // Any other cStat: SEFAZ refused THIS send. On a first send the number is
  // free again; on a re-send it is not — the earlier send may have registered
  // it, so the record keeps it (`ocupaSequencia`: `envios > 1`).
  const reenvio = reserva.envios > 1;
  const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
    registrado: false,
    patch: {
      ...enviado,
      estado: ESTADO_ENVI_NFE_MSG.error,
      nProt: null,
      error:
        `cStat ${envio.cStat} — ${envio.xMotivo}` +
        (reenvio
          ? ` (reenvio: o envio anterior pode ter sido registrado, então a sequência ` +
            `${String(reserva.nSeqEvento)} continua ocupada)`
          : ''),
    },
    esperado,
  });
  return { gravacao, reused: false };
}

/** The CC-e events a consSit shows for the NF-e, or why it could not tell. */
type LeituraConsSit =
  | { readonly ok: true; readonly eventos: readonly EventoRegistradoNFe[] }
  | { readonly ok: false; readonly motivo: string };

/**
 * One `consSitNFe` at the HOME SEFAZ (where a CC-e registers), read for its
 * CC-e events. Rule 6: the failures a consSit and the extraction are known to
 * raise — transport, an XSD-invalid reply, unreadable XML, a malformed event —
 * come back as "could not tell"; anything else is a bug and propagates.
 */
async function lerCartasNaSefaz(rt: NFeRuntime, chave: string): Promise<LeituraConsSit> {
  const call: SefazCall = {
    cert: rt.cert,
    agent: rt.agent,
    tpAmb: rt.tpAmb,
    url: rt.endpoints.NfeConsultaProtocolo,
  };
  try {
    const { retConsSitXml } = await consultarSituacaoNFeComXml(call, { chave });
    return { ok: true, eventos: extrairEventosNFe(retConsSitXml, TP_EVENTO_CCE) };
  } catch (err) {
    if (
      err instanceof NFeTransportError ||
      err instanceof NFeXsdValidationError ||
      err instanceof NFeXmlError ||
      err instanceof NFeEventoError
    ) {
      return { ok: false, motivo: `consulta à SEFAZ falhou: ${err.name}` };
    }
    throw err;
  }
}

/**
 * Resolve a 573 on a reservation's sequence N against what SEFAZ registered —
 * never by assumption: 573 is keyed on the number alone, so an UNREGISTERED
 * correction marked registered would be a silent fiscal loss, and an automatic
 * resend at N + 1 would replace a carta the operator never saw (MOC 7.0
 * §5.10).
 *
 * - The event at N carries THIS text → `concluido` with SEFAZ's `nProt` and
 *   the signed `procEventoNFe` (an earlier send's reply was lost).
 * - It carries another text → `error`, keeping 573, the number and the
 *   highest one SEFAZ showed (`nSeqEventoSefazMax`), so the next attempt starts
 *   above it; the operator is told (422).
 * - It could not be read (or the consSit omits it):
 *   - on a reservation's FIRST send, N was never sent by this ERP — the carta
 *     there is another one → closed like the line above, naming N;
 *   - on a takeover, the carta there is most likely ours → the reservation
 *     stays `aguardandoEnvio` with the 573 recorded, re-read later (no
 *     resend) until `MAX_ENVIOS_CCE`.
 */
async function resolverDuplicidade(
  fs: Firestore,
  rt: NFeRuntime,
  ctx: CceCtx,
  chave: string,
  reserva: ReservaCce,
  envio: CceSendOutcome | null,
): Promise<DesfechoDoEnvio> {
  const esperado = {
    estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio,
    envios: reserva.envios,
    retries: null,
  };
  const enviado = envio
    ? {
        xml_enviado: envio.signedEventoXml,
        xml_retorno: envio.rawResponse,
        xMotivo: envio.xMotivo,
      }
    : {};
  const n = reserva.nSeqEvento;

  const leitura = await lerCartasNaSefaz(rt, chave);
  const naSequencia = leitura.ok
    ? leitura.eventos.find(
        (e) =>
          e.nSeqEvento === n && (e.cStat === CSTAT_CCE_ACEITA || e.cStat === CSTAT_CCE_PENDENTE),
      )
    : undefined;
  const maxSefaz = leitura.ok ? Math.max(n, ...leitura.eventos.map((e) => e.nSeqEvento)) : n;

  if (naSequencia !== undefined && naSequencia.xCorrecao === reserva.xCorrecao) {
    const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
      registrado: true,
      patch: {
        ...enviado,
        estado: ESTADO_ENVI_NFE_MSG.concluido,
        cStat: naSequencia.cStat,
        xMotivo: naSequencia.xMotivo,
        nProt: naSequencia.nProt,
        xml_proc_evento: naSequencia.procEventoXml,
        nSeqEventoSefazMax: maxSefaz,
        error: null,
        proximaConsultaEm: null,
        retries: null,
      },
      esperado,
    });
    return { gravacao, reused: true };
  }

  const primeiroEnvio = envio !== null && reserva.envios <= 1;
  if (naSequencia !== undefined || primeiroEnvio) {
    const proxima = maxSefaz + 1;
    const explicacao =
      naSequencia !== undefined
        ? `A SEFAZ já tem uma carta de correção na sequência ${String(n)} com outro texto, ` +
          `que não consta nesta NF-e no ERP (a maior sequência registrada lá é ${String(maxSefaz)}).`
        : `A SEFAZ já tem um evento na sequência ${String(n)}, que não consta nesta NF-e no ERP, ` +
          `e não foi possível ler qual carta é (${leitura.ok ? 'a consulta não a lista' : leitura.motivo}).`;
    const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
      registrado: false,
      patch: {
        ...enviado,
        estado: ESTADO_ENVI_NFE_MSG.error,
        cStat: CSTAT_CCE_DUPLICIDADE,
        xMotivo: envio?.xMotivo ?? 'Rejeição: Duplicidade de Evento',
        nProt: null,
        nSeqEventoSefazMax: maxSefaz,
        error:
          `${explicacao} Uma nova carta substitui a anterior: confira a carta registrada ` +
          '(portal da SEFAZ), inclua todas as correções a considerar e envie novamente — ' +
          `a próxima usará a sequência ${String(proxima)}.`,
      },
      esperado,
    });
    return { gravacao, reused: false };
  }

  // A takeover whose carta could not be read: most likely ours. Keep the
  // reservation, record the 573, and re-read later — `ultima_modificacao`
  // restarts its grace, which paces the re-reads.
  const gravacao = await gravarDesfechoCce(fs, ctx, reserva.cceId, {
    registrado: false,
    patch: {
      ...enviado,
      cStat: CSTAT_CCE_DUPLICIDADE,
      xMotivo: envio?.xMotivo ?? 'Rejeição: Duplicidade de Evento',
      error:
        `A SEFAZ já tem a sequência ${String(n)} — provavelmente esta carta, cuja resposta ` +
        `se perdeu; ${leitura.ok ? 'a consulta não a lista' : leitura.motivo}. Nova verificação automática.`,
    },
    esperado,
  });
  return { gravacao, reused: false };
}

/** Disposition of one cStat-136 CC-e re-check (#81). */
export interface ReconcileCceResult {
  /** The cStat SEFAZ returned on the re-send (null when it never sent). */
  readonly cStat: string | null;
  /**
   * `true` → still cStat 136 under the attempt cap: the record stays
   * `aguardandoVinculo` (retries++ / proximaConsultaEm advanced) and the caller
   * should re-enqueue the next re-check. `false` on every terminal disposition.
   */
  readonly stillPending: boolean;
  /** Set only when `stillPending`: the 0-based attempt to enqueue next. */
  readonly nextAttempt?: number;
  /** What happened, for logging. */
  readonly disposition:
    | 'resolved' // 135 / 573 → concluido
    | 'pending' // 136 under cap → re-enqueue
    | 'capped' // 136 past cap → error
    | 'rejected' // any other cStat → error
    | 'already-resolved' // record no longer aguardandoVinculo, or our write lost a race (no-op)
    | 'gone'; // cce / nfev4 doc missing, or NF-e no longer aprovada
}

/**
 * Re-check a cStat-136 CC-e (`aguardandoVinculo`): re-send it with its OWN
 * (unchanged) `nSeqEvento` and resolve the durable record. Idempotent — both the
 * `reconciliarNfe` queue (primary) and the backstop sweep can call it:
 *   - record gone / not `aguardandoVinculo` → no-op (`gone`/`already-resolved`).
 *   - 135 (vinculado) or 573 (duplicidade — the 136 registered it) → `concluido`.
 *   - 136 again, attempt+1 < cap → bump `retries` + `proximaConsultaEm`, stay
 *     pending; the caller re-enqueues.
 *   - 136 again, attempt+1 ≥ cap → `error` (não vinculada após N tentativas).
 *   - any other cStat → `error` (rejected).
 *
 * Every write goes through `gravarDesfechoCce` (#1676): the 135/573 one is a
 * registered outcome, every other one a compare-and-set on the estado and
 * `retries` read here — so a task and the sweep re-checking together can no
 * longer write a capped `error` over the other's `concluido`, or both bump the
 * count. The attempt count is the record's, not the payload's. A write that
 * loses reports the live record: still pending → `pending` at ITS count (the
 * task keeps its cadence), otherwise `already-resolved` (no re-enqueue).
 */
export async function reconcileCartaCorrecaoVinculo(
  fs: Firestore,
  baseRt: NFeBaseRuntime,
  input: CceVinculoTaskPayload,
): Promise<ReconcileCceResult> {
  const { pedidoId, nfeId, cceId, attempt } = input;
  const ctx: CceCtx = { pedidoId, nfeId };

  const cceSnap = await cartaCorrecaoCollection.docRef(fs, ctx, cceId).get();
  if (!cceSnap.exists) {
    // Record deleted between enqueue and dispatch — nothing to resolve.
    return { cStat: null, stillPending: false, disposition: 'gone' };
  }
  const cce = cartaCorrecaoCollection.parseRead(
    cceSnap.data(),
    cartaCorrecaoCollection.docPath(ctx, cceId),
  );
  if (cce.estado !== ESTADO_ENVI_NFE_MSG.aguardandoVinculo) {
    // Already terminal (manual re-send, a prior re-check, or the sweep) —
    // idempotent no-op; DON'T re-enqueue.
    return { cStat: cce.cStat, stillPending: false, disposition: 'already-resolved' };
  }
  const esperado = {
    estado: ESTADO_ENVI_NFE_MSG.aguardandoVinculo,
    envios: cce.envios ?? null,
    retries: cce.retries ?? null,
  };
  const naoRegistrado = (patch: Partial<CartaCorrecao>): DesfechoCce => ({
    registrado: false,
    patch,
    esperado,
  });

  const nfeSnap = await nfev4Collection.docRef(fs, { pedidoId }, nfeId).get();
  const nota = nfeSnap.exists ? (nfeSnap.data() as NotaFiscalEletronica) : null;
  if (!nota || !nota.chave || !nota.filialId || nota.estado !== ESTADO_NFE.aprovada) {
    // The NF-e vanished or is no longer correctable (cancelada, lost chave, …) —
    // the linkage can never complete, so close the record as error.
    const g = await gravarDesfechoCce(
      fs,
      ctx,
      cceId,
      naoRegistrado({
        estado: ESTADO_ENVI_NFE_MSG.error,
        error: `NF-e '${nfeId}' não está mais apta a vincular CC-e (estado='${nota?.estado ?? 'ausente'}').`,
        proximaConsultaEm: null,
        retries: null,
      }),
    );
    return {
      cStat: null,
      stillPending: false,
      disposition: g.gravado ? 'gone' : 'already-resolved',
    };
  }

  const rt = await resolveFilialRuntime(fs, baseRt, nota.filialId);
  const { rawResponse, cStat, xMotivo, nProt } = await sendCceEvento(
    rt,
    nota.chave,
    cce.xCorrecao,
    cce.nSeqEvento,
  );

  // 135 (vinculado) or 573 (duplicidade → the 136 registered it) → resolved.
  if (cStat === CSTAT_CCE_ACEITA || cStat === CSTAT_CCE_DUPLICIDADE) {
    const g = await gravarDesfechoCce(fs, ctx, cceId, {
      registrado: true,
      patch: {
        estado: ESTADO_ENVI_NFE_MSG.concluido,
        cStat,
        xMotivo,
        // 573 carries no fresh nProt — keep the original event protocolo.
        nProt: nProt ?? cce.nProt,
        xml_retorno: rawResponse,
        error: null,
        proximaConsultaEm: null,
        retries: null,
      },
      esperado,
    });
    return { cStat, stillPending: false, disposition: g.gravado ? 'resolved' : 'already-resolved' };
  }

  // Still 136 → re-check again, unless the attempt cap is reached. The count is
  // the RECORD's (rule 7): a stale or duplicate task delivery carries an older
  // `attempt`, which would rewind `retries` and stretch the cap.
  if (cStat === CSTAT_CCE_PENDENTE) {
    const nextAttempt = (typeof cce.retries === 'number' ? cce.retries : attempt) + 1;
    if (nextAttempt >= MAX_RECONCILE_ATTEMPTS) {
      const g = await gravarDesfechoCce(
        fs,
        ctx,
        cceId,
        naoRegistrado({
          estado: ESTADO_ENVI_NFE_MSG.error,
          cStat,
          xMotivo,
          error: `CC-e não vinculada à NF-e após ${MAX_RECONCILE_ATTEMPTS} tentativas (cStat 136).`,
          // Persist the final SEFAZ response on terminal closure — consistent with
          // the resolved/rejected paths (audit + diagnostics).
          xml_retorno: rawResponse,
          proximaConsultaEm: null,
          retries: null,
        }),
      );
      return { cStat, stillPending: false, disposition: g.gravado ? 'capped' : 'already-resolved' };
    }
    const g = await gravarDesfechoCce(
      fs,
      ctx,
      cceId,
      naoRegistrado({
        cStat,
        xMotivo,
        // Keep the latest re-send response so the record's diagnostics reflect the
        // most recent SEFAZ exchange, not just the first 136.
        xml_retorno: rawResponse,
        retries: nextAttempt,
        proximaConsultaEm:
          nowMicros() + (nextConsultaDelayMs(nextAttempt) + RECONCILE_SWEEP_GRACE_MS) * 1000,
      }),
    );
    if (g.gravado) return { cStat, stillPending: true, nextAttempt, disposition: 'pending' };
    // Lost to a concurrent re-check of the same round (the sweep vs the task).
    // Its count stands; if the carta is still pending, keep this task's cadence
    // from that count — the sweep never enqueues, so dropping it here would
    // leave the record to the 30-minute business-hours sweep.
    if (g.registro?.estado === ESTADO_ENVI_NFE_MSG.aguardandoVinculo) {
      return {
        cStat,
        stillPending: true,
        nextAttempt: g.registro.retries ?? nextAttempt,
        disposition: 'pending',
      };
    }
    return { cStat, stillPending: false, disposition: 'already-resolved' };
  }

  // Any other cStat → close the record as error. The 136 already registered
  // the carta, and it keeps its `nProt`, so its number stays held
  // (`ocupaSequencia`) whatever this re-send was refused for.
  const g = await gravarDesfechoCce(
    fs,
    ctx,
    cceId,
    naoRegistrado({
      estado: ESTADO_ENVI_NFE_MSG.error,
      cStat,
      xMotivo,
      error:
        `cStat ${cStat} — ${xMotivo}` +
        (cce.nProt
          ? ` (reenvio de uma carta registrada com cStat 136, protocolo ${cce.nProt}: ` +
            `a sequência ${String(cce.nSeqEvento)} continua ocupada)`
          : ''),
      xml_retorno: rawResponse,
      proximaConsultaEm: null,
      retries: null,
    }),
  );
  return { cStat, stillPending: false, disposition: g.gravado ? 'rejected' : 'already-resolved' };
}

/** What the sweep's takeover of one `aguardandoEnvio` reservation left. */
export interface RetomadaOrfaResult {
  /**
   * `true` while the record is still in flight — within its grace, re-read
   * later after a 573, or `aguardandoVinculo` (its re-check follows).
   */
  readonly stillPending: boolean;
  /** The record's estado afterwards (null when it no longer exists). */
  readonly estado: CartaCorrecao['estado'] | null;
}

/**
 * The sweep's path for an `aguardandoEnvio` reservation (#1676): once it is
 * orphaned (`reservaOrfa`), take it over (`retomarReservaCce`, which closes it
 * past `MAX_ENVIOS_CCE`) and send it again at its OWN sequence — or, when
 * SEFAZ already answered 573, re-read the consSit only. A reservation of an
 * NF-e that is no longer correctable is closed as `error`. Enqueues nothing:
 * the cron's cadence is the recovery, as for the 136 re-check.
 */
export async function retomarCartaCorrecaoOrfa(
  fs: Firestore,
  baseRt: NFeBaseRuntime,
  args: { readonly pedidoId: string; readonly nfeId: string; readonly cceId: string },
): Promise<RetomadaOrfaResult> {
  const { pedidoId, nfeId, cceId } = args;
  const ctx: CceCtx = { pedidoId, nfeId };
  const emVoo = (r: RegistroCce | null): RetomadaOrfaResult => ({
    stillPending:
      r?.estado === ESTADO_ENVI_NFE_MSG.aguardandoEnvio ||
      r?.estado === ESTADO_ENVI_NFE_MSG.aguardandoVinculo,
    estado: r?.estado ?? null,
  });

  const cceSnap = await cartaCorrecaoCollection.docRef(fs, ctx, cceId).get();
  if (!cceSnap.exists) return emVoo(null);
  const cce: RegistroCce = {
    ...cartaCorrecaoCollection.parseRead(
      cceSnap.data(),
      cartaCorrecaoCollection.docPath(ctx, cceId),
    ),
    id: cceId,
  };
  if (cce.estado !== ESTADO_ENVI_NFE_MSG.aguardandoEnvio || !reservaOrfa(cce, Date.now())) {
    return emVoo(cce);
  }

  const nfeSnap = await nfev4Collection.docRef(fs, { pedidoId }, nfeId).get();
  const nota = nfeSnap.exists ? (nfeSnap.data() as NotaFiscalEletronica) : null;
  if (!nota || !nota.chave || !nota.filialId || nota.estado !== ESTADO_NFE.aprovada) {
    const g = await gravarDesfechoCce(fs, ctx, cceId, {
      registrado: false,
      patch: {
        estado: ESTADO_ENVI_NFE_MSG.error,
        error:
          `NF-e '${nfeId}' não está mais apta a receber CC-e (estado='${nota?.estado ?? 'ausente'}'); ` +
          'a carta em envio pode ter sido registrada antes disso.',
      },
      esperado: {
        estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio,
        envios: cce.envios ?? null,
        retries: cce.retries ?? null,
      },
    });
    return emVoo(g.registro);
  }

  // Certificate first: a failure here must not spend one of the takeovers.
  const rt = await resolveFilialRuntime(fs, baseRt, nota.filialId);
  const tomada = await retomarReservaCce(fs, ctx, cceId);
  if (tomada.tipo === 'ausente') return emVoo(null);
  if (tomada.tipo !== 'retomada') return emVoo(tomada.registro);

  const { gravacao } = await enviarReservaCce(
    fs,
    rt,
    ctx,
    nota.chave,
    tomada.reserva,
    noopTaskScheduler,
  );
  return emVoo(gravacao.registro);
}

/**
 * Produce the Carta de Correção PDF for a specific **registrada** CC-e, rendered
 * from the NF-e's persisted procNFe (`nfev4.xml_nfe_proc`) + the CC-e record
 * (`cartacorrecao/{cceId}`) — never re-generated. Only a registrada CC-e (estado
 * `concluido`) has a valid printout; a rejeitada one is a 422. The proof of
 * registration is the consSit's `procEventoNFe` when a 573 was resolved through
 * it (#1676) — the record's own `xml_retorno` is then the 573 — else the send's
 * `retEnvEvento`.
 *
 * Errors: `NFePedidoNotFoundError` (404 — no such nfev4 / cce doc), `NFeDanfeError`
 * (422 — no procNFe persisted, or the CC-e is not registrada).
 */
export async function cartaCorrecaoArtifactService(
  fs: Firestore,
  pedidoId: string,
  nfeId: string,
  cceId: string,
): Promise<DanfeArtifact> {
  const nfeSnap = await nfev4Collection.docRef(fs, { pedidoId }, nfeId).get();
  if (!nfeSnap.exists) {
    throw new NFePedidoNotFoundError(pedidoId);
  }
  const nota = nfeSnap.data() as NotaFiscalEletronica;
  if (!nota.xml_nfe_proc) {
    throw new NFeDanfeError(
      `pedido '${pedidoId}' nfe '${nfeId}': sem procNFe (xml_nfe_proc) persistido — ` +
        'não é possível gerar a carta de correção.',
    );
  }

  const cceSnap = await cartaCorrecaoCollection.docRef(fs, { pedidoId, nfeId }, cceId).get();
  if (!cceSnap.exists) {
    throw new NFePedidoNotFoundError(pedidoId);
  }
  const cce = cceSnap.data() as CartaCorrecao;
  const prova = cce.xml_proc_evento ?? cce.xml_retorno;
  if (cce.estado !== ESTADO_ENVI_NFE_MSG.concluido || !prova) {
    throw new NFeDanfeError(
      `pedido '${pedidoId}' nfe '${nfeId}' cce '${cceId}': carta de correção não registrada ` +
        `(estado='${cce.estado}') — sem PDF.`,
    );
  }

  const cancelada = nota.estado === ESTADO_NFE.cancelada;
  const pdf = await renderCartaCorrecao(
    {
      procNFeXml: nota.xml_nfe_proc,
      xmlRetorno: prova,
      xCorrecao: cce.xCorrecao,
      nProt: cce.nProt,
      nSeqEvento: cce.nSeqEvento,
    },
    { cancelada },
  );
  return {
    contentType: 'application/pdf',
    filename: `carta-correcao-${nota.numeracao}-seq${cce.nSeqEvento}.pdf`,
    body: pdf,
  };
}
