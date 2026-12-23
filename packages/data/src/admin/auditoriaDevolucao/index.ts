import type { Firestore } from 'firebase-admin/firestore';
import {
  ANTECEDENCIA_RECONFERENCIA_US,
  CHAVE_AUDITORIA_DEVOLUCAO,
  INTEGRACAO_TIPO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  STATUS_AUDITORIA_DEVOLUCAO,
  TIPO_AVISO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  aplicarConferenciaAuditoria,
  auditoriaDevolucaoInicial,
  auditoriaTemImpacto,
  canalAuditoriaDaIntegracao,
  chaveDeAviso,
  conferenciaEhMaisNova,
  contaIdFromRef,
  idFromRefOrNull,
  idIncidenteAuditoriaDevolucao,
  incidenteAuditoriaDevolucaoInicial,
  lerAuditoriaDevolucao,
  somaCentavosAuditoria,
  type AuditoriaDevolucao,
  type CanalAuditoriaDevolucao,
  type ConsultaDevolucao,
  type PedidoAuditoriaDevolucao,
  type PedidoConsultaDevolucao,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';
import { escreverAviso, resolverAviso, type EscreverAvisoDeps } from '../avisos/escreverAviso';
import { incidenteCollection } from '../collections/incidenteCollection';
import { integracaoCollection } from '../collections/integracaoCollection';
import { operacaoCollection } from '../collections/operacaoCollection';
import { pedidoCollection } from '../collections/pedidoCollection';

/**
 * The server half of "Auditar devolução no marketplace" that does NOT depend on the
 * channel — ONE copy for the Mercado Livre and Shopee backends (and Amazon's phase
 * 2), so the two cannot drift on what "applicable", "newer" or "raise the aviso"
 * mean (#1369).
 *
 * A channel supplies only {@link LeitorConferenciaAuditoria}: given the validated
 * target, read the provider and return a {@link ResultadoConferenciaAuditoria}.
 * Everything else — re-validating the request, the watermark-guarded write, the
 * aviso — is here.
 *
 * ⚠️ `packages/data/src/admin/**` imports `firebase-admin` as TYPES only
 * (`adminBundleSafety.test.ts`): the `FieldValue.increment` the aviso writer needs
 * arrives through {@link EscreverAvisoDeps.increment}.
 */

/** Why a request is not an audit this backend may run. */
export type MotivoAlvoInvalido =
  | typeof MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel
  | typeof MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado;

/** A request re-validated against Firestore: everything a channel reader needs. */
export interface AlvoAuditoria {
  canal: CanalAuditoriaDevolucao;
  integracaoId: string;
  pedidoOrigemId: string;
  /** The origin pedido as stored, raw — the reader picks what it needs (`numero`, …). */
  origem: Record<string, unknown>;
  /**
   * The devolução as stored, raw — which items it returns, and of which sales. `null`
   * in a consulta ({@link consultarDevolucaoNoCanal}): the whole sale is asked about.
   */
  entrada: Record<string, unknown> | null;
  /** The origin's `numero` (the provider's order or pack id, as displayed), or `null`. */
  numeroPedido: string | null;
}

export type ResultadoAlvo =
  | { ok: true; alvo: AlvoAuditoria }
  | { ok: false; motivo: MotivoAlvoInvalido };

function comoRegistro(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

const ALVO_NAO_IMPORTADO = {
  ok: false,
  motivo: MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado,
} as const;

/**
 * The ORIGIN half of the validation, shared by the audit and the consulta: the sale
 * exists, belongs to `integracaoId`, and that conta's tipo is `canal`.
 */
async function validarOrigem(
  db: Firestore,
  pedido: PedidoConsultaDevolucao,
  canal: CanalAuditoriaDevolucao,
  origem: Record<string, unknown> | null,
): Promise<{ ok: true; alvo: AlvoAuditoria & { entrada: null } } | typeof ALVO_NAO_IMPORTADO> {
  if (origem === null) return ALVO_NAO_IMPORTADO;
  if (contaIdFromRef(origem.integracaoPedidoOuterRef) !== pedido.integracaoId) {
    return ALVO_NAO_IMPORTADO;
  }
  const integracao = comoRegistro(
    (await integracaoCollection.docRef(db, {}, pedido.integracaoId).get()).data(),
  );
  if (canalAuditoriaDaIntegracao(integracao?.tipo) !== canal) return ALVO_NAO_IMPORTADO;

  const numero = origem.numero;
  return {
    ok: true,
    alvo: {
      canal,
      integracaoId: pedido.integracaoId,
      pedidoOrigemId: pedido.pedidoOrigemId,
      origem,
      entrada: null,
      numeroPedido: typeof numero === 'string' && numero !== '' ? numero : null,
    },
  };
}

/**
 * Re-read and re-validate everything the request claims, trusting none of it:
 *
 * - the entrada exists, is an entrada (`ehSaida === false`) and is linked to the
 *   origin (`saidasRelacionadas` contains it), and its operação has
 *   `auditarDevolucaoMarketplace` on — else `auditoria-nao-aplicavel`;
 * - the origin exists, belongs to `integracaoId`, and that conta's tipo is
 *   `canal` — else `pedido-nao-importado`.
 *
 * Raw reads, never a strict parse: a legacy document that fails today's schema in
 * an unrelated field must not make its devolução unauditable.
 */
export async function carregarAlvoAuditoria(
  db: Firestore,
  pedido: PedidoAuditoriaDevolucao,
  canal: CanalAuditoriaDevolucao,
): Promise<ResultadoAlvo> {
  const naoAplicavel: ResultadoAlvo = {
    ok: false,
    motivo: MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel,
  };

  const [entradaSnap, origemSnap] = await Promise.all([
    pedidoCollection.docRef(db, {}, pedido.entradaId).get(),
    pedidoCollection.docRef(db, {}, pedido.pedidoOrigemId).get(),
  ]);
  const entrada = comoRegistro(entradaSnap.data());
  if (!entradaSnap.exists || entrada === null || entrada.ehSaida !== false) return naoAplicavel;
  const saidas = Array.isArray(entrada.saidasRelacionadas) ? entrada.saidasRelacionadas : [];
  if (!saidas.includes(pedido.pedidoOrigemId)) return naoAplicavel;

  const operacaoId = idFromRefOrNull(entrada.operacaoPedidoOuterRef);
  if (operacaoId === null) return naoAplicavel;
  const operacao = comoRegistro((await operacaoCollection.docRef(db, {}, operacaoId).get()).data());
  if (operacao?.auditarDevolucaoMarketplace !== true) return naoAplicavel;

  const validada = await validarOrigem(db, pedido, canal, comoRegistro(origemSnap.data()));
  return validada.ok ? { ok: true, alvo: { ...validada.alvo, entrada } } : validada;
}

/** What {@link gravarConferenciaAuditoria} did. */
export interface ResultadoGravacao {
  /** `false` when a newer check had already been stored (the watermark dropped this one). */
  gravado: boolean;
  /** The block as stored after the call, or `null` when there is none. */
  auditoria: AuditoriaDevolucao | null;
  /** The block before this write (`null` when it was created here). */
  anterior: AuditoriaDevolucao | null;
}

/**
 * Fold one check into the audit incidente — rule 7, **tier 2**: the watermark is
 * `conferidoEmUs`, captured by the caller BEFORE its provider reads started, and
 * compared inside the transaction against the stored one from THIS attempt's
 * `tx.get` ({@link conferenciaEhMaisNova}); a check that is not newer writes
 * nothing. The winning write always advances it (it is part of the block).
 *
 * Writes ONLY the block key through `tx.update` — operator turf (`motivoDoIncidente`,
 * `comentarios`, `resolucao`) and the editor's `ultimaModificacao` are never
 * touched. An absent incidente is `tx.create`d (never `tx.set`), and only when
 * `criarSeAusente` — a request that failed validation must not mint an audit.
 */
export async function gravarConferenciaAuditoria(
  db: Firestore,
  args: {
    canal: CanalAuditoriaDevolucao;
    integracaoId: string;
    pedidoOrigemId: string;
    entradaId: string;
    resultado: ResultadoConferenciaAuditoria;
    conferidoEmUs: number;
    agoraUs: number;
    criarSeAusente: boolean;
  },
): Promise<ResultadoGravacao> {
  const id = idIncidenteAuditoriaDevolucao(args.entradaId);
  if (id === null) return { gravado: false, auditoria: null, anterior: null };
  const ref = incidenteCollection.docRef(db, { pedidoId: args.pedidoOrigemId }, id);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const armazenado = comoRegistro(snap.data())?.[CHAVE_AUDITORIA_DEVOLUCAO];
    const anteriorLido = snap.exists ? lerAuditoriaDevolucao(armazenado) : null;

    // The doc id depends on the entrada alone, so every channel backend and every
    // conta address the SAME incidente. A request whose canal or conta is not the
    // stored audit's is not this audit's check — a stale web call, or the wrong
    // channel's route — and must never write it (least of all close it).
    // Re-derived from this `tx.get`, never from a read outside the transaction.
    if (
      anteriorLido !== null &&
      (anteriorLido.canal !== args.canal || anteriorLido.integracaoId !== args.integracaoId)
    ) {
      return { gravado: false, auditoria: anteriorLido, anterior: anteriorLido };
    }
    if (snap.exists && !conferenciaEhMaisNova(armazenado, args.conferidoEmUs)) {
      return { gravado: false, auditoria: anteriorLido, anterior: anteriorLido };
    }
    if (!snap.exists && !args.criarSeAusente) {
      return { gravado: false, auditoria: null, anterior: null };
    }

    const base =
      anteriorLido ??
      auditoriaDevolucaoInicial({
        canal: args.canal,
        entradaId: args.entradaId,
        integracaoId: args.integracaoId,
        criadaEmUs: args.conferidoEmUs,
      });
    const nova = aplicarConferenciaAuditoria(base, args.resultado, args.conferidoEmUs);

    if (snap.exists) {
      tx.update(ref, { [CHAVE_AUDITORIA_DEVOLUCAO]: nova });
    } else {
      tx.create(
        ref,
        incidenteCollection.parse({
          ...incidenteAuditoriaDevolucaoInicial({
            canal: args.canal,
            entradaId: args.entradaId,
            integracaoId: args.integracaoId,
            agoraUs: args.agoraUs,
          }),
          [CHAVE_AUDITORIA_DEVOLUCAO]: nova,
        }),
      );
    }
    return { gravado: true, auditoria: nova, anterior: anteriorLido };
  });
}

/**
 * Do two checks show the operator the same impact? Both verdicts and the fee
 * total — a new charge on an already-`cobradas` audit moves the total, so it is
 * a new impact.
 */
function mesmoImpacto(a: AuditoriaDevolucao, b: AuditoriaDevolucao): boolean {
  return (
    a.tarifas.veredito === b.tarifas.veredito &&
    a.reputacao.veredito === b.reputacao.veredito &&
    a.tarifas.totalCentavos === b.tarifas.totalCentavos
  );
}

/** The aviso key of one devolução's audit. */
function chaveAvisoAuditoria(integracaoId: string, entradaId: string) {
  return { tipo: TIPO_AVISO.devolucaoComImpacto, conta: integracaoId, entidade: entradaId };
}

/**
 * Raise or resolve the `devolucaoComImpacto` aviso after a WRITTEN check — never
 * after a dropped one, so a late, older check cannot touch the row. Both arms
 * carry the block's `conferidoEmUs` as `relogioEvento`, so two writers racing
 * here still order by the check that produced them.
 *
 * - impact and not yet acknowledged ⇒ raise;
 * - impact already acknowledged (`cienteEm`) ⇒ raise again only when the impact
 *   CHANGED since the previous check ({@link mesmoImpacto}): "Ciente" covers what
 *   the operator saw, never a charge or a reputation hit that arrives later;
 * - otherwise, only on a TRANSITION from impact ⇒ resolve (`sem-impacto`). A clean
 *   audit that never had an impact writes no aviso at all.
 */
export async function sincronizarAvisoAuditoria(
  db: Firestore,
  args: {
    auditoria: AuditoriaDevolucao;
    anterior: AuditoriaDevolucao | null;
    pedidoOrigemId: string;
    numeroPedido: string | null;
  },
  deps: EscreverAvisoDeps,
): Promise<void> {
  const { auditoria, anterior } = args;
  const relogio = auditoria.conferidoEmUs;
  if (relogio === null) return;
  const chaveInput = chaveAvisoAuditoria(auditoria.integracaoId, auditoria.entradaId);
  const plano = {
    ...chaveInput,
    severidade: SEVERIDADE_AVISO.atencao,
    canal: auditoria.canal,
    params: {
      pedido: args.numeroPedido ?? '—',
      tarifas: auditoria.tarifas.veredito,
      reputacao: auditoria.reputacao.veredito,
      totalCentavos: auditoria.tarifas.totalCentavos,
    },
    urlInterna: { rota: ROTAS_AVISO.pedido.build(args.pedidoOrigemId), campo: null },
    prazo:
      auditoria.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco
        ? auditoria.reputacao.prazoUs
        : null,
    relogioEvento: relogio,
  };

  if (auditoriaTemImpacto(auditoria)) {
    if (auditoria.cienteEm !== null && anterior !== null && mesmoImpacto(auditoria, anterior)) {
      return;
    }
    await escreverAviso(db, plano, deps);
    return;
  }
  if (anterior !== null && auditoriaTemImpacto(anterior)) {
    await resolverAviso(db, chaveDeAviso(chaveInput), 'sem-impacto', deps, plano);
  }
}

/** A channel's provider read for one validated target. */
export type LeitorConferenciaAuditoria = (
  alvo: AlvoAuditoria,
) => Promise<ResultadoConferenciaAuditoria>;

/** A result that says only "this audit cannot run", for a target that failed validation. */
export function resultadoIndisponivel(motivo: string): ResultadoConferenciaAuditoria {
  return {
    tarifas: {
      veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
      totalCentavos: 0,
      itens: [],
      estornadas: [],
      motivo,
    },
    reputacao: {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      prazoUs: null,
      detalhes: [],
      motivo,
    },
    referencias: { claimIds: [], returnSns: [], orderIds: [] },
    escopo: null,
    motivoIndisponivel: motivo,
    temDevolucao: null,
  };
}

export interface ConferenciaAuditoria {
  /** The block as stored after the check, or `null` (an invalid request with no audit). */
  auditoria: AuditoriaDevolucao | null;
  gravado: boolean;
  /** Set when the request did not validate — the route answers it as a 4xx. */
  motivoAlvoInvalido: MotivoAlvoInvalido | null;
}

/**
 * ONE check, end to end — what both the route and the sweep run:
 *
 * 1. capture the watermark (`deps.agoraUs`) BEFORE anything is read;
 * 2. re-validate the request ({@link carregarAlvoAuditoria});
 * 3. read the provider through the channel's `ler` (only for a valid target);
 * 4. fold and write under the watermark ({@link gravarConferenciaAuditoria});
 * 5. raise/resolve the aviso when the write won ({@link sincronizarAvisoAuditoria}).
 *
 * An invalid target never reaches the provider. If its audit incidente already
 * exists (the operação switch was turned off, the link was removed), the audit is
 * closed as `indisponivel` so the sweep stops picking it up; otherwise nothing is
 * written. A request whose canal or conta is not the stored audit's writes
 * nothing at all (see {@link gravarConferenciaAuditoria}), so a mismatched call
 * can never close someone else's audit.
 */
export async function conferirAuditoriaDevolucao(
  db: Firestore,
  pedido: PedidoAuditoriaDevolucao,
  canal: CanalAuditoriaDevolucao,
  ler: LeitorConferenciaAuditoria,
  deps: EscreverAvisoDeps,
): Promise<ConferenciaAuditoria> {
  const conferidoEmUs = deps.agoraUs;
  const carregado = await carregarAlvoAuditoria(db, pedido, canal);
  const resultado = carregado.ok
    ? await ler(carregado.alvo)
    : resultadoIndisponivel(carregado.motivo);

  const gravacao = await gravarConferenciaAuditoria(db, {
    canal,
    integracaoId: pedido.integracaoId,
    pedidoOrigemId: pedido.pedidoOrigemId,
    entradaId: pedido.entradaId,
    resultado,
    conferidoEmUs,
    agoraUs: deps.agoraUs,
    criarSeAusente: carregado.ok,
  });

  if (gravacao.gravado && gravacao.auditoria !== null) {
    await sincronizarAvisoAuditoria(
      db,
      {
        auditoria: gravacao.auditoria,
        anterior: gravacao.anterior,
        pedidoOrigemId: pedido.pedidoOrigemId,
        numeroPedido: carregado.ok ? carregado.alvo.numeroPedido : null,
      },
      deps,
    );
  }
  return {
    auditoria: gravacao.auditoria,
    gravado: gravacao.gravado,
    motivoAlvoInvalido: carregado.ok ? null : carregado.motivo,
  };
}

/** Why a consulta has nothing to show. */
export type MotivoConsultaRecusada =
  | typeof MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado
  | typeof MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal;

export type ResultadoConsulta =
  | { ok: true; consulta: ConsultaDevolucao }
  | { ok: false; motivo: MotivoConsultaRecusada };

/**
 * Ask the marketplace about a sale that has NO devolução in the ERP, through the
 * SAME channel reader the audit uses.
 *
 * ⚠️ It WRITES NOTHING: no incidente, no aviso, no re-check. A stored audit is keyed
 * on its entrada, and the devolução created later opens its own — storing one here
 * too would give one return two audits and two avisos.
 *
 * The sale's operação switch does not apply either: it belongs to a devolução's
 * operação, and there is none.
 */
export async function consultarDevolucaoNoCanal(
  db: Firestore,
  pedido: PedidoConsultaDevolucao,
  canal: CanalAuditoriaDevolucao,
  ler: LeitorConferenciaAuditoria,
  deps: { agoraUs: number },
): Promise<ResultadoConsulta> {
  const snap = await pedidoCollection.docRef(db, {}, pedido.pedidoOrigemId).get();
  const origem = comoRegistro(snap.data());
  // An entrada is not a sale the marketplace knows, whatever conta it names.
  if (origem?.ehSaida === false) return ALVO_NAO_IMPORTADO;
  const validada = await validarOrigem(db, pedido, canal, origem);
  if (!validada.ok) return validada;

  const resultado = await ler(validada.alvo);
  // Only a proven "no" refuses. `null` goes out as such: the window must say a return
  // was not confirmed, not that the marketplace is still deciding about one.
  if (resultado.temDevolucao === false) {
    return { ok: false, motivo: MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal };
  }
  return {
    ok: true,
    consulta: {
      canal,
      tarifas: {
        ...resultado.tarifas,
        totalCentavos: somaCentavosAuditoria(resultado.tarifas.itens),
      },
      reputacao: resultado.reputacao,
      referencias: resultado.referencias,
      motivoIndisponivel: resultado.motivoIndisponivel,
      temDevolucao: resultado.temDevolucao,
      conferidoEmUs: deps.agoraUs,
    },
  };
}

/**
 * The operator acknowledged the audit: stamp `cienteEm` (first time only — tier 0,
 * a fact that never changes once true) and resolve the aviso. Self-contained
 * transaction: the decision is re-derived from its own `tx.get`. Answers the
 * stored block, or `null` when there is no audit for that entrada.
 */
export async function registrarCienteAuditoria(
  db: Firestore,
  pedido: PedidoAuditoriaDevolucao,
  deps: Pick<EscreverAvisoDeps, 'agoraUs'>,
): Promise<AuditoriaDevolucao | null> {
  const id = idIncidenteAuditoriaDevolucao(pedido.entradaId);
  if (id === null) return null;
  const ref = incidenteCollection.docRef(db, { pedidoId: pedido.pedidoOrigemId }, id);

  const auditoria = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const lida = lerAuditoriaDevolucao(comoRegistro(snap.data())?.[CHAVE_AUDITORIA_DEVOLUCAO]);
    if (lida === null || lida.integracaoId !== pedido.integracaoId) return null;
    if (lida.cienteEm !== null) return lida;
    const nova = { ...lida, cienteEm: deps.agoraUs };
    tx.update(ref, { [`${CHAVE_AUDITORIA_DEVOLUCAO}.cienteEm`]: deps.agoraUs });
    return nova;
  });

  if (auditoria !== null) {
    await resolverAviso(
      db,
      chaveDeAviso(chaveAvisoAuditoria(auditoria.integracaoId, auditoria.entradaId)),
      'ciente',
      deps,
    );
  }
  return auditoria;
}

/** One audit due for a check, as the sweep sees it. */
export interface AuditoriaDevida {
  pedido: PedidoAuditoriaDevolucao;
  auditoria: AuditoriaDevolucao;
}

/**
 * The audits of `canal` due for a check — already, or within the next
 * {@link ANTECEDENCIA_RECONFERENCIA_US}, because the sweeps run once a day and would
 * otherwise take it a day late — oldest due first. The ONE query the
 * sweeps run, served by the collection-group index pinned in
 * `auditoriaDevolucao.indexes.test.ts` (rule 1: unindexed, it would full-scan every
 * incidente). A row whose block does not read is skipped, never thrown on.
 */
export async function listarAuditoriasDevidas(
  db: Firestore,
  args: { canal: CanalAuditoriaDevolucao; agoraUs: number; limite: number },
): Promise<AuditoriaDevida[]> {
  const campo = (nome: string) => `${CHAVE_AUDITORIA_DEVOLUCAO}.${nome}`;
  const snap = await incidenteCollection
    .groupQuery(db)
    .where(campo('canal'), '==', args.canal)
    .where(campo('status'), '==', STATUS_AUDITORIA_DEVOLUCAO.pendente)
    .where(campo('proximaConferenciaEm'), '<=', args.agoraUs + ANTECEDENCIA_RECONFERENCIA_US)
    .orderBy(campo('proximaConferenciaEm'))
    .limit(args.limite)
    .get();

  const devidas: AuditoriaDevida[] = [];
  for (const doc of snap.docs) {
    const auditoria = lerAuditoriaDevolucao(comoRegistro(doc.data())?.[CHAVE_AUDITORIA_DEVOLUCAO]);
    const pedidoOrigemId = doc.ref.parent.parent?.id;
    if (auditoria === null || pedidoOrigemId === undefined) continue;
    devidas.push({
      auditoria,
      pedido: {
        integracaoId: auditoria.integracaoId,
        pedidoOrigemId,
        entradaId: auditoria.entradaId,
      },
    });
  }
  return devidas;
}

/** The integração tipo of each audited channel — for callers that filter contas. */
export const INTEGRACAO_TIPO_DO_CANAL_AUDITADO: Record<CanalAuditoriaDevolucao, number> = {
  mercadoLivre: INTEGRACAO_TIPO.mercadoLivre,
  shopee: INTEGRACAO_TIPO.shopee,
};
