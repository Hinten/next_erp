import {
  ESTADO_PEDIDO,
  INTEGRACAO_TIPO,
  canalAuditoriaDaIntegracao,
  contaIdFromRef,
  idFromRefOrNull,
  linhasDevolvidas,
  type LinhaDevolvida,
} from '@delfrance/schemas';
import { idsVinculados, type AuditoriaDaDevolucao } from './devolucao';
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
  /**
   * How many devoluções the ORIGIN sale lists. Above one, an audit that answers for
   * the whole sale repeats its amounts on each of them, and the screen says so.
   */
  devolucoesDaVenda: number;
}

export interface AuditoriasLocalizadas {
  /** The pairs the channel can audit. */
  candidatas: ReadonlyArray<ParAuditoria & { alvo: AlvoAuditoriaExistente }>;
  /** The linked pairs it cannot — shown, so a skipped devolução is never silent. */
  recusadas: ReadonlyArray<ParAuditoria & { recusa: RecusaAuditoria }>;
  /** Set only when there is no pair at all. */
  recusa: RecusaAuditoria | null;
}

type Doc = Record<string, unknown>;

function texto(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

const semPar = (recusa: RecusaAuditoria): AuditoriasLocalizadas => ({
  candidatas: [],
  recusadas: [],
  recusa,
});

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
  const pedido = await port.getPedido(pedidoId);
  if (pedido === null) return semPar({ motivo: 'pedidoNaoEncontrado' });

  const ehEntrada = pedido.ehSaida === false;
  const ids = idsVinculados(ehEntrada ? pedido.saidasRelacionadas : pedido.entradasRelacionadas);
  const vinculados = (
    await Promise.all(ids.map(async (id) => ({ id, doc: await port.getPedido(id) })))
  ).filter((v): v is { id: string; doc: Doc } => v.doc !== null);
  if (vinculados.length === 0) {
    return semPar({ motivo: ehEntrada ? 'semOrigem' : 'semDevolucao' });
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
    return semPar({ motivo: ehTroca ? 'pedidoDeTroca' : 'semDevolucao' });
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
      devolucoesDaVenda: new Set([...idsVinculados(origem.doc.entradasRelacionadas), entrada.id])
        .size,
    };
    const lido = await decidirPar(port, entrada, origem);
    if ('motivo' in lido) recusadas.push({ ...par, recusa: lido });
    else candidatas.push({ ...par, alvo: lido });
  }
  return { candidatas, recusadas, recusa: null };
}

/**
 * The channel before the switch: turning the switch on would not help an origin
 * whose channel is not audited, so that must not be the advice given.
 */
async function decidirPar(
  port: Pick<PedidoDevolucaoDataPort, 'getIntegracao' | 'getOperacao'>,
  entrada: { id: string; doc: Doc },
  origem: { id: string; doc: Doc },
): Promise<AlvoAuditoriaExistente | RecusaAuditoria> {
  // `conferirSaldo`'s rule (`devolucao.ts`): cancelling releases the units, unless the
  // sale is itself cancelled and the entrada is its fiscal-only return.
  if (
    entrada.doc.estado === ESTADO_PEDIDO.cancelado &&
    origem.doc.estado !== ESTADO_PEDIDO.cancelado
  ) {
    return { motivo: 'devolucaoCancelada' };
  }
  // The ORIGIN's conta, never the entrada's own (an operator field): it is the
  // one the backend compares against.
  const integracaoId = contaIdFromRef(origem.doc.integracaoPedidoOuterRef);
  const conta = integracaoId === null ? null : await port.getIntegracao(integracaoId);
  if (integracaoId === null || conta === null) return { motivo: 'canalNaoAuditado' };
  const canal = canalAuditoriaDaIntegracao(conta.tipo);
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
  };
}
