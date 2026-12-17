import { motivoInutilizacaoNaoSeAplica, type UF } from '@delfrance/schemas';

export class NFePedidoNotFoundError extends Error {
  constructor(pedidoId: string) {
    super(`Pedido '${pedidoId}' not found.`);
    this.name = 'NFePedidoNotFoundError';
  }
}
export class NFeBlockedError extends Error {
  constructor(pedidoId: string, reason?: string) {
    super(
      reason
        ? `Pedido '${pedidoId}': ${reason}`
        : `Pedido '${pedidoId}' has bloquearEmissaoNFe set.`,
    );
    this.name = 'NFeBlockedError';
  }
}
export class NFeOrchestratorError extends Error {
  constructor(
    message: string,
    readonly code?: 'OPERACAO_FISCAL_AUSENTE',
  ) {
    super(message);
    this.name = 'NFeOrchestratorError';
  }
}
/**
 * The nfev4 doc a guarded write (`persistPatchUnlessFinal` under a
 * `PersistGuard`) was aimed at no longer exists — nothing was written, since a
 * merge would only mint a partial doc. Its own class so a caller can skip THIS
 * doc and go on (`reconcileByRecibo` does, #1654) without swallowing any other
 * `NFeOrchestratorError`; a subclass of that one, so the routes still answer
 * 400 and a batch member still reports `'NFeOrchestratorError'`.
 */
export class NFeDocAusenteError extends NFeOrchestratorError {
  constructor(
    /** The missing doc's path. */
    public readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = 'NFeDocAusenteError';
  }
}
/**
 * What the operator reads when a send got no answer from SEFAZ — the text of
 * {@link NFeEnvioSemRespostaError} and of the `error` mark on the NF-e
 * (`marcarEnvioSemResposta`). pt-BR, since apps/web shows it as is.
 */
export const MENSAGEM_ENVIO_SEM_RESPOSTA =
  'A SEFAZ não respondeu ao envio desta NF-e (tempo esgotado ou falha de comunicação). ' +
  'A NF-e ficou salva com o mesmo XML assinado e nada será reenviado automaticamente. ' +
  'Quando a SEFAZ voltar, clique em Emitir NF-e: o reenvio usa o mesmo XML e recupera ' +
  'a nota se a SEFAZ já a tiver recebido.';

/**
 * The send of an NF-e lote to SEFAZ got no answer: `autorizarLote` failed at
 * the transport (`NFeTransportError` — a timeout, a dropped connection, an
 * HTTP error, a SOAP Fault) AFTER the persist-before-send anchor was written,
 * so SEFAZ may or may not hold the NF-e.
 *
 * By the time this is thrown the failure is recorded: an `enviNfe` audit row
 * (estado `'e'`, the transport message in `error`) and the `error` mark on
 * each anchor the send still owns (`marcarEnvioSemResposta`). Nothing retries
 * it (Lucas, 2026-12-13): the operator re-sends with "Emitir NF-e", which
 * retransmits the stored bytes (#396), and that recovers it — see
 * `envioSemResposta` in `@delfrance/schemas`.
 *
 * `POST /emitir` answers it 500 with `code: 'NFeEnvioSemRespostaError'`; a
 * batch member reports that code (`falhas.ts`). `cause` is the transport
 * error — never log or serialize it raw (rule 9: it carries `responseBody`).
 */
export class NFeEnvioSemRespostaError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'NFeEnvioSemRespostaError';
  }
}
/**
 * Why "Desvincular NF-e" refused to move a note (`desvincular.ts`). Every code
 * is a conflict with the CURRENT state — the route answers 409 with the code
 * and this message, which is pt-BR because apps/web shows it as is.
 *
 *  - `NFE_EM_PROCESSAMENTO` — SEFAZ may still be working on the note (an
 *    in-flight estado, a blocking cStat on a rejeitada/error, an EPEC awaiting
 *    conciliation): a running process is keyed to its current path.
 *  - `NFE_ALTERADA` — the slot no longer holds the chave the operator confirmed.
 *  - `CCE_PENDENTE` — a carta de correção is reserved or awaiting its vínculo.
 *  - `PEDIDO_E_COPIA` — the pedido is itself a copy holding a moved note.
 *  - `NFE_SUBCOLECAO_DESCONHECIDA` — the NF-e doc has a subcollection the move
 *    does not know how to carry; moving it would orphan those docs.
 *  - `COPIA_INCONSISTENTE` — the copy's deterministic id is taken by a pedido
 *    that does not hold this note.
 */
export type NFeDesvinculoCodigo =
  | 'NFE_EM_PROCESSAMENTO'
  | 'NFE_ALTERADA'
  | 'CCE_PENDENTE'
  | 'PEDIDO_E_COPIA'
  | 'NFE_SUBCOLECAO_DESCONHECIDA'
  | 'COPIA_INCONSISTENTE';

export class NFeDesvinculoError extends Error {
  constructor(
    message: string,
    readonly code: NFeDesvinculoCodigo,
  ) {
    super(message);
    this.name = 'NFeDesvinculoError';
  }
}
/**
 * Pre-check abort: a número in the requested inutilização range belongs to an
 * already-authorized NF-e (aprovada / EPEC aprovado / cancelada). Inutilizing
 * it would be consumo indevido, so the event is never sent. The route maps
 * this to **409 Conflict** (distinct from a SEFAZ rejection, which is 422).
 */
export class NFeInutilizacaoAbortedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NFeInutilizacaoAbortedError';
  }
}
/**
 * The filial's UF no longer has a Pedido de Inutilização: Ajuste SINIEF nº
 * 40/2026 ends it in AC, BA and SP from 01/11/2026 (`inutilizacaoSeAplica` in
 * `@delfrance/schemas`). Raised before any cert, scan or SEFAZ call — SEFAZ would
 * only answer cStat 998 "Serviço Desativado". The route maps this to **422**
 * with `code: 'INUTILIZACAO_NAO_SE_APLICA'`.
 */
export class NFeInutilizacaoNaoSeAplicaError extends Error {
  readonly uf: UF;
  constructor(uf: UF) {
    super(motivoInutilizacaoNaoSeAplica(uf));
    this.name = 'NFeInutilizacaoNaoSeAplicaError';
    this.uf = uf;
  }
}
export class NFeMissingImpostoError extends Error {
  constructor(pedidoId: string, produtoUid: string, itemIndex: number) {
    super(
      `Pedido '${pedidoId}': item ${itemIndex} of produto '${produtoUid}' has no \`imposto\` ` +
        'stamped. Flutter resolves item → product → category → operação rules at ' +
        'pedido-authoring time; that resolver is a Phase D port. For now, every ' +
        'pedido item that will become an NF-e must arrive with `imposto` populated.',
    );
    this.name = 'NFeMissingImpostoError';
  }
}

/**
 * A DANFE artifact cannot be produced for this NF-e: it never reached an
 * authorizable estado (only aprovada / cancelada have a procNFe to render), or
 * its `xml_nfe_proc` is missing. A presentation-layer precondition, never a
 * SEFAZ round-trip — the route maps it to **422**.
 */
export class NFeDanfeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NFeDanfeError';
  }
}

/** Cancelamento rejected by SEFAZ, or the NF-e is not in a cancellable state. */
export class NFeCancelamentoError extends Error {
  constructor(
    message: string,
    /** SEFAZ event cStat — present only on an actual rejection (not preconditions). */
    public readonly cStat?: string,
    public readonly xMotivo?: string,
  ) {
    super(message);
    this.name = 'NFeCancelamentoError';
  }
}

/**
 * Carta de correção (CC-e) rejected by SEFAZ, or the NF-e is not in a
 * correctable state (only an authorized NF-e can be corrected). A CC-e is
 * accepted **only** on cStat 135; every other status (incl. 136, registrado mas
 * não vinculado) lands here.
 */
export class NFeCartaCorrecaoError extends Error {
  constructor(
    message: string,
    /** SEFAZ event cStat — present only on an actual rejection (not preconditions). */
    public readonly cStat?: string,
    public readonly xMotivo?: string,
  ) {
    super(message);
    this.name = 'NFeCartaCorrecaoError';
  }
}

/**
 * A CC-e reservation of this NF-e is still being sent (`aguardandoEnvio`,
 * #1676): either a send is in flight, or SEFAZ answered 573 and the ERP could
 * not yet read which carta it holds. Nothing was sent by THIS request. A new
 * carta replaces the previous one (MOC 7.0 §5.10), so a second text is refused
 * until the first is resolved — the operator must see it first. Route → 409
 * `CCE_EM_ANDAMENTO`.
 */
export class NFeCceEmAndamentoError extends NFeCartaCorrecaoError {
  constructor(
    message: string,
    /** The sequence the in-flight reservation holds. */
    public readonly nSeqEvento: number,
  ) {
    super(message);
    this.name = 'NFeCceEmAndamentoError';
  }
}

/**
 * SEFAZ answered 573 (duplicidade de evento, MOC 7.0 rule 3P15-10) for a
 * sequence the ERP reserved, and the carta SEFAZ holds there is NOT this text —
 * or could not be read on a first send. The reservation is closed as `error`,
 * keeping the sequence and the highest one SEFAZ showed, so the next attempt
 * starts above it. Route → 422 `CCE_SEQUENCIA_OCUPADA`.
 */
export class NFeCceSequenciaOcupadaError extends NFeCartaCorrecaoError {
  constructor(
    message: string,
    xMotivo: string,
    /** The sequence SEFAZ refused. */
    public readonly nSeqEvento: number,
    /** The highest CC-e sequence SEFAZ is known to hold (≥ `nSeqEvento`). */
    public readonly nSeqEventoSefazMax: number,
  ) {
    super(message, '573', xMotivo);
    this.name = 'NFeCceSequenciaOcupadaError';
  }
}
