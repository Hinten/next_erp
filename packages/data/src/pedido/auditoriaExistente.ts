import {
  INTEGRACAO_TIPO,
  canalAuditoriaDaIntegracao,
  contaIdFromRef,
  idFromRefOrNull,
  linhasDevolvidas,
  type CanalAuditoriaDevolucao,
  type LinhaDevolvida,
  type PedidoConsultaDevolucao,
} from '@delfrance/schemas';
import {
  devolucaoFoiCancelada,
  devolucaoVale,
  estadoInicialDevolucaoIntegral,
  idsVinculados,
  type AuditoriaDaDevolucao,
} from './devolucao';
import type { PedidoDevolucaoDataPort } from './port';

/**
 * "Auditar devolução" for a devolução that ALREADY exists: which (origin sale,
 * entrada) pairs a pedido stands for, and why a pair cannot be audited.
 *
 * The channel route re-validates every fact read here and creates the audit when
 * there is none, so this decides only what the SCREEN offers and how it words a
 * refusal — never whether the audit may run.
 */

/** The address of one audit — the canal and the three ids of the route body. */
export type AlvoAuditoriaExistente = Extract<
  NonNullable<AuditoriaDaDevolucao>,
  { situacao: 'agendada' }
>;

/** Why a pedido, or one of its pairs, cannot be audited. */
export type RecusaAuditoria =
  | { motivo: 'pedidoNaoEncontrado' }
  /** A sale no devolução points at. */
  | { motivo: 'semDevolucao' }
  /** The replacement sale of a troca: it lists the entrada, the entrada does not list it. */
  | { motivo: 'pedidoDeTroca' }
  /** A devolução with no origin sale (manual entrada, avulso items). */
  | { motivo: 'semOrigem' }
  /** The devolução was cancelled while its sale stands: nothing was returned by it. */
  | { motivo: 'devolucaoCancelada' }
  /** The origin came through Amazon, whose audit is phase 2. */
  | { motivo: 'amazon' }
  /** The origin has no conta, or its channel is not audited. */
  | { motivo: 'canalNaoAuditado' }
  /** The devolução's operação has `auditarDevolucaoMarketplace` off (`null`: no operação). */
  | { motivo: 'operacaoSemAuditoria'; operacaoNome: string | null };

/** One (origin, entrada) pair, with the numbers the operator knows it by. */
export interface ParAuditoria {
  entradaId: string;
  pedidoOrigemId: string;
  entradaNumero: string | null;
  origemNumero: string | null;
  /** What this devolução returns — how the operator tells one from another. */
  itens: LinhaDevolvida[];
}

/**
 * A sale nobody created a devolução for, whose channel can still be asked: the return
 * or claim may exist on the marketplace alone. Its answer is shown, never stored.
 */
export interface AlvoConsultaDevolucao extends PedidoConsultaDevolucao {
  canal: CanalAuditoriaDevolucao;
  origemNumero: string | null;
  /** May the operator create the integral devolução from it now? */
  podeCriarDevolucao: boolean;
}

export interface AuditoriasLocalizadas {
  /** The pairs the channel can audit. */
  candidatas: ReadonlyArray<ParAuditoria & { alvo: AlvoAuditoriaExistente }>;
  /** The linked pairs it cannot — shown, so a skipped devolução is never silent. */
  recusadas: ReadonlyArray<ParAuditoria & { recusa: RecusaAuditoria }>;
  /** Set instead of `recusa` when a sale with no pair can be asked about directly. */
  consulta: AlvoConsultaDevolucao | null;
  /** Set only when there is no pair at all, and nothing to ask either. */
  recusa: RecusaAuditoria | null;
}

type Doc = Record<string, unknown>;

function texto(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

type LerPedido = (id: string) => Promise<Doc | null>;

/** `getPedido`, reading each document once. */
function lerUmaVez(port: Pick<PedidoDevolucaoDataPort, 'getPedido'>): LerPedido {
  const lidos = new Map<string, Promise<Doc | null>>();
  return (id) => {
    const lido = lidos.get(id) ?? port.getPedido(id);
    lidos.set(id, lido);
    return lido;
  };
}

/** What the sale's devoluções are, for a screen that tells whether amounts repeat. */
export interface DevolucoesDaVenda {
  /** How many return units of it — a cancelled one returns nothing. */
  quantas: number;
  /** The cancelled ones: their audits stay stored, but must not count as a repeat. */
  canceladas: ReadonlySet<string>;
}

/**
 * Read the devoluções of a sale: the ones it lists, plus `outras` — the ones the caller
 * knows by another route (a stored audit). By id only, never a query.
 */
export async function lerDevolucoesDaVenda(
  port: Pick<PedidoDevolucaoDataPort, 'getPedido'>,
  pedidoOrigemId: string,
  outras: readonly string[] = [],
): Promise<DevolucoesDaVenda> {
  return devolucoesDe(lerUmaVez(port), pedidoOrigemId, outras);
}

async function devolucoesDe(
  ler: LerPedido,
  pedidoOrigemId: string,
  outras: readonly string[],
): Promise<DevolucoesDaVenda> {
  const origem = await ler(pedidoOrigemId);
  if (origem === null) return { quantas: 0, canceladas: new Set() };
  const ids = [...new Set([...idsVinculados(origem.entradasRelacionadas), ...outras])];
  const docs = await Promise.all(ids.map(async (id) => ({ id, doc: await ler(id) })));
  return {
    quantas: docs.filter(({ doc }) => devolucaoVale(doc, pedidoOrigemId, origem)).length,
    canceladas: new Set(
      docs.flatMap(({ id, doc }) =>
        doc !== null && devolucaoFoiCancelada(doc, origem) ? [id] : [],
      ),
    ),
  };
}

const semPar = (recusa: RecusaAuditoria): AuditoriasLocalizadas => ({
  candidatas: [],
  recusadas: [],
  consulta: null,
  recusa,
});

/** The conta that sold `origem` and its audited channel (`null`: not audited). */
async function contaDaVenda(port: Pick<PedidoDevolucaoDataPort, 'getIntegracao'>, origem: Doc) {
  const integracaoId = contaIdFromRef(origem.integracaoPedidoOuterRef);
  const conta = integracaoId === null ? null : await port.getIntegracao(integracaoId);
  if (integracaoId === null || conta === null) return null;
  return { integracaoId, tipo: conta.tipo, canal: canalAuditoriaDaIntegracao(conta.tipo) };
}

/** A sale with no devolução: ask its marketplace, or say there is nothing to audit. */
async function semDevolucao(
  port: Pick<PedidoDevolucaoDataPort, 'getIntegracao'>,
  pedidoId: string,
  venda: Doc,
): Promise<AuditoriasLocalizadas> {
  const conta = await contaDaVenda(port, venda);
  if (conta === null || conta.canal === null) return semPar({ motivo: 'semDevolucao' });
  return {
    candidatas: [],
    recusadas: [],
    recusa: null,
    consulta: {
      canal: conta.canal,
      integracaoId: conta.integracaoId,
      pedidoOrigemId: pedidoId,
      origemNumero: texto(venda.numero),
      podeCriarDevolucao: estadoInicialDevolucaoIntegral(venda) !== null,
    },
  };
}

/**
 * Find the audits of `pedidoId` — a sale (its devoluções) or an entrada (its
 * origin sales). Document reads by id only, through the links both sides store:
 * no query, so nothing here can turn into a collection scan (root `CLAUDE.md`
 * rule 1).
 *
 * The ENTRADA's `saidasRelacionadas` is the link that counts, as on the backend.
 * A troca's replacement sale also lists the entrada in `entradasRelacionadas`,
 * and auditing it would ask the marketplace about the wrong order.
 */
export async function localizarAuditoriasDevolucao(
  port: Pick<PedidoDevolucaoDataPort, 'getPedido' | 'getIntegracao' | 'getOperacao'>,
  pedidoId: string,
): Promise<AuditoriasLocalizadas> {
  const ler = lerUmaVez(port);
  const pedido = await ler(pedidoId);
  if (pedido === null) return semPar({ motivo: 'pedidoNaoEncontrado' });

  const ehEntrada = pedido.ehSaida === false;
  const ids = idsVinculados(ehEntrada ? pedido.saidasRelacionadas : pedido.entradasRelacionadas);
  const vinculados = (
    await Promise.all(ids.map(async (id) => ({ id, doc: await ler(id) })))
  ).filter((v): v is { id: string; doc: Doc } => v.doc !== null);
  if (vinculados.length === 0) {
    return ehEntrada ? semPar({ motivo: 'semOrigem' }) : semDevolucao(port, pedidoId, pedido);
  }

  const pares = ehEntrada
    ? vinculados.map((origem) => ({ entrada: { id: pedidoId, doc: pedido }, origem }))
    : vinculados
        .filter(
          ({ doc }) =>
            doc.ehSaida === false && idsVinculados(doc.saidasRelacionadas).includes(pedidoId),
        )
        .map((entrada) => ({ entrada, origem: { id: pedidoId, doc: pedido } }));
  if (pares.length === 0) {
    const ehTroca = vinculados.some(
      ({ doc }) => doc.ehSaida === false && idsVinculados(doc.saidasRelacionadas).length > 0,
    );
    return ehTroca ? semPar({ motivo: 'pedidoDeTroca' }) : semDevolucao(port, pedidoId, pedido);
  }

  const candidatas: Array<ParAuditoria & { alvo: AlvoAuditoriaExistente }> = [];
  const recusadas: Array<ParAuditoria & { recusa: RecusaAuditoria }> = [];
  for (const { entrada, origem } of pares) {
    const par: ParAuditoria = {
      entradaId: entrada.id,
      pedidoOrigemId: origem.id,
      entradaNumero: texto(entrada.doc.numero),
      origemNumero: texto(origem.doc.numero),
      itens: linhasDevolvidas(entrada.doc.itens),
    };
    const lido = await decidirPar(port, ler, entrada, origem);
    if ('motivo' in lido) recusadas.push({ ...par, recusa: lido });
    else candidatas.push({ ...par, alvo: lido });
  }
  return { candidatas, recusadas, consulta: null, recusa: null };
}

/**
 * The channel before the switch: turning the switch on would not help an origin
 * whose channel is not audited, so that must not be the advice given.
 */
async function decidirPar(
  port: Pick<PedidoDevolucaoDataPort, 'getIntegracao' | 'getOperacao'>,
  ler: LerPedido,
  entrada: { id: string; doc: Doc },
  origem: { id: string; doc: Doc },
): Promise<AlvoAuditoriaExistente | RecusaAuditoria> {
  if (devolucaoFoiCancelada(entrada.doc, origem.doc)) return { motivo: 'devolucaoCancelada' };
  // The ORIGIN's conta, never the entrada's own (an operator field): it is the
  // one the backend compares against.
  const conta = await contaDaVenda(port, origem.doc);
  if (conta === null) return { motivo: 'canalNaoAuditado' };
  const { canal, integracaoId } = conta;
  if (canal === null) {
    return { motivo: conta.tipo === INTEGRACAO_TIPO.amazon ? 'amazon' : 'canalNaoAuditado' };
  }

  const operacaoId = idFromRefOrNull(entrada.doc.operacaoPedidoOuterRef);
  const operacao = operacaoId === null ? null : await port.getOperacao(operacaoId);
  if (operacao?.auditarDevolucaoMarketplace !== true) {
    return { motivo: 'operacaoSemAuditoria', operacaoNome: texto(operacao?.nome) };
  }
  return {
    situacao: 'agendada',
    canal,
    integracaoId,
    pedidoOrigemId: origem.id,
    entradaId: entrada.id,
    devolucoesDaVenda: (await devolucoesDe(ler, origem.id, [entrada.id])).quantas,
  };
}
