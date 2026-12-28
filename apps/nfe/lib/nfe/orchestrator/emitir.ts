import type { Firestore } from 'firebase-admin/firestore';

import {
  nfeConfigCollection,
  nfev4Collection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import {
  applyOutcome,
  autorizarLote,
  classifyCStat,
  consultarLote,
  consultarSituacaoNFe,
  extractCNFFromChave,
  generateNFe,
  isCStat,
  NFeConfigNotFoundError,
  NFeTransportError,
  nextConsultaDelayMs,
  outcomeFromInfProt,
  outcomeFromRetConsSit,
  outcomeFromRetEnviNFe,
  resolveTpEmis,
  sanitizeNFeText,
  signNFe,
  slotEncerrado,
  type NFeStatePatch,
  type SefazCall,
  type SefazOutcome,
  type TpEmis,
  type TRetEnviNFe,
} from '@delfrance/integrations-nfe';
import { nowMicros, type MicrosSinceEpoch } from '@delfrance/core/datetime';
import {
  bloqueioNFeAtivo,
  CONTINGENCIA_MODO,
  emissaoNFeBloqueadaPorEstado,
  ESTADO_NFE,
  ESTADO_PEDIDO,
  FIN_NFE_OPERACAO,
  nfeConfigSchema,
  origemDevolucaoCancelada,
  TIPO_NFE,
  type ContingenciaModo,
  type EstadoPedido,
  type NFeConfig,
  type NotaFiscalEletronica,
} from '@delfrance/schemas';

import type { NFeBaseRuntime, NFeRuntime } from '../runtime';
import { resolveFilialRuntime } from '../filial-cert';
import { safeLog } from '../log';
import {
  MENSAGEM_ENVIO_SEM_RESPOSTA,
  NFeBlockedError,
  NFeEnvioSemRespostaError,
  NFeOrchestratorError,
} from './errors';
import { descreverFalhaConhecida } from './falhas';
import {
  createBatchReadContext,
  DEFAULT_NFE_CONFIG_DOC_ID,
  flattenAndValidate,
  loadNfeConfigForEmission,
  loadPedidoBundle,
  nfeDocId,
  preResolveImpostos,
  type BatchReadContext,
  type EmitResult,
  type FiscalItem,
  type PedidoBundle,
} from './bundle';
import { sefazCallFor } from './sefaz-call';
import { extrasDaTrocaDeChave, recover539IfNeeded } from './recover539';
import {
  classificarConsSitDeRecuperacao,
  motivoPorChave,
  terminalBloqueante,
} from './lote-sem-protocolo';
import {
  buildEnviNFeMsgFromConsulta,
  buildEnviNFeMsgFromLote,
  buildEnviNFeMsgSemResposta,
  buildProcForAuthorizedOutcome,
  enviNfeCollection,
  envioEmCurso,
  envioEmCursoAte,
  existingToEmitResult,
  gravarAncoraDoLote,
  marcarEnvioSemResposta,
  outcomeFromConsReci,
  persistPatchUnlessFinal,
  recusaToEmitResult,
  swapAnchorForProc,
} from './audit';
import { assertNotaBuildable, buildGeneratorInput } from './generator-input';
import { prepararIbsCbsSimples } from './ibs-cbs-simples';
import { enviarEpecParaNota, epecPendenteDeConciliacao, transmitirPosEpec } from './epec';
import { noopTaskScheduler, type TaskScheduler } from '../tasks';

/**
 * Result of `prepareEmission` — the inputs `runAllocateGenerateSignTx`
 * needs, with no side effects yet. Single source of truth for the
 * single-pedido orchestrator AND the batch orchestrator.
 */
export interface EmissionPrep {
  readonly bundle: PedidoBundle;
  readonly items: ReadonlyArray<FiscalItem>;
  readonly tpEmis: TpEmis;
  /**
   * Snapshot of the filial's contingency state at prep time. `dhCont` /
   * `xJust` are non-null exactly when `modo !== 'none'` (enforced by the
   * nfeConfig schema's superRefine) and ride into the generated XML
   * (B28/B29) + the persisted nfev4 doc.
   */
  readonly contingencia: {
    readonly modo: ContingenciaModo;
    readonly dhCont: Date | null;
    readonly xJust: string | null;
  };
  /**
   * Snapshot of the filial's Reforma Tributária switch
   * (`nfeConfig.emitirReformaTributaria`) at prep time. When true, the
   * generator emits the IBS/CBS/IS groups; off by default.
   */
  readonly emitRtc: boolean;
  readonly nfeRef: FirebaseFirestore.DocumentReference;
  readonly nfeConfigRef: FirebaseFirestore.DocumentReference;
}

export type TxOutcome =
  | { skip: true; existing: NotaFiscalEletronica }
  /**
   * The doc is an approved EPEC awaiting its full transmission — the emit
   * cycle must NOT regenerate/resend (a fresh EPEC would 485-duplicate);
   * it routes into `transmitirPosEpec` instead.
   */
  | { skip: true; epecPending: true; existing: NotaFiscalEletronica }
  | {
      skip: false;
      chave: string;
      signedXml: string;
      idLote: number;
      /**
       * True when `signedXml` is a #396 crash-window doc's STORED bytes
       * (`isCrashWindowAnchor`) rather than bytes generated in this
       * transaction — an earlier send of them may already be authorized, so a
       * refusal of this lote is not conclusive for them (#1654 §1).
       */
      readonly storedBytes: boolean;
    };

/**
 * Where the bytes an `autorizarLote` reply answers came from — it decides how
 * `applyAutorizadoOutcome` reads a reply that carries no protocol for the
 * chave and no receipt (#1654 §1):
 *  - `'gerados'` — generated (or regenerated) for this lote: never sent
 *    before, so a lote refusal is conclusive for them;
 *  - `'armazenados'` — a #396 crash-window doc's STORED bytes, retransmitted
 *    unchanged: an earlier send may already be authorized, so any refusal
 *    keeps the doc an anchor;
 *  - `'pos-epec'` — the pós-EPEC transmission of an approved EPEC's stored
 *    bytes (`transmitirPosEpec`), whose handling stays exactly what it was.
 */
export type OrigemDosBytes = 'gerados' | 'armazenados' | 'pos-epec';

/** Only the return may emit. Verify both ends of the link written at creation. */
async function devolucaoDeVendaCancelada(fs: Firestore, bundle: PedidoBundle, pedidoId: string) {
  const origemId = origemDevolucaoCancelada(bundle.pedido);
  if (
    origemId === null ||
    bundle.operacao.finNFe !== FIN_NFE_OPERACAO.devolucao ||
    bundle.operacao.tipo !== TIPO_NFE.entrada
  )
    return false;
  const origem = (await pedidoCollection.docRef(fs, {}, origemId).get()).data();
  return (
    origem?.ehSaida === true &&
    origem.estado === ESTADO_PEDIDO.cancelado &&
    Array.isArray(origem.entradasRelacionadas) &&
    origem.entradasRelacionadas.includes(pedidoId)
  );
}

/**
 * Phase 1 of the emit cycle: load + resolve + validate + compute the
 * stable nfev4 doc id. Pure (no SOAP, no Firestore writes). Throws
 * `NFeBlockedError` when `bloquearEmissaoNFe` is set so the batch path
 * can classify the pedido into the "Não emitidas" bucket cleanly.
 *
 * ⚠️ It deliberately does NOT dry-run the per-item tribute projection (#506):
 * prep runs before the nfev4 doc is classified, so a pre-flight here would
 * also gate the branches that never generate — bloqueada/autorizada,
 * in-flight nRec, epecAprovado, and the #396 stored-bytes retransmit — on a
 * live imposto config edited after emission. The batch path pre-flights in
 * `emitirPedidosLote` and applies the verdict only where the chunk
 * transaction would allocate or regenerate; the single path needs none.
 */
export async function prepareEmission(
  fs: Firestore,
  rt: NFeBaseRuntime,
  pedidoId: string,
  ctx?: BatchReadContext,
): Promise<EmissionPrep> {
  const bundle = await loadPedidoBundle(fs, pedidoId, ctx);
  if (bundle.pedido.bloquearEmissaoNFe) {
    throw new NFeBlockedError(pedidoId);
  }
  // A voided sale (cancelada/estornada/fraude/…) must not get a fiscal document
  // — issuing one creates an undue tax liability. Blocks both the single-emit
  // route (→ 409) and the batch (→ "não emitidas" bucket).
  const estado = (bundle.pedido as { estado?: EstadoPedido }).estado;
  if (
    estado != null &&
    emissaoNFeBloqueadaPorEstado(estado) &&
    !(await devolucaoDeVendaCancelada(fs, bundle, pedidoId))
  ) {
    throw new NFeBlockedError(
      pedidoId,
      `estado '${estado}' não permite emissão de NF-e (venda cancelada/estornada/fraude)`,
    );
  }
  // An open marketplace dispute (#1322). ⚠️ A SEPARATE check from
  // `bloquearEmissaoNFe` above, deliberately: that flag is operator-owned and
  // client-writable, so sharing it would let a claim closing on ML silently
  // clear a manual block an operator set for their own reasons — and the
  // inverse, an operator clearing a mediation block by hand.
  //
  // ⚠️ `emissaoNFeBloqueadaPorEstado` cannot cover this case either, which is
  // the whole point. ML keeps the order `paid` throughout a mediation, so the
  // pedido is legitimately `pago` and that deny-list — a set of VOIDED-sale
  // estados — correctly matches nothing. A nota emitted here is a real tax
  // liability on a sale about to be refunded, and SEFAZ accepts a cancelamento
  // only within 24h.
  if (bloqueioNFeAtivo(bundle.pedido)) {
    throw new NFeBlockedError(
      pedidoId,
      'o pedido tem uma reclamação/mediação aberta no marketplace — ' +
        'resolva a reclamação ou libere a emissão na aba Incidentes do pedido',
    );
  }
  // Operações marcadas "não fiscal" (transferência interna, orçamento, …) don't
  // emit — mirrors the legacy `operacoesNaoFiscais` skip in tasks.dart.
  if (bundle.operacao.ehFiscal === false) {
    throw new NFeBlockedError(
      pedidoId,
      `a operação vinculada não é fiscal (ehFiscal=false) — não emite NF-e`,
    );
  }
  // tpNF derives from operacao.tipo — a direction mismatch between the pedido
  // and its operação would emit an entrada NF-e for a sale (or the inverse).
  // Legacy filtered the operação query by tipo and Dart-asserted (debug-only);
  // here it hard-blocks: batch → "não emitidas" bucket, single route → 409 (#398).
  const ehSaidaRaw = (bundle.pedido as { ehSaida?: unknown }).ehSaida;
  const ehSaida = typeof ehSaidaRaw === 'boolean' ? ehSaidaRaw : true; // pedidoSchema default
  if (ehSaida !== (bundle.operacao.tipo === TIPO_NFE.saida)) {
    throw new NFeBlockedError(
      pedidoId,
      `pedido.ehSaida=${String(ehSaida)} mas operacao.tipo=${String(bundle.operacao.tipo)} — ` +
        `tpNF divergiria da direção do pedido; corrija a operação vinculada`,
    );
  }
  // natOp (`naturezaDaOperacao`) is a REQUIRED XSD field (grupo B, A04, 1..60).
  // The operação schema enforces `min(1)` on the RAW string, but a value made
  // up entirely of SEFAZ-restricted chars (e.g. '@#%') survives that check yet
  // `sanitizeNFeText` — the exact transform the generator applies at
  // `ide.ts` (`natOp: sanitizeNFeText(operacao.naturezaDaOperacao) ?? ''`) —
  // reduces it to '', so `<natOp>` serializes empty and SEFAZ/XSD rejects the
  // NF-e. That rejection today only surfaces AFTER numeração was allocated,
  // burning a número on a doomed emission. Guard here — inside the write-free
  // prep phase, before either allocation transaction — so the counter is never
  // consumed for an operação that can't produce a valid natOp.
  if (sanitizeNFeText(bundle.operacao.naturezaDaOperacao) == null) {
    throw new NFeOrchestratorError(
      `pedido '${pedidoId}': operação '${bundle.operacaoId}' has an empty ` +
        `naturezaDaOperacao after sanitization (natOp='') — the NF-e would be ` +
        `rejected by the XSD; fix the operação's natureza da operação before emitting`,
    );
  }
  await preResolveImpostos(bundle, fs, ctx);
  const items = flattenAndValidate(bundle);

  // Contingency mode comes from the filial's NFeConfig — the operator's
  // manual switch. It decides tpEmis BEFORE any allocation, because tpEmis
  // is baked into both the chave and the nfev4 doc id.
  const cfg = await loadNfeConfigForEmission(fs, bundle.filialId, ctx);
  // dhCont/xJust may linger on the config doc after a toggle-off — only a
  // non-'none' modo carries them forward (a tpEmis=1 NF-e with B28/B29 is a
  // generator error by design).
  const contingencia: EmissionPrep['contingencia'] =
    cfg.contingencia_modo === CONTINGENCIA_MODO.none
      ? { modo: CONTINGENCIA_MODO.none, dhCont: null, xJust: null }
      : {
          modo: cfg.contingencia_modo,
          dhCont:
            cfg.contingencia_dataInicio != null ? new Date(cfg.contingencia_dataInicio) : null,
          xJust: cfg.contingencia_justificativa,
        };

  // Stable doc id per (pedido, tpEmis) — mirrors Flutter's
  // `NotaFiscalEletronica.nFeSaidaIdFromTpEmis(tpEmis)` so every retry
  // for the same pedido targets the same nfev4 doc instead of accreting
  // chave-keyed duplicates. Switching contingency mode targets a NEW doc
  // (`s6` vs `s1`) → fresh numeração, which is exactly the MOC's
  // renumbering rule for normal→contingency reissues.
  const tpEmis = resolveTpEmis(bundle.filial.sede.estado, contingencia.modo);
  const nfeRef = nfev4Collection.docRef(fs, { pedidoId }, nfeDocId(tpEmis));
  const nfeConfigRef = nfeConfigCollection.docRef(
    fs,
    { filialId: bundle.filialId },
    DEFAULT_NFE_CONFIG_DOC_ID,
  );
  const emitRtc = cfg.emitirReformaTributaria === true;
  const ibsCbsSimples = await prepararIbsCbsSimples(fs, bundle, items, emitRtc, ctx);
  return {
    bundle: ibsCbsSimples == null ? bundle : { ...bundle, ibsCbsSimples },
    items,
    tpEmis,
    contingencia,
    emitRtc,
    nfeRef,
    nfeConfigRef,
  };
}

/**
 * Tribute pre-flight for ONE batch member (#506). An imposto can pass
 * `impostoSchema` yet still be unbuildable — a partial ICMSSN500/900
 * sub-group, a missing CSOSN sub-config, a CFOP/NCM/unidade neither tier sets
 * — and only generation finds out. On the batch path that is too late:
 * `processChunk` allocates in `runChunkAllocateTx` (4a) and generates only
 * afterwards (4b), so the throw would consume an nNF and leave a chave-less
 * placeholder needing fix + re-emit or inutilização (none in AC/BA/SP from
 * 01/11/2026 — Ajuste SINIEF 40/2026; there an abandoned número stays a gap).
 *
 * So this dry-runs the exact projection generation runs
 * (`assertNotaBuildable` → `projetarNota`, same `items`, same `emitRtc`) —
 * which since #422 also covers an unresolvable delivery address and an
 * `<entrega>` group its builder refuses — and
 * RETURNS the operator-fixable failure instead of throwing it: prep runs
 * before the chunk transaction classifies the nfev4 doc, and only a member
 * that would allocate or regenerate may be failed by it (see
 * `runChunkAllocateTx`). Every stored-config defect the engine reports —
 * including a draft `configuracaoIBSCBS` while RTC is on — arrives as an
 * `NFeTributeError`/`TributeFormatError` that `buildGenItems` or `somarNota`
 * has already turned into an `NFeOrchestratorError`, so it is carried like any
 * other.
 * Anything else is not operator-fixable and propagates (rule 6): a known
 * failure class fails the member in prep whatever its nfev4 doc holds, and any
 * other class aborts the whole batch (`toEmitError`) — so a new engine throw
 * that should be carried must be one of those tribute classes, never a plain
 * `Error`.
 *
 * The single path does not call this: `runAllocateGenerateSignTx` generates
 * inside its transaction, after classifying, before its first `tx.set` — so
 * the same error aborts it with nothing written.
 */
function tributePreflight(prep: EmissionPrep): NFeOrchestratorError | null {
  try {
    assertNotaBuildable(prep.bundle, prep.items, prep.emitRtc);
    return null;
  } catch (err) {
    if (err instanceof NFeOrchestratorError) return err;
    throw err;
  }
}

/**
 * A batch member between prep and the chunk transaction: its prep plus the
 * tribute pre-flight verdict (`tributePreflight`) — `null` when every item
 * builds.
 */
export interface BatchMemberPrep {
  readonly prep: EmissionPrep;
  readonly pedidoId: string;
  readonly buildError: NFeOrchestratorError | null;
}

/**
 * Generate + sign one NF-e and assemble its `estado='enviando'` nfev4
 * doc payload. Pure CPU (no Firestore I/O) so it is safe to call inside a
 * transaction. Shared by the single-pedido tx and the batch chunk tx so
 * the persisted doc shape can never diverge between the two paths. The
 * chave is deterministic from nNF + serie + dhEmi + filial CNPJ + tpEmis,
 * so a tx retry with the same inputs regenerates a consistent set.
 *
 * When `cNF` is supplied (rejeitada-retry path), the generator reuses it
 * so the regenerated chave matches the one already persisted on the
 * existing nfev4 doc — required by the SEFAZ retry contract and the
 * anti-loss anchor (`apps/nfe/CLAUDE.md` rule 1).
 *
 * `envioEmCursoAte` is the send reservation (#1675, `envioEmCurso`) the doc
 * carries as `proximaConsultaEm`: every caller writes this doc right before
 * its SEFAZ call, so it stamps one. Omitted, the field defaults to `null`.
 */
export function buildNfeDocWrite(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  nNF: number,
  serie: number,
  idLote: number,
  rt: NFeRuntime,
  tpEmis: TpEmis,
  cNF?: string,
  contingencia?: EmissionPrep['contingencia'],
  emitRtc?: boolean,
  envioEmCursoAteUs?: MicrosSinceEpoch,
): { chave: string; signedXml: string; docData: Record<string, unknown> } {
  const input = buildGeneratorInput(
    bundle,
    items,
    nNF,
    serie,
    rt.ambiente,
    tpEmis,
    cNF,
    contingencia,
    emitRtc,
  );
  const generated = generateNFe(input);
  const signedXml = signNFe(generated.nfeXml, rt.cert);
  const now = new Date().toISOString();
  return {
    chave: generated.chave,
    signedXml,
    docData: nfev4Collection.parse({
      numeracao: nNF,
      serie,
      tpEmis,
      estado: ESTADO_NFE.enviando,
      filialId: bundle.filialId,
      chave: generated.chave,
      idLote: String(idLote),
      infNFe: null,
      xml_nfe_proc: null,
      xml_epec_proc: null,
      xml_assinado: signedXml,
      nRec: null,
      retries: 0,
      proximaConsultaEm: envioEmCursoAteUs ?? null,
      cStat: null,
      xMotivo: null,
      data_emissao: now,
      data_autorizacao: null,
      dataContingencia: contingencia?.dhCont?.toISOString() ?? null,
      justificativaContingencia: contingencia?.xJust ?? null,
      error: null,
      ultima_modificacao: now,
    }),
  };
}

/**
 * Crash-window doc (#396): the anti-loss anchor is committed (chave + signed
 * XML persisted) but SEFAZ never confirmed *receipt* — either the send/outcome
 * was lost entirely (`enviando`, no nRec) or a reply arrived WITHOUT a receipt
 * and left it in flight (`aguardandoResposta`, no nRec — a degraded-async 103,
 * a refusal of stored bytes (#512 / #1654 §1), a 635 still queued; the
 * reconciler has nothing to consult by). Those exact bytes MAY already be
 * authorized at SEFAZ, so a retry must retransmit them UNCHANGED (fresh idLote
 * only): regenerating would overwrite the anchor with different bytes (fresh
 * dhEmi) and corrupt any later proc stitch. Both emit paths (single + chunk)
 * share this predicate so they can never disagree on what counts as a crash
 * window. Docs WITH an nRec never reach it (the in-flight gates skip them
 * first); the `!nRec` clause keeps the predicate order-independent anyway.
 *
 * ⚠️ Nor does a #512 no-receipt disposition — a batch member, or since #1654
 * §1 a sync reply — whose LOTE cStat was 103/104/105
 * (`patchForLoteSemRecibo`): the doc matches this predicate's shape, but it
 * carries a `STATUS_BLOQUEADORES` cStat, so both emit paths stop at
 * `slotEncerrado` BEFORE this branch. An operator re-emit of it is a no-op — the
 * persisted doc comes back `reused` (the web dialog's "Em processamento") with
 * no SEFAZ call and no regeneration — and only the backstop sweep's
 * `consSitNFe(chave)` ever recovers it.
 *
 * ⚠️ While a send is IN FLIGHT the doc has this exact shape too — the claim
 * persisted the anchor and the SOAP call has not answered yet. Both emit paths
 * therefore check {@link envioEmCurso} BEFORE this predicate (#1675): a doc
 * under a live send reservation is reported `reused` with no retransmit, and
 * only an EXPIRED reservation (a crashed run, a lost reply) makes it a crash
 * window again.
 */
function isCrashWindowAnchor(
  existing: NotaFiscalEletronica | null,
): existing is NotaFiscalEletronica & { chave: string; xml_assinado: string } {
  return (
    existing != null &&
    (existing.estado === ESTADO_NFE.enviando ||
      existing.estado === ESTADO_NFE.aguardandoResposta) &&
    !existing.nRec &&
    existing.chave != null &&
    existing.xml_assinado != null
  );
}

/**
 * The ONLY fields a claim merges onto an existing doc it does not regenerate:
 * lote bookkeeping — never XML/chave fields, so the #128 anchor survives
 * verbatim. `envioEmCursoAteUs`, when given, is the send reservation (#1675):
 * a crash-window retransmit stamps it because its SOAP call follows; a batch
 * reuse member stamped in 4a does not — its bytes are generated in 4b, which
 * may still fail, and a failed member must stay re-emittable at once.
 *
 * A claim that stamps the reservation also clears `error`: the stored bytes
 * are about to be sent again, so a "no answer from SEFAZ" mark left by an
 * earlier send (`marcarEnvioSemResposta`) no longer describes the doc. If this
 * send gets no answer either, its own run marks it again.
 */
function loteStampMerge(idLote: number, envioEmCursoAteUs?: MicrosSinceEpoch) {
  return nfev4Collection.parseMerge({
    idLote: String(idLote),
    ...(envioEmCursoAteUs != null ? { proximaConsultaEm: envioEmCursoAteUs, error: null } : {}),
    ultima_modificacao: new Date().toISOString(),
  });
}

/** One NF-e a lote sent — what `registrarEnvioSemResposta` records for it. */
interface MembroEnviado {
  readonly pedidoId: string;
  readonly nfeRef: FirebaseFirestore.DocumentReference;
  readonly chave: string;
  readonly signedXml: string;
}

/**
 * `autorizarLote` threw `NFeTransportError` — the send got no answer, so SEFAZ
 * may or may not hold these NF-es. Record it and stop; nothing is retried
 * (Lucas, 2026-12-13: "Se der timeout salve o erro, não precisa ficar dando
 * retry"). For each member: an `enviNfe` audit row (estado `'e'`, the
 * transport's message), then the `error` mark on its anchor, guarded on this
 * run's `idLote` (`marcarEnvioSemResposta`). The operator re-sends with
 * "Emitir NF-e", which retransmits the stored bytes and recovers the NF-e
 * whether or not SEFAZ received the first send.
 *
 * Returns the error the caller throws (single emit) or reports per member
 * (batch). A Firestore failure here propagates as itself: the anchor is then
 * left exactly as it was before this mark existed.
 */
async function registrarEnvioSemResposta(args: {
  readonly fs: Firestore;
  readonly filialId: string;
  readonly tpEmis: TpEmis;
  readonly idLote: number;
  readonly indSinc: '0' | '1';
  readonly membros: ReadonlyArray<MembroEnviado>;
  readonly falha: NFeTransportError;
}): Promise<NFeEnvioSemRespostaError> {
  const { fs, filialId, tpEmis, idLote, indSinc, membros, falha } = args;
  // The message only — `responseBody` stays out of logs and documents (rule 9).
  const detalhe = `${falha.name}: ${falha.message}`;
  safeLog(
    'warn',
    `[nfe/orchestrator] lote ${idLote} (filial ${filialId}): sem resposta da SEFAZ ` +
      `para ${membros.length} NF-e(s) — ${detalhe}. Nada será reenviado automaticamente.`,
  );
  const mensagem = `${MENSAGEM_ENVIO_SEM_RESPOSTA} Detalhe: ${falha.message}`;
  await Promise.all(
    membros.map(async (m) => {
      await enviNfeCollection(fs, filialId).add(
        buildEnviNFeMsgSemResposta({
          chave: m.chave,
          idLote,
          tpEmis,
          signedXml: m.signedXml,
          indSinc,
          erro: detalhe,
        }),
      );
      const marcado = await marcarEnvioSemResposta(fs, m.nfeRef, idLote, mensagem);
      if (!marcado.written) {
        safeLog(
          'debug',
          `[nfe/orchestrator] lote ${idLote}: ${m.nfeRef.path} changed since the send ` +
            `(estado=${marcado.estadoAtual}) — envio sem resposta not marked on it`,
        );
      }
    }),
  );
  return new NFeEnvioSemRespostaError(MENSAGEM_ENVIO_SEM_RESPOSTA, falha);
}

/**
 * Phase 2 of the SINGLE-pedido emit cycle: atomic dedup pre-check +
 * allocate (nNF + idLote) + generate + sign + persist `estado='enviando'`.
 * All counter advances and XML persistence happen in ONE Firestore
 * transaction so a crash mid-flight can never strand a consumed numeração
 * without a matching nfev4 doc. The SEFAZ SOAP call happens AFTER the tx
 * commits. The batch path uses `runChunkAllocateTx` instead.
 *
 * It is also the run's CLAIM (#1675): the doc it writes carries this run's
 * `idLote` — the token every later write of the run is owned by — and the send
 * reservation (`proximaConsultaEm`, {@link envioEmCurso}), so a second emit
 * during the SOAP call is answered with the in-flight doc instead of
 * retransmitting over it.
 */
export async function runAllocateGenerateSignTx(
  fs: Firestore,
  rt: NFeRuntime,
  prep: EmissionPrep,
): Promise<TxOutcome> {
  const { bundle, items, tpEmis, nfeRef, nfeConfigRef } = prep;
  const pedidoId = bundle.pedidoId;
  return fs.runTransaction<TxOutcome>(async (tx) => {
    // Reads MUST precede writes in a Firestore transaction.
    const nfeSnap = await tx.get(nfeRef);
    const existing = nfeSnap.exists ? (nfeSnap.data() as NotaFiscalEletronica) : null;

    // EPEC-approved docs (estado 'p') are checked BEFORE slotEncerrado — their
    // event cStat (135/136) is not in STATUS_BLOQUEADORES, so they'd
    // otherwise fall into the reuse branch and re-send a duplicate EPEC.
    // The emit cycle routes them into the pós-EPEC full transmission.
    if (existing?.estado === ESTADO_NFE.epecAprovado) {
      return { skip: true, epecPending: true, existing };
    }

    // A closed slot short-circuits (`slotEncerrado`: a STATUS_BLOQUEADORES
    // cStat, or a cancelada / numeracaoInutilizada doc whatever its cStat —
    // a cancelamento by this app leaves the event's 135/155/573, which no
    // cStat check catches). Regenerating it would re-send a número SEFAZ
    // already consumed and overwrite its `xml_nfe_proc`. Covers both the
    // normal pre-check AND the race where another emit wrote the doc between
    // attempts of this transaction.
    // An EPEC an earlier, DIFFERENT send holds this número/chave for (#1675,
    // fresh bytes + 485/573): never re-sent — manual conciliation only.
    if (existing && (slotEncerrado(existing) || epecPendenteDeConciliacao(existing))) {
      safeLog(
        'debug',
        `[nfe/orchestrator] pedido '${pedidoId}' has a closed NFe slot ` +
          `(estado=${existing.estado}, cStat=${existing.cStat}) — skipping emit and returning persisted state`,
      );
      return { skip: true, existing };
    }

    // In-flight with a saved receipt → the lote was DEFINITELY sent to SEFAZ,
    // even if `cStat` is still null (crashed after the send but before the
    // response was recorded). Re-emitting would risk a duplicate; instead skip
    // and let the async reconciler / backstop confirm it by recibo (#77). Only
    // a true crashed-before-send placeholder (no nRec) proceeds to re-emit
    // below — terminal rejeitada/error docs (also not bloqueada) keep their
    // fix-and-resend path because they are not enviando/aguardandoResposta.
    if (
      existing &&
      existing.nRec &&
      (existing.estado === ESTADO_NFE.enviando || existing.estado === ESTADO_NFE.aguardandoResposta)
    ) {
      safeLog(
        'debug',
        `[nfe/orchestrator] pedido '${pedidoId}' has an in-flight NFe with a saved ` +
          `nRec — skipping re-emit, the reconciler will confirm by recibo`,
      );
      return { skip: true, existing };
    }

    // A send is in progress on this doc (#1675) — another emit claimed it and
    // its SOAP call has not answered, or a paced retry is pending. During the
    // call the doc looks exactly like a #396 crash-window anchor, so without
    // this the branch below would RETRANSMIT over the live run. Decided on
    // this transaction's snapshot; the reservation expires on its own, after
    // which a crashed run's anchor is retransmitted as before.
    const agora = nowMicros();
    if (existing && envioEmCurso(existing, agora)) {
      safeLog(
        'debug',
        `[nfe/orchestrator] pedido '${pedidoId}' has a send in progress (idLote ` +
          `${String(existing.idLote)}) — skipping re-emit, reporting the in-flight doc`,
      );
      return { skip: true, existing };
    }

    safeLog(
      'debug',
      `[nfe/orchestrator] No closed NFe slot found for pedidoId '${pedidoId}' — proceeding with emit. ` +
        `Existing NFe doc ${existing ? 'is not closed (cStat=' + existing.cStat + ')' : 'does not exist'}.`,
    );

    const cfgSnap = await tx.get(nfeConfigRef);
    if (!cfgSnap.exists) throw new NFeConfigNotFoundError(bundle.filialId);
    const cfg = nfeConfigSchema.parse(cfgSnap.data()) as NFeConfig;

    // Crash-window doc (#396) — see isCrashWindowAnchor. Retransmit the
    // STORED bytes unchanged (fresh idLote only) so a duplicidade recovery
    // pairs the original protNFe with the original bytes (digest match), or a
    // never-received lote authorizes them normally. Mirrors the pós-EPEC
    // stored-bytes transmit; rejeitada/error docs below keep regenerating
    // (their content may have been fixed).
    if (isCrashWindowAnchor(existing)) {
      const idLote = cfg.idLote + 1;
      safeLog(
        'debug',
        `[nfe/orchestrator] pedido '${pedidoId}' crash-window doc (${existing.estado}, ` +
          `no nRec) — retransmitting the STORED signed XML for chave ${existing.chave} ` +
          `(idLote ${idLote})`,
      );
      tx.set(
        nfeConfigRef,
        nfeConfigCollection.parse({ ...cfg, idLote, timestamp: new Date().toISOString() }),
      );
      tx.set(nfeRef, loteStampMerge(idLote, envioEmCursoAte(agora)), { merge: true });
      return {
        skip: false,
        chave: existing.chave,
        signedXml: existing.xml_assinado,
        idLote,
        storedBytes: true,
      };
    }

    // Reuse numeração + serie when an existing rejeitada / error /
    // never-sent doc is present; allocate fresh otherwise. idLote
    // always advances — every retry is a fresh SEFAZ lote.
    //
    // Also reuse the existing `cNF` when the prior doc has a chave
    // (anything past the placeholder stage), so the regenerated chave
    // matches what was already persisted. A placeholder doc has
    // `chave: null` and falls back to a fresh random cNF.
    const reuse = existing != null;
    const nNF = reuse ? existing.numeracao : cfg.numeracao_atual + 1;
    const serie = reuse ? existing.serie : cfg.serie;
    const reuseCNF = reuse && existing.chave ? extractCNFFromChave(existing.chave) : undefined;
    const idLote = cfg.idLote + 1;

    // Generate BEFORE the first tx.set: an unbuildable item (#506 — e.g. a
    // partial ICMSSN900 group, surfaced by buildGenItems as a 400
    // NFeOrchestratorError) aborts the transaction with nothing written, so
    // this path needs no prep-phase pre-flight and only the branch that
    // actually generates can be failed by the live imposto config.
    const { chave, signedXml, docData } = buildNfeDocWrite(
      bundle,
      items,
      nNF,
      serie,
      idLote,
      rt,
      tpEmis,
      reuseCNF,
      prep.contingencia,
      prep.emitRtc,
      envioEmCursoAte(agora),
    );

    // Writes — counter doc first, then NFe doc. Both commit or neither.
    tx.set(
      nfeConfigRef,
      nfeConfigCollection.parse({
        ...cfg,
        ...(reuse ? {} : { numeracao_atual: nNF }),
        idLote,
        timestamp: new Date().toISOString(),
      }),
    );
    tx.set(nfeRef, docData);

    return { skip: false, chave, signedXml, idLote, storedBytes: false };
  });
}

/** One classified pedido from the chunk allocation transaction. */
export type ChunkMember =
  | { skip: true; pedidoId: string; prep: EmissionPrep; existing: NotaFiscalEletronica }
  | {
      /**
       * Would allocate (fresh) or regenerate (reuse), but its tribute
       * pre-flight failed (#506): no nNF counted, no placeholder, no
       * regenerate — `processChunk` reports `buildError` as this member's
       * EmitError. A skip or stored-bytes member never lands here.
       */
      skip: true;
      pedidoId: string;
      prep: EmissionPrep;
      buildError: NFeOrchestratorError;
    }
  | {
      /**
       * Crash-window doc (#396): anchor committed (chave + xml_assinado) but
       * the send/outcome never landed (enviando, no nRec). The chunk transmits
       * the STORED bytes unchanged — no regenerate/re-sign — so a duplicidade
       * recovery pairs the original protNFe with the original bytes.
       */
      skip: false;
      reuseStored: true;
      pedidoId: string;
      prep: EmissionPrep;
      chave: string;
      signedXml: string;
    }
  | {
      skip: false;
      reuseStored?: false;
      pedidoId: string;
      prep: EmissionPrep;
      nNF: number;
      serie: number;
      /**
       * The chave already persisted on a reuse pedido's existing nfev4
       * doc, when present. The downstream sign step extracts the `cNF`
       * from it so the regenerated chave matches. `null` for freshly
       * allocated pedidos and for reuse pedidos whose existing doc is a
       * crashed `enviando` placeholder (`chave: null`).
       */
      existingChave: string | null;
    };

/**
 * Minimal `estado='enviando'` nfev4 doc written for a FRESH pedido inside
 * the allocation transaction — it anchors the consumed numeração so a
 * crash can never strand an `nNF` without a matching doc (anti-loss). The
 * chave + signed XML land in a second write once the NF-e is generated +
 * signed outside the tx; both are `.nullable()` in the schema, so this
 * placeholder is valid on its own.
 */
export function buildPlaceholderNfeDoc(
  nNF: number,
  serie: number,
  idLote: number,
  tpEmis: TpEmis,
  filialId: string,
  contingencia?: EmissionPrep['contingencia'],
): Record<string, unknown> {
  const now = new Date().toISOString();
  return nfev4Collection.parse({
    numeracao: nNF,
    serie,
    tpEmis,
    estado: ESTADO_NFE.enviando,
    filialId,
    chave: null,
    idLote: String(idLote),
    infNFe: null,
    xml_nfe_proc: null,
    xml_epec_proc: null,
    xml_assinado: null,
    nRec: null,
    retries: 0,
    cStat: null,
    xMotivo: null,
    data_emissao: now,
    data_autorizacao: null,
    dataContingencia: contingencia?.dhCont?.toISOString() ?? null,
    justificativaContingencia: contingencia?.xJust ?? null,
    error: null,
    ultima_modificacao: now,
  });
}

/**
 * Batch allocation for an entire (filial, ≤20-pedido) chunk in ONE
 * Firestore transaction — **allocation only** (no generate/sign; those run
 * per-pedido OUTSIDE the tx so one pedido's known-class failure can't sink
 * the chunk, and no RSA work lengthens the tx). Mirrors the Flutter batch flow
 * (`.old/packages/pedido_nfe/lib/src/tasks.dart:255-285`):
 *
 *   1. read `NFeConfig` once + every pedido's nfev4 doc;
 *   2. classify — bloqueada → skip (jaAprovadas bucket); existing
 *      non-bloqueada doc → reuse its numeração; absent → fresh. A member
 *      that would reuse or go fresh but carries a pre-flight `buildError`
 *      (#506) is failed HERE instead, before it is counted — it burns no nNF
 *      and gets no placeholder. Skip and stored-bytes members ignore it:
 *      they never generate, so the live config cannot fail them;
 *   3. bulk-allocate contiguous `nNF` for **exactly the fresh count** (the
 *      `proxima_numeracao_batch_transaction` technique) — skip/reuse burn
 *      no slot, so no `inutNFe` gap;
 *   4. advance the counter once and write a placeholder doc per FRESH
 *      pedido (anti-loss anchor). Reuse pedidos keep their existing doc,
 *      stamped with this chunk's idLote (#1675), until 4b's idLote-guarded
 *      write (`gravarAncoraDoLote`) replaces it with the regenerated NF-e.
 *      A doc under a live send reservation (`envioEmCurso`) is a skip.
 *
 * A chunk-level throw (missing/invalid NFeConfig) propagates to the
 * caller, which cascades it to every pedido when its class is known
 * (`toEmitError`) and otherwise rejects the whole batch. Per-pedido
 * generate/sign failures are handled by the caller, not here.
 */
export async function runChunkAllocateTx(
  fs: Firestore,
  filialId: string,
  group: ReadonlyArray<BatchMemberPrep>,
): Promise<{ members: ChunkMember[]; idLote: number }> {
  const nfeConfigRef = nfeConfigCollection.docRef(fs, { filialId }, DEFAULT_NFE_CONFIG_DOC_ID);
  return fs.runTransaction(async (tx) => {
    // Reads first (Firestore rule): config once + every nfev4 doc.
    const cfgSnap = await tx.get(nfeConfigRef);
    if (!cfgSnap.exists) throw new NFeConfigNotFoundError(filialId);
    const cfg = nfeConfigSchema.parse(cfgSnap.data()) as NFeConfig;
    const existingSnaps = await Promise.all(group.map((sp) => tx.get(sp.prep.nfeRef)));

    const idLote = cfg.idLote + 1;
    const members: ChunkMember[] = [];
    const placeholders: Array<{
      ref: FirebaseFirestore.DocumentReference;
      data: Record<string, unknown>;
    }> = [];
    // Crash-window (#396) docs get the shared idLote stamped in THIS tx —
    // atomic with the counter advance, mirroring the single-pedido path — with
    // the send reservation (#1675): no 4b write follows for them.
    const storedStamps: FirebaseFirestore.DocumentReference[] = [];
    // Reuse (regenerate) members get the shared idLote too, but NO reservation
    // (#1675): 4b's anchor write is guarded on this idLote, so a single emit
    // that claims the doc between 4a and 4b wins; and a member whose 4b
    // generate/sign fails must stay re-emittable at once.
    const reuseStamps: FirebaseFirestore.DocumentReference[] = [];
    const agora = nowMicros();
    // Fresh pedidos take contiguous nNFs off `numeracao_atual`; skip/reuse
    // pedidos consume none (Flutter `pedidosSemNota` parity).
    let freshCount = 0;

    for (let i = 0; i < group.length; i++) {
      const sp = group[i]!;
      const snap = existingSnaps[i]!;
      const existing = snap.exists ? (snap.data() as NotaFiscalEletronica) : null;

      // Approved EPECs never re-ride a lote — the batch reports the persisted
      // state; the pendentes poller (or a single-pedido emit) transmits them.
      if (existing?.estado === ESTADO_NFE.epecAprovado) {
        members.push({ skip: true, pedidoId: sp.pedidoId, prep: sp.prep, existing });
        continue;
      }
      // A closed slot (`slotEncerrado`, see runAllocateGenerateSignTx) never
      // rides a lote: no reuse stamp, no regenerate — reported as is.
      if (existing && (slotEncerrado(existing) || epecPendenteDeConciliacao(existing))) {
        members.push({ skip: true, pedidoId: sp.pedidoId, prep: sp.prep, existing });
        continue;
      }
      // In-flight with a saved receipt → definitely sent (even if cStat is
      // null after a crash). Skip re-send; the reconciler confirms by recibo
      // (#77). Terminal rejeitada/error docs (not enviando/aguardandoResposta)
      // keep their fix-and-resend path.
      if (
        existing &&
        existing.nRec &&
        (existing.estado === ESTADO_NFE.enviando ||
          existing.estado === ESTADO_NFE.aguardandoResposta)
      ) {
        members.push({ skip: true, pedidoId: sp.pedidoId, prep: sp.prep, existing });
        continue;
      }
      // A send is in progress on this doc (#1675, see runAllocateGenerateSignTx)
      // — never ride it in this lote: reported with its live state, no número
      // consumed, no stamp.
      if (existing && envioEmCurso(existing, agora)) {
        members.push({ skip: true, pedidoId: sp.pedidoId, prep: sp.prep, existing });
        continue;
      }
      // Crash-window doc (#396) — see isCrashWindowAnchor: ride this chunk
      // with the STORED signed bytes (no regenerate/re-sign; no nNF consumed).
      if (isCrashWindowAnchor(existing)) {
        members.push({
          skip: false,
          reuseStored: true,
          pedidoId: sp.pedidoId,
          prep: sp.prep,
          chave: existing.chave,
          signedXml: existing.xml_assinado,
        });
        storedStamps.push(sp.prep.nfeRef);
        continue;
      }
      // Tribute pre-flight verdict (#506) — checked only NOW, after every
      // branch that never generates, and before this member is counted into
      // `freshCount` / `placeholders`: an unbuildable fresh or reuse member
      // would otherwise take an nNF (and a chave-less placeholder) that 4b's
      // generation then throws on.
      if (sp.buildError != null) {
        members.push({
          skip: true,
          pedidoId: sp.pedidoId,
          prep: sp.prep,
          buildError: sp.buildError,
        });
        continue;
      }

      const reuse = existing != null;
      const nNF = reuse ? existing.numeracao : cfg.numeracao_atual + 1 + freshCount;
      const serie = reuse ? existing.serie : cfg.serie;
      const existingChave = reuse ? existing.chave : null;
      if (reuse) {
        reuseStamps.push(sp.prep.nfeRef);
      } else {
        freshCount += 1;
        // Anchor the consumed numeração now; the generated + signed NF-e
        // overwrites this placeholder outside the tx.
        placeholders.push({
          ref: sp.prep.nfeRef,
          data: buildPlaceholderNfeDoc(
            nNF,
            serie,
            idLote,
            sp.prep.tpEmis,
            sp.prep.bundle.filialId,
            sp.prep.contingencia,
          ),
        });
      }
      members.push({
        skip: false,
        pedidoId: sp.pedidoId,
        prep: sp.prep,
        nNF,
        serie,
        existingChave,
      });
    }

    // Writes: advance the counter once for the whole chunk, then anchor
    // each fresh pedido. Reuse pedidos keep their numeração, so only the
    // fresh count advances `numeracao_atual`.
    tx.set(
      nfeConfigRef,
      nfeConfigCollection.parse({
        ...cfg,
        numeracao_atual: cfg.numeracao_atual + freshCount,
        idLote,
        timestamp: new Date().toISOString(),
      }),
    );
    for (const p of placeholders) tx.set(p.ref, p.data);
    for (const ref of storedStamps) {
      tx.set(ref, loteStampMerge(idLote, envioEmCursoAte(agora)), { merge: true });
    }
    for (const ref of reuseStamps) tx.set(ref, loteStampMerge(idLote), { merge: true });

    return { members, idLote };
  });
}

/**
 * Phase 3 of the emit cycle for ONE chave of a SYNC lote (indSinc '1'):
 * audit-log + outcome + recovery branches + `<nfeProc>` build + persist.
 * Serves `emitirPedido`, a batch chunk that shrank to one member
 * (`processChunk` 4e) and the pós-EPEC transmission (`transmitirPosEpec`).
 *
 * **Our protocol is found by STRICT chave equality** (#1654 §1):
 * `protNFeForChave` when the caller already matched it (4e indexes the reply
 * by `chNFe`), else `retEnvi.protNFe` only when its `infProt.chNFe` is this
 * chave. A protNFe for ANY other chave — a near-miss digit included — is
 * ignored with a warning, never applied as ours.
 *
 * **A reply with no protocol for the chave and no `infRec`** carries no verdict
 * for this NF-e and no receipt to consult by: it takes #512's no-receipt
 * disposition (`persistirDisposicaoSemRecibo` → `patchForLoteSemRecibo`),
 * written under the lote guard, exactly as a batch member would — a FRESH
 * NF-e (`origem 'gerados'`) refused by the lote is `rejeitada` (656 → `error`),
 * a #396 crash-window one (`'armazenados'`) stays an anchor, and a per-NF-e
 * verdict at lote level (100/101/102…) or an anomaly leaves it `enviando`:
 * never a final estado without a protocol. The one exception is a lote-level
 * duplicidade (204/205/218/539/635): with a single member there is no
 * fan-out and no reply smeared over N members (the two reasons #512 defers to
 * the sweep), so it keeps its inline recovery — 539 → `recover539IfNeeded`,
 * an `[nRec:]` marker → `consReciNFe`, otherwise ONE `consSitNFe` read through
 * the reconcile's recovery table (`classificarConsSitDeRecuperacao`, keyed by
 * `motivoPorChave`): a final answer is applied; "still queued" (635 + 217) or
 * an unavailable service leaves a #396 anchor (`aguardandoResposta`, no
 * `nRec`, no proc, nothing enqueued); anything else — a protNFe for another
 * chave included — is a BLOCKING terminal (`terminalBloqueante`: 104 inside a
 * 104 reply, else 103). OUR protNFe carrying a duplicidade (204/205/218/635)
 * or a 106, with no `[nRec:]` marker, takes the same consult through the same
 * table — our 204 inside a 104 + consSit 217 is a blocking `error` 104, never
 * `rejeitada` — while a FINAL protNFe of ours is applied as before. Those
 * three dispositions are written under the same lote guard as the no-receipt
 * one, so a doc a concurrent emit re-stamped, or one that went final, is
 * reported `reused` with its live state instead.
 *
 * Since #1675 EVERY write here is under that guard — the main outcome too
 * (proc swap and a recovered 539's chave swap in the same write): the idLote
 * is this run's claim token, so a run that outlived its send reservation while
 * another emit retransmitted the doc never overwrites that run's doc, and a
 * refused degraded-async 103 enqueues nothing.
 *
 * `origem 'pos-epec'` keeps today's handling byte for byte: the reply's
 * protNFe is applied as before, and a duplicidade's consSit is read by the
 * plain state machine (a pós-EPEC follow-up, #1730). Its writes are owned by
 * the idLote `transmitirPosEpec`'s claim stamped (#1675).
 */
export async function applyAutorizadoOutcome(args: {
  fs: Firestore;
  rt: NFeRuntime;
  /** Only ids are needed — the pós-EPEC transmit calls in without a full bundle. */
  bundle: Pick<PedidoBundle, 'pedidoId' | 'filialId'>;
  nfeRef: FirebaseFirestore.DocumentReference;
  chave: string;
  signedXml: string;
  idLote: number;
  tpEmis: TpEmis;
  retEnvi: Awaited<ReturnType<typeof autorizarLote>>;
  /** Pre-stringified `retEnvi`, cached once per chunk by the batch path. */
  retEnviJson?: string;
  /** Our protocol when the caller already matched it by `chNFe` (4e), else `null`. */
  protNFeForChave: NonNullable<Awaited<ReturnType<typeof autorizarLote>>['protNFe']> | null;
  /** `'1'` (sync, single NFe) or `'0'` (async, batch). */
  indSinc: '0' | '1';
  /** Where `signedXml` came from — decides a reply with no protocol and no receipt (#1654 §1). */
  origem: OrigemDosBytes;
  /** Cloud Tasks scheduler — enqueues a reconcile task if the outcome lands async. */
  scheduler?: TaskScheduler;
}): Promise<EmitResult> {
  const { fs, rt, bundle, nfeRef, chave, signedXml, idLote, tpEmis, retEnvi, indSinc } = args;
  const scheduler = args.scheduler ?? noopTaskScheduler;

  // Audit-log the SOAP round-trip BEFORE running the state machine — so
  // nRec is durable even if anything below this line crashes.
  await enviNfeCollection(fs, bundle.filialId).add(
    buildEnviNFeMsgFromLote({
      chave,
      idLote,
      tpEmis,
      signedXml,
      retEnvi,
      retEnviJson: args.retEnviJson,
      indSinc,
    }),
  );

  // pós-EPEC keeps today's reading of the reply, byte for byte.
  const legado = args.origem === 'pos-epec';
  // Our protocol, by STRICT chave equality — a protNFe for another chave (a
  // near-miss digit included) is never applied as ours.
  const protNosso =
    args.protNFeForChave ??
    (legado
      ? (retEnvi.protNFe ?? null)
      : retEnvi.protNFe?.infProt.chNFe === chave
        ? retEnvi.protNFe
        : null);
  if (!legado && protNosso == null && retEnvi.protNFe != null) {
    console.warn(
      `[nfe/orchestrator] chave ${chave}: retEnviNFe cStat=${retEnvi.cStat} carries a ` +
        `protNFe for chave ${retEnvi.protNFe.infProt.chNFe} — not this NF-e's, ignored`,
    );
  }
  // No protocol for this chave and no receipt: the reply says nothing about
  // this NF-e and leaves nothing to consult by recibo — #512's disposition,
  // under the lote guard. A lote-level duplicidade keeps the inline recovery
  // below: one member means no fan-out and no smear.
  const duplicidadeDoLote =
    isCStat(retEnvi.cStat) && classifyCStat(retEnvi.cStat) === 'duplicidade';
  if (!legado && protNosso == null && retEnvi.infRec == null && !duplicidadeDoLote) {
    return persistirDisposicaoSemRecibo({
      fs,
      nfeRef,
      pedidoId: bundle.pedidoId,
      chave,
      retEnvi,
      idLote,
      storedBytes: args.origem === 'armazenados',
    });
  }

  // Derive the initial outcome — from our protocol when there is one,
  // otherwise from the lote-level retEnvi with any foreign protNFe dropped.
  let outcome: SefazOutcome = protNosso
    ? outcomeFromInfProt(protNosso.infProt)
    : outcomeFromRetEnviNFe({ ...retEnvi, protNFe: undefined });
  let patch = applyOutcome({ estado: ESTADO_NFE.enviando, retries: 0 }, outcome);
  // The chave that ends up on the result (and on the nfev4 doc) may
  // change during a cStat=539 recovery: the "real" NF-e at SEFAZ lives
  // under a different chave (the one in xMotivo's [chNFe:...] marker).
  let finalChave = chave;
  // Capture the authoritative SEFAZ protocol object for our chave —
  // populated for the happy path and re-assigned for each recovery
  // branch that surfaces one. Used at the end to build `<nfeProc>`.
  // Left as `null` for 539 (chave swap) since our local signedXml
  // doesn't match the recovered protocol's chNFe.
  let protNFeRaw: typeof retEnvi.protNFe | null = protNosso;
  // Set when the recovery table leaves an anchor or a blocking terminal: those
  // dispositions are written under the lote guard, like the no-receipt one.
  let gravacaoGuardada = false;

  // Duplicidade / lote-not-found → query SEFAZ for the real status.
  if (patch.action === 'recover-via-consulta') {
    if (outcome.cStat === '539') {
      // Writes nothing: its chave swap rides the persist below (#1654 §2d).
      const recovered = await recover539IfNeeded({
        fs,
        bundle,
        rt,
        tpEmis,
        outcome,
        patch,
      });
      patch = recovered.patch;
      if (recovered.chaveOverride) finalChave = recovered.chaveOverride;
      protNFeRaw = null;
    } else if (patch.nRec) {
      const consReciCall: SefazCall = sefazCallFor(rt, tpEmis, 'NfeRetAutorizacao');
      const retRec = await consultarLote(consReciCall, { nRec: patch.nRec });
      await enviNfeCollection(fs, bundle.filialId).add(
        buildEnviNFeMsgFromConsulta({ chave, nRec: patch.nRec, ret: retRec, tpEmis }),
      );
      protNFeRaw = retRec.protNFe?.find((p) => p.infProt.chNFe === chave) ?? null;
      outcome = outcomeFromConsReci(retRec, chave);
      patch = applyOutcome({ estado: patch.estado, retries: patch.retries }, outcome);
    } else {
      const consSitCall: SefazCall = sefazCallFor(rt, tpEmis, 'NfeConsultaProtocolo');
      const retSit = await consultarSituacaoNFe(consSitCall, { chave });
      await enviNfeCollection(fs, bundle.filialId).add(
        buildEnviNFeMsgFromConsulta({ chave, nRec: null, ret: retSit, tpEmis }),
      );
      const sit = outcomeFromRetConsSit(retSit);
      // Why we consult by chave keys the reconcile's recovery table (#1654):
      // a duplicidade, a 635 still queued, a 106 inside our protNFe. `null`
      // only for pós-EPEC, which keeps the plain state machine.
      const motivo = legado ? null : motivoPorChave(outcome.cStat);
      const chNFeDoProt = retSit.protNFe?.infProt.chNFe ?? null;
      const consSit = `consulta por chave: cStat ${sit.cStat} — ${sit.xMotivo}`;
      if (motivo == null) {
        protNFeRaw = retSit.protNFe ?? null;
        outcome = sit;
        patch = applyOutcome({ estado: patch.estado, retries: patch.retries }, outcome);
      } else if (chNFeDoProt != null && chNFeDoProt !== chave) {
        // Strict equality, as in the reconcile: never applied as ours.
        protNFeRaw = null;
        patch = terminalBloqueante(
          patch,
          retEnvi.cStat,
          `consulta por chave devolveu protNFe de outra chave (${chNFeDoProt}) — ` +
            'verificar manualmente',
        );
        gravacaoGuardada = true;
      } else {
        switch (classificarConsSitDeRecuperacao(sit.cStat, motivo)) {
          case 'resolvida':
            protNFeRaw = retSit.protNFe ?? null;
            outcome = sit;
            patch = applyOutcome({ estado: patch.estado, retries: patch.retries }, outcome);
            break;
          case 'pendente':
          case 'indisponivel':
            // Nothing to apply: a #396 anchor (no receipt, no proc, nothing
            // enqueued) — the sweep consults it again, and a re-emit
            // retransmits the same stored bytes.
            protNFeRaw = null;
            patch = {
              ...patch,
              estado: ESTADO_NFE.aguardandoResposta,
              retries: 0,
              nRec: null,
              xMotivo: `${patch.xMotivo} | ${consSit}`,
            };
            gravacaoGuardada = true;
            break;
          case 'sem-resolucao':
            // BLOCKING: 104 inside a 104 reply, else 103 — the número may be
            // held under another chave, so it must not be re-emitted over.
            protNFeRaw = null;
            patch = terminalBloqueante(patch, retEnvi.cStat, `${consSit} — verificar manualmente`);
            gravacaoGuardada = true;
            break;
        }
      }
    }
  }

  if (gravacaoGuardada) {
    return persistirGuardadoPeloLote({
      fs,
      nfeRef,
      pedidoId: bundle.pedidoId,
      chave,
      patch,
      idLote,
    });
  }

  // Build the `<nfeProc>` envelope when SEFAZ authorized the NF-e and we
  // still have the matching local signedXml (no chave swap). The digest-safe
  // stitch (#396, via `buildProcForAuthorizedOutcome`) refuses to pair the
  // protocol with bytes it did not authorize (e.g. a duplicidade recovery
  // after a pre-fix retry regenerated the anchor); 'unknown' (absent digVal /
  // unextractable digest) never blocks the normal path.
  const nfeProcXml = buildProcForAuthorizedOutcome({
    cStat: patch.cStat,
    chaveMatches: finalChave === chave,
    signedXml,
    prot: protNFeRaw,
    logTag: 'nfe/orchestrator',
    chave,
  });

  // A recovered 539's chave swap rides this same write — atomic with the
  // outcome, never a separate write landing first (#1654 §2d). A proc and a
  // swap never meet: a swap forces `chaveMatches: false`. The write is owned by
  // THIS run's idLote (#1675): a run a newer claim superseded mid-SOAP — its
  // reservation expired and another emit retransmitted — reports the live doc
  // instead of overwriting it, and swaps nothing.
  const resultado = await persistirGuardadoPeloLote({
    fs,
    nfeRef,
    pedidoId: bundle.pedidoId,
    chave: finalChave,
    patch,
    extras:
      nfeProcXml != null
        ? swapAnchorForProc(nfeProcXml)
        : extrasDaTrocaDeChave(finalChave === chave ? undefined : finalChave),
    idLote,
  });
  if (resultado.reused) return resultado;

  // Degraded async: SEFAZ replied 103 to a (nominally sync) single-pedido send.
  // The doc is now aguardandoResposta with a receipt — hand off to the async
  // reconciler exactly like the batch path (the in-request poll is gone). Only
  // when THIS run's write landed: a refused one left the doc to its owner.
  if (patch.estado === ESTADO_NFE.aguardandoResposta && patch.nRec) {
    await scheduler.enqueueConsulta({
      filialId: bundle.filialId,
      nRec: patch.nRec,
      tpEmis,
      attempt: 0,
      scheduleAtMs: Date.now() + nextConsultaDelayMs(0, patch.tMed),
    });
  }

  return resultado;
}

/**
 * The full emit cycle for a single pedido. Persists `estado='enviando'`
 * BEFORE the SOAP send, then hands the sync reply to `applyAutorizadoOutcome`
 * with where its bytes came from (`runAllocateGenerateSignTx`'s
 * `storedBytes`): generated for this lote, or a #396 crash-window doc's STORED
 * bytes. A reply with our FINAL protocol, or with a receipt, is applied as
 * before; a lote-level duplicidade, and a duplicidade (204/205/218/635) or a
 * 106 inside our protNFe, are recovered inline (one `consultarLote` /
 * `consultarSituacaoNFe`, the consSit read through the reconcile's recovery
 * table, so our 204 + consSit 217 is a blocking `error`, never `rejeitada`); any
 * other reply without our protocol and without a receipt takes #512's
 * no-receipt disposition (#1654 §1) — so a FRESH NF-e refused with
 * 108/109/113/114 is `rejeitada` (the route answers 422), as in the batch path.
 *
 * Composition of the three phase helpers (`prepareEmission`,
 * `runAllocateGenerateSignTx`, `applyAutorizadoOutcome`) — `emitirPedidosLote`
 * uses the same three helpers with one shared `idLote` per chunk.
 */
export async function emitirPedido(
  fs: Firestore,
  baseRt: NFeBaseRuntime,
  pedidoId: string,
  scheduler: TaskScheduler = noopTaskScheduler,
): Promise<EmitResult> {
  safeLog(
    'debug',
    `[nfe/orchestrator] Starting emit cycle for pedidoId '${pedidoId}', runtime ambiente '${baseRt.ambiente}'`,
  );

  const prep = await prepareEmission(fs, baseRt, pedidoId);
  // Per-filial cert: sign + transmit with the filial's own A1 (or the env
  // fallback). `prepareEmission` is cert-free, so deriving here — once the
  // bundle reveals filialId — binds the rest of the cycle to the right cert.
  const rt = await resolveFilialRuntime(fs, baseRt, prep.bundle.filialId);
  const captured = await runAllocateGenerateSignTx(fs, rt, prep);

  if (captured.skip) {
    if ('epecPending' in captured) {
      // Approved EPEC — the emit action becomes "transmit the full NF-e to
      // the home SEFAZ" (same chave, stored xml_assinado).
      safeLog(
        'debug',
        `[nfe/orchestrator] pedido '${pedidoId}' has an approved EPEC — ` +
          'routing into the pós-EPEC full transmission',
      );
      return transmitirPosEpec({
        fs,
        rt,
        filialId: prep.bundle.filialId,
        pedidoId,
        nfeRef: prep.nfeRef,
        nota: captured.existing,
      });
    }
    safeLog(
      'debug',
      `[nfe/orchestrator] pedido '${pedidoId}' has an NFe that must not be re-sent ` +
        `(estado=${captured.existing.estado}, cStat=${captured.existing.cStat}) — ` +
        'returning persisted state without re-emission',
    );
    return existingToEmitResult(pedidoId, prep.nfeRef.id, captured.existing);
  }

  const { chave, signedXml, idLote } = captured;

  // EPEC mode: the NF-e is persisted (anti-loss anchor) but NOT sent to the
  // (down) home SEFAZ — the EPEC summary evento goes to the Ambiente
  // Nacional instead. The full NF-e is transmitted post-outage.
  if (prep.contingencia.modo === CONTINGENCIA_MODO.epec) {
    return enviarEpecParaNota({
      fs,
      rt,
      filialId: prep.bundle.filialId,
      pedidoId,
      nfeRef: prep.nfeRef,
      chave,
      signedXml,
      idLote,
      storedBytes: captured.storedBytes,
    });
  }

  const call: SefazCall = sefazCallFor(rt, prep.tpEmis, 'NfeAutorizacao');

  let retEnvi: TRetEnviNFe;
  try {
    retEnvi = await autorizarLote(call, {
      idLote: String(idLote),
      NFe: [signedXml],
    });
  } catch (e) {
    // No answer from SEFAZ: record it on the anchor and stop — never retried
    // here; the operator re-sends (`registrarEnvioSemResposta`).
    if (!(e instanceof NFeTransportError)) throw e;
    throw await registrarEnvioSemResposta({
      fs,
      filialId: prep.bundle.filialId,
      tpEmis: prep.tpEmis,
      idLote,
      indSinc: '1',
      membros: [{ pedidoId, nfeRef: prep.nfeRef, chave, signedXml }],
      falha: e,
    });
  }
  safeLog(
    'debug',
    `[nfe/orchestrator] autorizarLote cStat=${retEnvi.cStat} nRec=${retEnvi.infRec?.nRec ?? '-'}`,
  );

  return applyAutorizadoOutcome({
    fs,
    rt,
    bundle: prep.bundle,
    nfeRef: prep.nfeRef,
    chave,
    signedXml,
    idLote,
    tpEmis: prep.tpEmis,
    retEnvi,
    protNFeForChave: null,
    indSinc: '1',
    origem: captured.storedBytes ? 'armazenados' : 'gerados',
    scheduler,
  });
}

// ---------------------------------------------------------------------------
// Batch emission — emitirPedidosLote
// ---------------------------------------------------------------------------

/** SEFAZ MOC 7.0 caps a single batch at 50 NF-es. We enforce this at request entry. */
export const MAX_PEDIDOS_PER_BATCH = 50;
/**
 * SEFAZ accepts up to 50 per lote, but Flutter's `gerarNFePedidos`
 * (`.old/packages/pedido_nfe/lib/src/tasks.dart:633`) chunks at 20 per
 * lote for connection reliability + message-size headroom. We mirror
 * that battle-tested limit.
 */
export const MAX_PEDIDOS_PER_CHUNK = 20;

/** Per-pedido failure inside a batch. Distinct shape from EmitResult so callers can branch. */
export interface EmitError {
  readonly pedidoId: string;
  /**
   * The known failure class's literal code (JSON-safe — `NFeBlockedError`,
   * `NFePedidoNotFoundError`, `FirestoreRpcError`, …; `./falhas`). Only a known
   * class ever becomes an EmitError (`toEmitError`, #1654 §3).
   */
  readonly errorCode: string;
  readonly errorMessage: string;
}

export interface BatchEmitResult {
  readonly results: ReadonlyArray<EmitResult | EmitError>;
}

/**
 * Batch emit cycle. Mirrors `emitirPedido` but fans out across one
 * shared idLote per (filial, ≤20-pedido) chunk. A per-pedido failure of a
 * KNOWN class (`toEmitError` → `descreverFalhaConhecida`, the table in
 * `./falhas`) surfaces as an `EmitError` entry in the result array.
 *
 * It throws when an upstream invariant fails (empty input, >50 total
 * pedidos) and — since #1654 §3 — when any member's failure is of an
 * UNKNOWN class: a bug is rethrown (rule 6), never filed as an ordinary
 * per-pedido error, so `POST /emitir-lote` answers 500 and every other
 * member's report in the request is lost with it. What each site leaves
 * behind:
 *  - prep (step 1): nothing is written or sent — ONE bug aborts all ≤50
 *    pedidos, before any chunk runs;
 *  - a chunk that throws before its allocation writes and sends nothing
 *    itself, but the chunks run concurrently and the batch rejects only once
 *    every one has settled: in a batch of more than one chunk (another
 *    filial, or more than 20 pedidos) the others may already have allocated,
 *    persisted their anchors and sent their lotes. Their docs stay consistent
 *    (anchors, or in flight on an nRec the sweep reconciles); only their
 *    reports are lost — true of every site below as well;
 *  - 4b (generate/sign): the chunk's healthy fresh members are already
 *    persisted as unsent #396 anchors (chave + `xml_assinado`, `enviando`,
 *    no `nRec`) under their send reservation (#1675), so once it expires a
 *    re-emit retransmits their stored bytes, and otherwise the backstop
 *    sweep's `consSitNFe` recovers them;
 *  - after the send (4d/4e/EPEC): each member's reply is audited before that
 *    member is persisted, so a member whose write threw is still its
 *    persist-before-send anchor, which the sweep (or a re-emit) recovers — the
 *    state stays consistent; only the report is lost.
 * `apps/web` does not re-POST an emit on a 5xx or a network error (only the
 * pre-send 503, `withNFeRetry`): a re-POST regenerates and RE-SENDS every
 * rejeitada/error member (`runChunkAllocateTx`).
 *
 * Mirror of Flutter's `gerarNFePedidos` at
 * `.old/packages/pedido_nfe/lib/src/tasks.dart:59`: group by filial,
 * sub-chunk at 20, allocate one idLote per chunk, call autorizarLote
 * once per chunk, poll consultarLote for async chunks, apply per-chave
 * outcome.
 */
export async function emitirPedidosLote(
  fs: Firestore,
  rt: NFeBaseRuntime,
  pedidoIds: ReadonlyArray<string>,
  scheduler: TaskScheduler = noopTaskScheduler,
): Promise<BatchEmitResult> {
  if (pedidoIds.length === 0) {
    throw new NFeOrchestratorError('emitirPedidosLote: pedidoIds is empty');
  }
  if (pedidoIds.length > MAX_PEDIDOS_PER_BATCH) {
    throw new NFeOrchestratorError(
      `emitirPedidosLote: ${pedidoIds.length} pedidos exceeds MAX_PEDIDOS_PER_BATCH (${MAX_PEDIDOS_PER_BATCH})`,
    );
  }
  safeLog(
    'debug',
    `[nfe/orchestrator] Batch emit starting — ${pedidoIds.length} pedido(s), ambiente '${rt.ambiente}'`,
  );

  // 1. Prepare every pedido in parallel. prepareEmission failures of a known
  //    class (NFeBlockedError, NFePedidoNotFoundError, NFeMissingImpostoError,
  //    NFeOrchestratorError, …) become per-pedido EmitError entries — the
  //    pedido never reaches a lote; any other class aborts the whole batch
  //    here, before anything is allocated. The tribute pre-flight (#506) runs here
  //    too, but its NFeOrchestratorError is CARRIED, not thrown: only the
  //    chunk transaction knows whether the member would generate at all.
  // One read context for the whole batch — dedups the shared filial /
  // operação / regras reads and shares one imposto resolver per
  // operacaoId across all pedidos (PR-δ).
  const ctx = createBatchReadContext();
  const preps = await Promise.allSettled(
    pedidoIds.map(async (pedidoId): Promise<BatchMemberPrep> => {
      const prep = await prepareEmission(fs, rt, pedidoId, ctx);
      return { prep, pedidoId, buildError: tributePreflight(prep) };
    }),
  );
  const results: Array<EmitResult | EmitError> = [];
  const successPreps: BatchMemberPrep[] = [];
  preps.forEach((p, i) => {
    const pedidoId = pedidoIds[i]!;
    if (p.status === 'rejected') {
      results.push(toEmitError(pedidoId, p.reason));
    } else {
      successPreps.push(p.value);
    }
  });
  if (successPreps.length === 0) return { results };

  // 2. Group by filialId — each filial has its own NFeConfig + idLote
  //    counter. Mirrors the Flutter outer loop at tasks.dart:134.
  const groups = new Map<string, BatchMemberPrep[]>();
  for (const sp of successPreps) {
    const filialId = sp.prep.bundle.filialId;
    const arr = groups.get(filialId) ?? [];
    arr.push(sp);
    groups.set(filialId, arr);
  }

  // 3. Sub-chunk each filial group into runs of ≤20 (Flutter parity).
  const chunks: Array<{ filialId: string; group: BatchMemberPrep[] }> = [];
  for (const [filialId, group] of groups) {
    for (let i = 0; i < group.length; i += MAX_PEDIDOS_PER_CHUNK) {
      chunks.push({
        filialId,
        group: group.slice(i, i + MAX_PEDIDOS_PER_CHUNK),
      });
    }
  }
  safeLog(
    'debug',
    `[nfe/orchestrator] Batch fan-out: ${groups.size} filial(is) × ${chunks.length} chunk(s)`,
  );

  // 4. Process each chunk in parallel. Chunk-level failures of a known class
  //    (e.g. NFeConfig missing) cascade to every pedido in that chunk; any
  //    other class — from any chunk — rejects the batch once every chunk has
  //    settled.
  const chunkResults = await Promise.allSettled(
    chunks.map((c) => processChunk(fs, rt, c.filialId, c.group, scheduler)),
  );
  chunkResults.forEach((cr, i) => {
    const chunk = chunks[i]!;
    if (cr.status === 'rejected') {
      for (const sp of chunk.group) {
        results.push(toEmitError(sp.pedidoId, cr.reason));
      }
    } else {
      for (const r of cr.value) results.push(r);
    }
  });
  return { results };
}

/**
 * How long a #396 crash-window member waits, after a lote-level cStat=656,
 * before the backstop sweep may consult it: the ~1h per-(CNPJ, IP) "consumo
 * indevido" throttle window (`packages/integrations/nfe/src/state/consumo-indevido.ts`
 * header) — `.claude/skills/nfe/references/cstat-rejeicoes.md` §656, step 3
 * (wait before the next call). A consult inside the window only earns another
 * 656. Stamped as `proximaConsultaEm` (µs) via `persistPatchUnlessFinal`'s extras.
 */
export const CONSUMO_INDEVIDO_ESPERA_MS = 60 * 60_000;

/** What `patchForLoteSemRecibo` decides for one lote member. */
export interface LoteSemReciboPatch {
  readonly patch: NFeStatePatch;
  /**
   * Explicit wait (ms) before the backstop sweep may consult the member, or
   * `null` to keep `buildPersistData`'s own pacing: task delay + grace for an
   * `aguardandoResposta` patch, and a `null` `proximaConsultaEm` for any other
   * estado — which takes a FINAL one (`rejeitada`/`error`) out of the scan, but
   * leaves an `enviando` one to the sweep's due-fallback (`isStuckEnviando`),
   * which picks it up once its `ultima_modificacao` is
   * `DEFAULT_STUCK_TIMEOUT_MS` old (#1653).
   */
  readonly consultaDelayMs: number | null;
}

/**
 * Patch for ONE NF-e of a lote whose `retEnviNFe` came back WITHOUT `infRec`:
 * every member of an async lote (indSinc='0', #512), and the one NF-e of a
 * sync lote whose reply also carries no `protNFe` for it (#1654 §1 —
 * `applyAutorizadoOutcome`; a lote-level duplicidade excepted). SEFAZ answered
 * but issued no receipt, so there is nothing to consult by recibo. XSD
 * `TRetEnviNFe` makes `infRec` optional for exactly this — only a received
 * lote (103) carries it; any other cStat means the lote itself was refused
 * (`.claude/skills/nfe/references/webservices.md:111`).
 *
 * Built from the LOTE cStat/xMotivo with `nRec`/`tMed` always null — NOT via
 * `outcomeFromRetEnviNFe`, which prefers `retEnvi.protNFe` (the XSD allows one,
 * so it would smear a single protocol over every member) and lifts `nRec` from
 * an xMotivo `[nRec:…]` marker (a possibly FOREIGN receipt, which would route
 * the doc into another lote's reconcile). Neither is read here.
 *
 * A cStat that is not `TStat`-shaped (`isCStat`: `[0-9]{3,4}`, so an empty
 * `<cStat/>` or non-numeric text, which `classifyCStat` would file under the
 * generic `rejeitada`) is not a SEFAZ verdict at all: an anomaly,
 * decided BEFORE classification. Otherwise an EXHAUSTIVE switch over
 * `classifyCStat` — a new `CStatCategory` fails typecheck in the `never`
 * default — because the global state machine is right for per-NF-e replies
 * and wrong for this one:
 *  - a per-NF-e verdict (100/150, 101/151, 102, 110/301/302) or an anomaly
 *    (104, 107, duplicidade, a malformed cStat) as the LOTE cStat says nothing
 *    about any member: the doc stays `enviando` with the cStat recorded —
 *    never `aprovada` without a proc, never a número-reusing `rejeitada`. A
 *    re-emit then either reports it (a `STATUS_BLOQUEADORES` cStat — 100/101/
 *    102/104/150/151 — stops it at `slotEncerrado`) or retransmits the SAME
 *    stored bytes as a #396 crash-window anchor (every other one); it never
 *    regenerates. The doc has no `proximaConsultaEm`, so the sweep's
 *    due-fallback (`isStuckEnviando`) picks it up once its
 *    `ultima_modificacao` is `DEFAULT_STUCK_TIMEOUT_MS` old (#1653), and its
 *    consSit learns the real status. Deferring to the sweep is deliberate:
 *    inline recovery for an N-member lote is an N-call consult fan-out inside
 *    the request — the #77 consumo-indevido vector — and one lote reply would
 *    be read as N verdicts. The sync path defers the same way; only its
 *    lote-level duplicidade, one member and one call, keeps
 *    `applyAutorizadoOutcome`'s INLINE consult;
 *  - 103/105/106 → `aguardandoResposta`, paced by `buildPersistData` (103/105
 *    are bloqueadores too: see `isCrashWindowAnchor`);
 *  - a lote refusal is CONCLUSIVE for a FRESH member (its bytes were never
 *    sent before, so the número is free): paralisado (108/109/113/114) and
 *    rejections → `rejeitada`, whose re-emit reuses numeração/série/cNF;
 *    656 → `error`;
 *  - …but NOT for a #396 crash-window member (`storedBytes`): an earlier
 *    transmission of those exact bytes may already be authorized, and a
 *    `rejeitada`/`error` doc takes the REGENERATE branch on the next emit,
 *    overwriting the anchor. Any refusal keeps it an anchor
 *    (`aguardandoResposta`, no nRec); on 656 its consult waits
 *    `CONSUMO_INDEVIDO_ESPERA_MS`.
 */
export function patchForLoteSemRecibo(
  retEnvi: Pick<TRetEnviNFe, 'cStat' | 'xMotivo'>,
  opts: { readonly storedBytes: boolean },
): LoteSemReciboPatch {
  const base = applyOutcome(
    { estado: ESTADO_NFE.enviando, retries: 0 },
    { cStat: retEnvi.cStat, xMotivo: retEnvi.xMotivo, nRec: null, tMed: null },
  );
  const ancora: NFeStatePatch = {
    ...base,
    estado: ESTADO_NFE.aguardandoResposta,
    retries: 0,
    action: 'recover-via-consulta',
  };
  const emVoo: NFeStatePatch = {
    ...base,
    estado: ESTADO_NFE.enviando,
    retries: 0,
    action: 'recover-via-consulta',
  };
  // Before the switch: `classifyCStat('')` / `('abc')` is 'rejeitada', which
  // would make a FRESH member número-reusing on a reply that says nothing.
  if (!isCStat(retEnvi.cStat)) {
    return { patch: emVoo, consultaDelayMs: null };
  }
  const categoria = classifyCStat(retEnvi.cStat);
  switch (categoria) {
    case 'autorizada':
    case 'cancelada':
    case 'inutilizada':
    case 'denegada':
    case 'lote-processado':
    case 'servico-em-operacao':
    case 'duplicidade':
      return { patch: emVoo, consultaDelayMs: null };
    case 'lote-recebido':
    case 'lote-pendente':
    case 'lote-nao-localizado':
      return { patch: base, consultaDelayMs: null };
    case 'servico-paralisado':
      return {
        patch: opts.storedBytes
          ? ancora
          : { ...base, estado: ESTADO_NFE.rejeitada, action: 'done-rejected' },
        consultaDelayMs: null,
      };
    case 'consumo-indevido':
      return opts.storedBytes
        ? { patch: { ...ancora, action: 'backoff' }, consultaDelayMs: CONSUMO_INDEVIDO_ESPERA_MS }
        : { patch: base, consultaDelayMs: null };
    case 'rejeitada-schema':
    case 'rejeitada-certificado':
    case 'rejeitada-ambiente':
    case 'rejeitada':
      return { patch: opts.storedBytes ? ancora : base, consultaDelayMs: null };
    default: {
      const _exhaustive: never = categoria;
      throw new NFeOrchestratorError(
        `patchForLoteSemRecibo: categoria de cStat não tratada '${String(_exhaustive)}'`,
      );
    }
  }
}

/**
 * Persist one emit-path write that answers this run's SEFAZ round-trip, under
 * THIS lote's guard (`persistPatchUnlessFinal` with `expectedIdLote`), and
 * report it. The idLote is the run's claim token (#1675): during the SOAP call
 * the doc carries the run's send reservation, but a run that outlives it — or
 * one whose doc went final — may find the doc re-stamped by another lote that
 * retransmitted it. The guard re-derives both from `tx.get` and skips the write
 * (root `CLAUDE.md` rule 7), and the result is the doc's live truth instead —
 * as `reused: true` (`recusaToEmitResult`, the `existingToEmitResult`
 * precedent): that state was written by ANOTHER run, so apps/web's
 * `classifyEmitResult` must never count, say, a concurrent emit's `aprovada` as
 * THIS run's success. A missing doc throws (`NFeDocAusenteError`, an
 * `NFeOrchestratorError`) and nothing is written.
 *
 * Callers: every write of `applyAutorizadoOutcome` — the main outcome (proc
 * swap / recovered 539 swap in `extras`, #1675) and the anchor /
 * blocking-terminal dispositions of its inline recovery by chave (#1654 §1) —
 * {@link persistirDisposicaoSemRecibo} (#512, #1654 §1) and each member of a
 * chunk's async 103 hand-off (#1675). `chave` is the one this run ends with (a
 * recovered 539's included); the reported `nRec` is the patch's own.
 */
async function persistirGuardadoPeloLote(a: {
  readonly fs: Firestore;
  readonly nfeRef: FirebaseFirestore.DocumentReference;
  readonly pedidoId: string;
  readonly chave: string;
  readonly patch: NFeStatePatch;
  readonly extras?: Record<string, unknown>;
  readonly idLote: number;
}): Promise<EmitResult> {
  const { fs, nfeRef, pedidoId, chave, patch, idLote } = a;
  const r = await persistPatchUnlessFinal(fs, nfeRef, patch, a.extras, {
    expectedIdLote: String(idLote),
  });
  if (r.written) {
    return {
      nfeId: nfeRef.id,
      pedidoId,
      estado: patch.estado,
      chave,
      nRec: patch.nRec,
      cStat: patch.cStat,
      xMotivo: patch.xMotivo,
      reused: false,
    };
  }
  safeLog(
    'debug',
    `[nfe/orchestrator] lote ${idLote}: ${nfeRef.path} changed mid-flight ` +
      `(estado=${r.estadoAtual}) — reply not persisted, reporting the live doc`,
  );
  return recusaToEmitResult(pedidoId, nfeRef.id, chave, r);
}

/**
 * The #512 no-receipt disposition of ONE NF-e (`patchForLoteSemRecibo`, with
 * its explicit wait stamped as `proximaConsultaEm`), persisted under this
 * lote's guard ({@link persistirGuardadoPeloLote}). Shared by every member of
 * an async lote reply without `infRec` (`persistLoteSemRecibo`) and by the sync
 * path's reply without our protNFe and without `infRec`
 * (`applyAutorizadoOutcome`, #1654 §1) — one table, one guarded write.
 * `storedBytes`: the NF-e was sent with a #396 crash-window doc's STORED bytes.
 */
async function persistirDisposicaoSemRecibo(a: {
  readonly fs: Firestore;
  readonly nfeRef: FirebaseFirestore.DocumentReference;
  readonly pedidoId: string;
  readonly chave: string;
  readonly retEnvi: Pick<TRetEnviNFe, 'cStat' | 'xMotivo'>;
  readonly idLote: number;
  readonly storedBytes: boolean;
}): Promise<EmitResult> {
  const { patch, consultaDelayMs } = patchForLoteSemRecibo(a.retEnvi, {
    storedBytes: a.storedBytes,
  });
  const extras =
    consultaDelayMs != null
      ? { proximaConsultaEm: nowMicros() + consultaDelayMs * 1000 }
      : undefined;
  return persistirGuardadoPeloLote({
    fs: a.fs,
    nfeRef: a.nfeRef,
    pedidoId: a.pedidoId,
    chave: a.chave,
    patch,
    extras,
    idLote: a.idLote,
  });
}

/**
 * Persist the #512 no-infRec outcome on every lote member — one guarded write
 * each ({@link persistirDisposicaoSemRecibo}, with this chunk's idLote), each
 * member reporting its own write or the doc's live truth. Per-member
 * isolation: SEFAZ has already answered and the reply is audited per chave, so
 * one failed write of a known class (a Firestore RPC failure included) fails
 * only its pedido; any other class fails the batch (`toEmitError`) once every
 * member's write has settled.
 */
async function persistLoteSemRecibo(args: {
  readonly fs: Firestore;
  readonly toSend: ReadonlyArray<{ prep: EmissionPrep; pedidoId: string; chave: string }>;
  /** nfev4 paths of the #396 crash-window members (sent with their STORED bytes). */
  readonly storedPaths: ReadonlySet<string>;
  readonly retEnvi: TRetEnviNFe;
  readonly idLote: number;
}): Promise<Array<EmitResult | EmitError>> {
  const { fs, toSend, storedPaths, retEnvi, idLote } = args;
  if (retEnvi.protNFe) {
    console.warn(
      `[nfe/orchestrator] lote ${idLote}: retEnviNFe cStat=${retEnvi.cStat} carries a ` +
        `protNFe but no infRec — protNFe ignored for all ${toSend.length} member(s)`,
    );
  }
  const settled = await Promise.allSettled(
    toSend.map((s) =>
      persistirDisposicaoSemRecibo({
        fs,
        nfeRef: s.prep.nfeRef,
        pedidoId: s.pedidoId,
        chave: s.chave,
        retEnvi,
        idLote,
        storedBytes: storedPaths.has(s.prep.nfeRef.path),
      }),
    ),
  );
  return settled.map((o, i) =>
    o.status === 'fulfilled' ? o.value : toEmitError(toSend[i]!.pedidoId, o.reason),
  );
}

/**
 * Process one (filial, ≤20-pedido) chunk: bulk-allocate numeração for the
 * chunk in one transaction, then generate + sign + persist each NF-e
 * per-pedido OUTSIDE the tx (a known-class failure is isolated to its
 * pedido; any other class fails the batch), call autorizarLote once
 * for the chunk, poll for async lotes, apply per-chave outcome.
 */
export async function processChunk(
  fs: Firestore,
  baseRt: NFeBaseRuntime,
  filialId: string,
  group: ReadonlyArray<BatchMemberPrep>,
  scheduler: TaskScheduler = noopTaskScheduler,
): Promise<Array<EmitResult | EmitError>> {
  // The chunk is single-filial — resolve its A1 cert (or env fallback) once
  // and bind signing + every SOAP send below to it.
  const rt = await resolveFilialRuntime(fs, baseRt, filialId);
  // 4a. Allocate idLote + bulk-allocate nNF (fresh count only) and anchor
  //     each fresh pedido's numeração in ONE transaction (Flutter parity:
  //     .old/packages/pedido_nfe/lib/src/tasks.dart:255-285). A chunk-level
  //     throw of a known class cascades to every pedido via
  //     emitirPedidosLote's allSettled; any other class rejects the batch.
  const { members, idLote: sharedIdLote } = await runChunkAllocateTx(fs, filialId, group);
  const txResults: Array<EmitResult | EmitError> = [];
  const fresh: Array<{
    prep: EmissionPrep;
    pedidoId: string;
    nNF: number;
    serie: number;
    existingChave: string | null;
  }> = [];
  const storedMembers: Array<Extract<ChunkMember, { reuseStored: true }>> = [];
  for (const m of members) {
    if (m.skip) {
      if ('buildError' in m) {
        // #506 — failed by the tribute pre-flight before any nNF was counted.
        txResults.push(toEmitError(m.pedidoId, m.buildError));
      } else {
        // Mirrors Flutter's `jaAprovadas` short-circuit (tasks.dart:159) —
        // a bloqueada/aprovada/cancelada nfev4 lands in the "Não emitidas"
        // bucket instead of riding the lote.
        txResults.push(existingToEmitResult(m.pedidoId, m.prep.nfeRef.id, m.existing));
      }
    } else if (m.reuseStored) {
      storedMembers.push(m);
    } else {
      fresh.push({
        prep: m.prep,
        pedidoId: m.pedidoId,
        nNF: m.nNF,
        serie: m.serie,
        existingChave: m.existingChave,
      });
    }
  }

  // 4b. Generate + sign + persist each NF-e OUTSIDE the allocation tx, per
  //     pedido. A generate/sign failure of a known class (e.g. a raw
  //     fiscal-field overflow, NFeGeneratorError) fails ONLY that pedido —
  //     its placeholder doc keeps the numeração for recovery (fix + re-emit,
  //     or inutilização outside AC/BA/SP from 01/11/2026) — while the rest
  //     proceed. Any other class (a bug)
  //     aborts the chunk before the send, with the healthy members already
  //     persisted as #396 anchors. The chave + signed XML are persisted (full doc overwrite)
  //     BEFORE autorizarLote, so the anti-loss anchor is complete before
  //     any SOAP send. Signing here (not in the tx) keeps RSA work out of
  //     the transaction. The write is guarded on this chunk's idLote and
  //     carries the send reservation (#1675, `gravarAncoraDoLote`): a single
  //     emit that claimed the doc since 4a has already generated (and sent)
  //     its OWN chave for this nNF, so the member is dropped from the lote and
  //     reported with the live doc — one chave per número, ever.
  type Ancorado = { prep: EmissionPrep; pedidoId: string; chave: string; signedXml: string };
  const toSend: Ancorado[] = [];
  const signed = await Promise.allSettled(
    fresh.map(async (f): Promise<Ancorado | { readonly recusado: EmitResult }> => {
      const reuseCNF = f.existingChave ? extractCNFFromChave(f.existingChave) : undefined;
      const { chave, signedXml, docData } = buildNfeDocWrite(
        f.prep.bundle,
        f.prep.items,
        f.nNF,
        f.serie,
        sharedIdLote,
        rt,
        f.prep.tpEmis,
        reuseCNF,
        f.prep.contingencia,
        f.prep.emitRtc,
        envioEmCursoAte(nowMicros()),
      );
      const gravado = await gravarAncoraDoLote(fs, f.prep.nfeRef, docData, sharedIdLote);
      if (!gravado.written) {
        safeLog(
          'debug',
          `[nfe/orchestrator] lote ${sharedIdLote}: ${f.prep.nfeRef.path} claimed by another ` +
            `emit since the allocation (estado=${gravado.estadoAtual}) — member dropped from the lote`,
        );
        // This run's chave was never persisted nor sent — report the live one only.
        return { recusado: recusaToEmitResult(f.pedidoId, f.prep.nfeRef.id, '', gravado) };
      }
      return { prep: f.prep, pedidoId: f.pedidoId, chave, signedXml };
    }),
  );
  signed.forEach((s, i) => {
    if (s.status === 'rejected') {
      txResults.push(toEmitError(fresh[i]!.pedidoId, s.reason));
    } else if ('recusado' in s.value) {
      txResults.push(s.value.recusado);
    } else {
      toSend.push(s.value);
    }
  });

  // Crash-window members (#396) ride the same lote with their STORED bytes —
  // no regenerate/re-sign, no doc overwrite (runChunkAllocateTx already
  // stamped the shared idLote inside the allocation tx).
  toSend.push(...storedMembers);
  if (toSend.length === 0) return txResults;
  // nfev4 paths of the #396 crash-window members — sent with their STORED
  // bytes, so a refusal is not conclusive for them (4d and 4e), and an EPEC
  // 485/573 means "already registered" (#1675, disposicaoDoEpec).
  const storedPaths: ReadonlySet<string> = new Set(storedMembers.map((m) => m.prep.nfeRef.path));

  // EPEC mode: no lote — each NF-e gets its own EPEC evento at the Ambiente
  // Nacional (one evento per envEvento in v1). Failures of a known class
  // (NFeConsumoIndevidoError included) stay per-pedido.
  if (toSend[0]!.prep.contingencia.modo === CONTINGENCIA_MODO.epec) {
    const epecs = await Promise.allSettled(
      toSend.map((s) =>
        enviarEpecParaNota({
          fs,
          rt,
          filialId: s.prep.bundle.filialId,
          pedidoId: s.pedidoId,
          nfeRef: s.prep.nfeRef,
          chave: s.chave,
          signedXml: s.signedXml,
          idLote: sharedIdLote,
          storedBytes: storedPaths.has(s.prep.nfeRef.path),
        }),
      ),
    );
    epecs.forEach((e, i) => {
      if (e.status === 'rejected') {
        txResults.push(toEmitError(toSend[i]!.pedidoId, e.reason));
      } else {
        txResults.push(e.value);
      }
    });
    return txResults;
  }

  // 4c. autorizarLote — one SOAP call for the whole chunk. indSinc='1'
  //     when only one NFe survived prep+tx; '0' otherwise. The chunk shares
  //     one filial → one NFeConfig → one tpEmis, so the first member's
  //     tpEmis routes the whole lote.
  const chunkTpEmis = toSend[0]!.prep.tpEmis;
  const call: SefazCall = sefazCallFor(rt, chunkTpEmis, 'NfeAutorizacao');
  const indSinc: '0' | '1' = toSend.length === 1 ? '1' : '0';
  let retEnvi: TRetEnviNFe;
  try {
    retEnvi = await autorizarLote(call, {
      idLote: String(sharedIdLote),
      NFe: toSend.map((s) => s.signedXml),
      indSinc,
    });
  } catch (e) {
    // No answer from SEFAZ for the whole lote: every member sent is marked and
    // reported with the same failure; members that never rode the lote
    // (skipped, failed to generate, refused at 4b) keep their own result.
    if (!(e instanceof NFeTransportError)) throw e;
    const falha = await registrarEnvioSemResposta({
      fs,
      filialId,
      tpEmis: chunkTpEmis,
      idLote: sharedIdLote,
      indSinc,
      membros: toSend.map((s) => ({
        pedidoId: s.pedidoId,
        nfeRef: s.prep.nfeRef,
        chave: s.chave,
        signedXml: s.signedXml,
      })),
      falha: e,
    });
    txResults.push(...toSend.map((s) => toEmitError(s.pedidoId, falha)));
    return txResults;
  }
  safeLog(
    'debug',
    `[nfe/orchestrator] Batch chunk autorizarLote — filial=${filialId} ` +
      `idLote=${sharedIdLote} count=${toSend.length} indSinc=${indSinc} ` +
      `retCStat=${retEnvi.cStat}`,
  );
  // 4d. Async chunk (indSinc='0'): SEFAZ returns cStat=103 + nRec. Hand off
  //     IMMEDIATELY — audit the send, persist each doc aguardandoResposta with
  //     nRec + proximaConsultaEm (seeded by SEFAZ's tMed), enqueue ONE Cloud
  //     Task to reconcile the whole lote by receipt, and return at once. No
  //     in-request poll (the ~88 s block is gone — issue "processo congelado").
  //     A reply WITHOUT infRec carries no receipt: it is persisted per member
  //     by persistLoteSemRecibo (#512) and enqueues nothing.
  let protNFeArr: NonNullable<TRetEnviNFe['protNFe']>[] = [];
  if (indSinc === '0') {
    const nRec = retEnvi.infRec?.nRec ?? null;
    const tMed = retEnvi.infRec?.tMed ?? null;
    const retEnviJsonAsync = JSON.stringify(retEnvi);
    // Audit the lote send for every chave (carries nRec for recovery).
    await Promise.all(
      toSend.map((s) =>
        enviNfeCollection(fs, filialId).add(
          buildEnviNFeMsgFromLote({
            chave: s.chave,
            idLote: sharedIdLote,
            tpEmis: chunkTpEmis,
            signedXml: s.signedXml,
            retEnvi,
            retEnviJson: retEnviJsonAsync,
            indSinc: '0',
          }),
        ),
      ),
    );
    if (!nRec) {
      // No infRec → SEFAZ issued no receipt (#512): the lote itself was refused
      // (108/109/113/114, 656, a lote-level rejection) or the reply is anomalous.
      // Persist each member's outcome NOW (see patchForLoteSemRecibo) — nothing
      // to enqueue, no recibo to consult; whatever stays in flight is recovered
      // by the backstop sweep's consSit(chave).
      txResults.push(
        ...(await persistLoteSemRecibo({
          fs,
          toSend,
          storedPaths,
          retEnvi,
          idLote: sharedIdLote,
        })),
      );
      return txResults;
    }
    // Persist aguardandoResposta + nRec + proximaConsultaEm on each doc
    // (buildPersistData seeds proximaConsultaEm from tMed, which also releases
    // the send reservation), then enqueue one task. Each member's write is
    // owned by this chunk's idLote (#1675): a member another lote re-stamped
    // mid-SOAP reports its live doc instead. Per-member isolation, as in
    // persistLoteSemRecibo: one failed write of a known class fails only its
    // pedido; any other class fails the batch (`toEmitError`).
    const patch = applyOutcome(
      { estado: ESTADO_NFE.enviando, retries: 0 },
      outcomeFromRetEnviNFe(retEnvi),
    );
    const gravados = await Promise.allSettled(
      toSend.map((s) =>
        persistirGuardadoPeloLote({
          fs,
          nfeRef: s.prep.nfeRef,
          pedidoId: s.pedidoId,
          chave: s.chave,
          patch,
          idLote: sharedIdLote,
        }),
      ),
    );
    // One task reconciles the whole receipt — only when at least one member
    // is in flight on it under THIS lote; a refused member belongs to its
    // owner, and the receipt reconcile skips a doc whose nRec differs.
    if (gravados.some((g) => g.status === 'fulfilled' && !g.value.reused)) {
      await scheduler.enqueueConsulta({
        filialId,
        nRec,
        tpEmis: chunkTpEmis,
        attempt: 0,
        scheduleAtMs: Date.now() + nextConsultaDelayMs(0, tMed),
      });
    }
    gravados.forEach((g, i) => {
      txResults.push(
        g.status === 'fulfilled' ? g.value : toEmitError(toSend[i]!.pedidoId, g.reason),
      );
    });
    return txResults;
  } else {
    // Sync (single-NFe) chunk — retEnvi.protNFe is the singular protocol.
    if (retEnvi.protNFe) protNFeArr = [retEnvi.protNFe];
  }

  // 4e. Apply outcome per chave. Index protNFe by chave once (was an
  //     O(N) array scan per pedido → O(N²) across the chunk) and cache
  //     the retEnvi JSON once (buildEnviNFeMsgFromLote would otherwise
  //     re-stringify the same lote response once per chave) — PR-δ. A
  //     miss is `null`: a protNFe for another chave is never applied, and
  //     a reply with no protocol for the member and no infRec takes the
  //     no-receipt disposition, stored bytes decided per member (#1654 §1).
  const protByChave = new Map<string, (typeof protNFeArr)[number]>();
  for (const p of protNFeArr) protByChave.set(p.infProt.chNFe, p);
  const retEnviJson = JSON.stringify(retEnvi);
  const outcomes = await Promise.allSettled(
    toSend.map(async (s) => {
      const proto = protByChave.get(s.chave) ?? null;
      return applyAutorizadoOutcome({
        fs,
        rt,
        bundle: s.prep.bundle,
        nfeRef: s.prep.nfeRef,
        chave: s.chave,
        signedXml: s.signedXml,
        idLote: sharedIdLote,
        tpEmis: s.prep.tpEmis,
        retEnvi,
        retEnviJson,
        protNFeForChave: proto,
        indSinc,
        origem: storedPaths.has(s.prep.nfeRef.path) ? 'armazenados' : 'gerados',
        scheduler,
      });
    }),
  );
  outcomes.forEach((o, i) => {
    const s = toSend[i]!;
    if (o.status === 'rejected') {
      txResults.push(toEmitError(s.pedidoId, o.reason));
    } else {
      txResults.push(o.value);
    }
  });
  return txResults;
}

/**
 * A batch member's failure as a JSON-safe EmitError — only when its class is a
 * KNOWN failure (`descreverFalhaConhecida`, the one table in `./falhas`, #1654
 * §3): a specific validation code takes precedence over the class code. Anything
 * else is a bug and is rethrown as it came (rule 6), so `emitirPedidosLote`
 * rejects and `POST /emitir-lote` answers 500 instead of filing a bug as an
 * ordinary per-pedido error. The price is every other member's report in that
 * request — see `emitirPedidosLote` for what each site leaves behind.
 */
export function toEmitError(pedidoId: string, reason: unknown): EmitError {
  const falha = descreverFalhaConhecida(reason);
  if (falha == null) throw reason;
  const errorCode =
    reason instanceof NFeOrchestratorError ? (reason.code ?? falha.codigo) : falha.codigo;
  return { pedidoId, errorCode, errorMessage: falha.mensagem };
}

/* cStat=539 recovery moved to `./recover539` (keeps the heavy emit graph out of
 * the reconcile / sweep Cloud Functions — review on #285). */
