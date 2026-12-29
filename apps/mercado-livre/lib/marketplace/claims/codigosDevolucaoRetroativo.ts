/**
 * The I/O half of `scripts/codigos-devolucao.ts`: save the return codes of claims
 * that were imported before the claim importer started doing it. The runbook is
 * this folder's `README.md`.
 *
 * Per active conta: list the claims opened against the seller in the window, read
 * each one's return, find its pedido, and — with `--apply` — add the codes through
 * `registrarCodigosDevolucao`, the importer's own writer. A claim with no pedido or
 * no incidente in the ERP is reported, never created.
 *
 * One ML call at a time: the returns endpoint rate-limits often, so every read goes
 * through the audit's bounded retry (`comRepeticao`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  CLAIM_SEARCH_MAX_LIMIT,
  CLAIM_SEARCH_WINDOW_MAX,
  MercadoLivreError,
  MercadoLivreReauthRequiredError,
  createMercadoLivreApi,
  type MercadoLivreApi,
  type MlClaim,
} from '@delfrance/integrations-mercado-livre';
import type { EvidenciaJsonl } from '@delfrance/data/admin/cli';

import { MercadoLivreContaNotConfiguredError, loadMercadoLivreContext } from '../core/mercadoLivre';
import {
  REPETICAO_PADRAO,
  comRepeticao,
  novaSessao,
  type PoliticaRepeticao,
} from '../devolucoes/auditoriaLeitura';
import {
  AplicacaoMercadoLivreRecusadaError,
  ehAplicacaoMlRecusada,
} from '../pedidos-a-despachar/classificar';
import { descreverErro, listarContasMl } from '../pedidos-a-despachar/executar';
import { resolvePedidoIdByOrderId } from '../pedidos/orderPedidoResolve';
import {
  codigosDaDevolucao,
  codigosDevolucaoNovos,
  podeTerDevolucao,
  registrarCodigosDevolucao,
} from './claimDevolucao';
import { makeIncidenteIdClaim } from './claimIds';
import { resolverOrderKeyDaClaim } from './claimImport';

export const USO_CODIGOS_DEVOLUCAO_ML = `Uso: devolucoes:codigos --project <id> [--conta <id>]... [--dias <1-60>] [--apply]

Salva nos incidentes os códigos de envio das devoluções do Mercado Livre abertas nos
últimos --dias dias (padrão 15). Sem --apply nada é gravado no ERP.`;

/** What happened (or, in a dry run, would happen) to one claim that has a return. */
export type DesfechoCodigos =
  | 'gravado'
  | 'a-gravar'
  | 'sem-mudanca'
  /** ML has the return, but no shipment of it carries a code yet. */
  | 'sem-codigo'
  | 'sem-pedido'
  | 'sem-incidente'
  | 'falha';

export type ContagemCodigos = Record<DesfechoCodigos, number>;

const contagemZerada = (): ContagemCodigos => ({
  gravado: 0,
  'a-gravar': 0,
  'sem-mudanca': 0,
  'sem-codigo': 0,
  'sem-pedido': 0,
  'sem-incidente': 0,
  falha: 0,
});

interface Saida {
  readonly apply: boolean;
  readonly evidencia: Pick<EvidenciaJsonl, 'escrever'>;
  readonly log: (linha: string) => void;
}

export interface OpcoesConta extends Saida {
  readonly db: Firestore;
  readonly api: MercadoLivreApi;
  readonly integracaoId: string;
  readonly userId: number;
  readonly desdeIso: string;
  readonly ateIso: string;
  readonly politica?: PoliticaRepeticao;
}

export interface ResumoConta {
  /** Claims ML listed in the window, whether or not they have a return. */
  readonly claims: number;
  /** ML's search window ended before the listing did. */
  readonly truncado: boolean;
  readonly desfechos: ContagemCodigos;
}

/** Every claim opened against the seller in the window, oldest first, each once. */
async function listarClaims(
  o: OpcoesConta,
  politica: PoliticaRepeticao,
): Promise<{ claims: MlClaim[]; truncado: boolean }> {
  const claims = new Map<number, MlClaim>();
  for (let offset = 0; ; ) {
    if (offset + CLAIM_SEARCH_MAX_LIMIT >= CLAIM_SEARCH_WINDOW_MAX) {
      return { claims: [...claims.values()], truncado: true };
    }
    const pagina = await comRepeticao(
      () =>
        o.api.searchClaims({
          'players.user_id': o.userId,
          'players.role': 'respondent',
          range: `date_created:after:${o.desdeIso},before:${o.ateIso}`,
          sort: 'date_created:asc',
          limit: CLAIM_SEARCH_MAX_LIMIT,
          offset,
        }),
      novaSessao(politica),
    );
    // Only an EMPTY page ends the walk: `paging.total` is an estimate.
    if (pagina.data.length === 0) return { claims: [...claims.values()], truncado: false };
    for (const claim of pagina.data) claims.set(claim.id, claim);
    offset += pagina.data.length;
  }
}

interface ResultadoClaim {
  readonly desfecho: DesfechoCodigos;
  readonly pedidoId: string | null;
  readonly codigos: readonly string[];
}

/** One claim, or `null` when it has no return. */
async function processarClaim(
  o: OpcoesConta,
  claim: MlClaim,
  politica: PoliticaRepeticao,
): Promise<ResultadoClaim | null> {
  if (!podeTerDevolucao(claim)) return null;
  const sessao = novaSessao(politica);
  const devolucao = await comRepeticao(() => o.api.getClaimReturns(claim.id), sessao);
  if (devolucao === null) return null;
  const codigos = codigosDaDevolucao(devolucao);
  if (codigos.length === 0) return { desfecho: 'sem-codigo', pedidoId: null, codigos };

  const orderKey = await comRepeticao(() => resolverOrderKeyDaClaim(o.api, claim), sessao);
  const pedidoId = orderKey === null ? null : await resolvePedidoIdByOrderId(o.db, orderKey);
  if (pedidoId === null) return { desfecho: 'sem-pedido', pedidoId, codigos };

  const incidenteId = makeIncidenteIdClaim(o.integracaoId, claim.resource_id, claim.id);
  const alvo = { pedidoId, incidenteId, codigos };
  if (o.apply) {
    return { desfecho: await registrarCodigosDevolucao(o.db, alvo), pedidoId, codigos };
  }
  const novos = await codigosDevolucaoNovos(o.db, alvo);
  const desfecho =
    novos === null ? 'sem-incidente' : novos.length === 0 ? 'sem-mudanca' : 'a-gravar';
  return { desfecho, pedidoId, codigos };
}

/** Run one conta. A dead grant or a refused application throws; one bad claim does not. */
export async function processarContaCodigos(o: OpcoesConta): Promise<ResumoConta> {
  const politica = o.politica ?? REPETICAO_PADRAO;
  const { claims, truncado } = await listarClaims(o, politica);
  const desfechos = contagemZerada();
  for (const claim of claims) {
    let resultado: (ResultadoClaim & { erro?: string }) | null;
    try {
      resultado = await processarClaim(o, claim, politica);
    } catch (err) {
      // Both would fail every later call the same way.
      if (ehAplicacaoMlRecusada(err)) throw err;
      if (err instanceof MercadoLivreReauthRequiredError) throw err;
      if (!(err instanceof MercadoLivreError)) throw err;
      resultado = { desfecho: 'falha', pedidoId: null, codigos: [], erro: descreverErro(err) };
    }
    if (resultado === null) continue;
    desfechos[resultado.desfecho] += 1;
    o.evidencia.escrever({
      kind: 'claim',
      integracaoId: o.integracaoId,
      claimId: claim.id,
      ...resultado,
    });
    o.log(
      `  ${resultado.desfecho}: claim ${String(claim.id)} · pedido ${resultado.pedidoId ?? '—'} · ` +
        (resultado.erro ?? (resultado.codigos.join(', ') || 'nenhum código')),
    );
  }
  return { claims: claims.length, truncado, desfechos };
}

export interface OpcoesExecucao extends Saida {
  readonly db: Firestore;
  /** `null` ⇒ every active conta. */
  readonly contas: readonly string[] | null;
  readonly dias: number;
  /** ONE clock read for the window. */
  readonly agoraMs: number;
}

export interface ResumoExecucao {
  readonly contas: number;
  readonly contasComErro: number;
  readonly claims: number;
  readonly desfechos: ContagemCodigos;
}

export async function executarCodigosDevolucao(opcoes: OpcoesExecucao): Promise<ResumoExecucao> {
  const { db, apply, evidencia, log } = opcoes;
  const desdeIso = new Date(opcoes.agoraMs - opcoes.dias * 86_400_000).toISOString();
  const ateIso = new Date(opcoes.agoraMs).toISOString();
  const ativas = new Map((await listarContasMl(db)).map((c) => [c.integracaoId, c.userId]));
  const alvos = opcoes.contas ?? [...ativas.keys()];

  const desfechos = contagemZerada();
  let claims = 0;
  let contasComErro = 0;
  for (const integracaoId of alvos) {
    const erroDaConta = (motivo: string): void => {
      contasComErro += 1;
      evidencia.escrever({ kind: 'conta-erro', integracaoId, erro: motivo });
      log(`! conta ${integracaoId}: ${motivo}`);
    };
    const userId = ativas.get(integracaoId);
    if (userId == null) {
      erroDaConta(
        userId === null
          ? 'integração sem user_id — reconecte a conta'
          : 'não é uma integração Mercado Livre ativa neste projeto',
      );
      continue;
    }
    log(`conta ${integracaoId}:`);
    try {
      const ctx = await loadMercadoLivreContext(db, integracaoId);
      const canal = await ctx.resolveChannelContext();
      const api = createMercadoLivreApi({
        getAccessToken: canal.getAccessToken,
        onAccessTokenRejected: canal.invalidateAccessToken,
      });
      const resumo = await processarContaCodigos({
        db,
        api,
        integracaoId,
        userId,
        desdeIso,
        ateIso,
        apply,
        evidencia,
        log,
      });
      claims += resumo.claims;
      for (const chave of Object.keys(desfechos) as DesfechoCodigos[]) {
        desfechos[chave] += resumo.desfechos[chave];
      }
      if (resumo.truncado) erroDaConta('listagem TRUNCADA — rode com --dias menor');
    } catch (err) {
      if (ehAplicacaoMlRecusada(err)) throw new AplicacaoMercadoLivreRecusadaError();
      if (
        !(err instanceof MercadoLivreError) &&
        !(err instanceof MercadoLivreContaNotConfiguredError)
      ) {
        throw err;
      }
      erroDaConta(descreverErro(err));
    }
  }
  return { contas: alvos.length, contasComErro, claims, desfechos };
}
