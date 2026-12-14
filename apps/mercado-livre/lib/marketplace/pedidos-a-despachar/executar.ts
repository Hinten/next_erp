/**
 * The I/O half of `scripts/pedidos-a-despachar.ts` (Mercado Livre): list each
 * active conta's paid orders, read the shipments that decide, plan, and — with
 * `--apply` — run each pedido through {@link runOrderImport}, the importer the
 * `orders_v2` notification runs. There is no second pedido writer here.
 *
 * Tokens come only from `resolveChannelContext()` (the guarded "one wins"
 * store); this module never refreshes one itself. One call at a time: a
 * Monday run reads at most a few thousand shipments, and sequential calls
 * keep every refresh on the store's single path.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { isGrpcStatusError } from '@delfrance/data/admin';
import { integracaoCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import {
  type DesfechoAplicacao,
  type EvidenciaJsonl,
  type PedidoDoProvedor,
  type PlanoDespachoConta,
  type ResultadoAlvo,
  contarAplicacao,
  linhaDaAplicacao,
  linhaDoPlano,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
} from '@delfrance/data/admin/cli';
import {
  type MercadoLivreApi,
  MercadoLivreError,
  MercadoLivreReauthRequiredError,
  createMercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';

import {
  MercadoLivreContaNotConfiguredError,
  type MercadoLivreContext,
  loadMercadoLivreContext,
} from '../core/mercadoLivre';
import { makePedidoIdMercadoLivre } from '../pedidos/orderIds';
import { MlBillingInfoUnsupportedError } from '../pedidos/orderCliente';
import { MlEnvioItensDivergentesError } from '../pedidos/orderImport';
import { OrderItemsIncompleteError } from '../pedidos/orderMapping';
import {
  MlLogisticTypeInvalidoError,
  MlPrazoDespachoDataIncompleteError,
  MlPrazoDespachoNotFoundError,
} from '../pedidos/orderPrazoDespacho';
import { MlStatusDesconhecidoError } from '../pedidos/orderStatusMaps';
import { runOrderImport } from '../pedidos/runOrderImport';
import {
  AplicacaoMercadoLivreRecusadaError,
  ORDER_STATUS_PAGO_ML,
  classificarPedidoMl,
  ehAplicacaoMlRecusada,
  precisaLerEnvio,
} from './classificar';

/** `GET /orders/search` page size (ML's maximum). */
export const PAGINA_PEDIDOS_ML = 50;

/** Page cap per conta: 200 × 50 = 10,000 paid orders in the window. */
export const MAX_PAGINAS_PEDIDOS_ML = 200;

/** `getAll` chunk for the pedido existence check. */
const LOTE_EXISTENCIA = 100;

export interface OpcoesExecucaoMl {
  readonly db: Firestore;
  readonly apply: boolean;
  /** `null` ⇒ every active conta. */
  readonly contas: readonly string[] | null;
  readonly dias: number;
  /** ONE clock read for the window. */
  readonly agoraMs: number;
  readonly evidencia: EvidenciaJsonl;
  readonly log: (linha: string) => void;
}

export interface ResumoExecucaoMl {
  readonly contas: number;
  readonly contasComErro: number;
  readonly encontrados: number;
  readonly aDespachar: number;
  readonly criar: number;
  readonly atualizar: number;
  /** Orders whose shipment could not be read — never counted as "nothing to do". */
  readonly enviosNaoLidos: number;
  readonly aplicacao: Readonly<Record<DesfechoAplicacao, number>> | null;
}

/* -------------------------------------------------------------------------- */

/** The expected per-order / per-conta failures; anything else is a bug and rethrows. */
function falhaContida(err: unknown): err is Error {
  return (
    err instanceof MercadoLivreError ||
    err instanceof MercadoLivreContaNotConfiguredError ||
    err instanceof MlEnvioItensDivergentesError ||
    err instanceof OrderItemsIncompleteError ||
    err instanceof MlBillingInfoUnsupportedError ||
    err instanceof MlLogisticTypeInvalidoError ||
    err instanceof MlPrazoDespachoDataIncompleteError ||
    err instanceof MlPrazoDespachoNotFoundError ||
    err instanceof MlStatusDesconhecidoError ||
    isGrpcStatusError(err)
  );
}

/** `invalid_client` stops EVERYTHING, before any containment can swallow it. */
function pararSeAplicacaoRecusada(err: unknown): void {
  if (ehAplicacaoMlRecusada(err)) throw new AplicacaoMercadoLivreRecusadaError();
}

/** A short, payload-free description of a contained error. */
function descreverErro(err: Error): string {
  const status =
    'status' in err && typeof err.status === 'number' ? ` (HTTP ${String(err.status)})` : '';
  return `${err.name}${status}: ${err.message.slice(0, 200)}`;
}

function numeroDoCampo(data: Record<string, unknown> | undefined, campo: string): number | null {
  const v = data?.[campo];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^[0-9]+$/.test(v)) return Number(v);
  return null;
}

interface ContaMl {
  readonly integracaoId: string;
  readonly userId: number | null;
}

async function listarContasMl(db: Firestore): Promise<ContaMl[]> {
  const snap = await integracaoCollection
    .ref(db, {})
    .where('tipo', '==', INTEGRACAO_TIPO.mercadoLivre)
    .where('ativo', '==', true)
    .get();
  return snap.docs.map((doc) => ({
    integracaoId: doc.id,
    // Read raw, as the order backfill does: the one field the search needs.
    userId: numeroDoCampo(doc.data(), 'user_id'),
  }));
}

async function pedidosExistentes(db: Firestore, ids: readonly string[]): Promise<Set<string>> {
  const existentes = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE_EXISTENCIA) {
    const refs = ids.slice(i, i + LOTE_EXISTENCIA).map((id) => pedidoCollection.docRef(db, {}, id));
    if (refs.length === 0) continue;
    for (const snap of await db.getAll(...refs)) if (snap.exists) existentes.add(snap.id);
  }
  return existentes;
}

interface ListagemConta {
  readonly pedidos: PedidoDoProvedor[];
  readonly truncado: boolean;
  readonly enviosNaoLidos: number;
}

async function listarPedidosDaConta(
  api: MercadoLivreApi,
  integracaoId: string,
  userId: number,
  desdeIso: string,
  log: (linha: string) => void,
): Promise<ListagemConta> {
  const pedidos: PedidoDoProvedor[] = [];
  // The orders of one cart share a shipment: read it once.
  const envios = new Map<number, { status: string | null; logisticType: string | null }>();
  let enviosNaoLidos = 0;
  let offset = 0;
  for (let pagina = 1; ; pagina += 1) {
    const page = await api.searchOrders({
      seller: userId,
      'order.status': ORDER_STATUS_PAGO_ML,
      'order.date_created.from': desdeIso,
      sort: 'date_asc',
      limit: PAGINA_PEDIDOS_ML,
      offset,
    });
    const linhas = page.results;
    if (linhas.length === 0) return { pedidos, truncado: false, enviosNaoLidos };

    for (const order of linhas) {
      const shippingId = order.shipping?.id ?? null;
      const linha = {
        orderStatus: order.status ?? null,
        tags: order.tags ?? [],
        temEnvio: shippingId != null,
      };
      let envio: { status: string | null; logisticType: string | null } | null = null;
      if (precisaLerEnvio(linha) && shippingId != null) {
        try {
          envio = envios.get(shippingId) ?? null;
          if (envio === null) {
            const s = await api.getShipment(shippingId);
            envio = { status: s.status ?? null, logisticType: s.logistic?.type ?? null };
            envios.set(shippingId, envio);
          }
        } catch (err) {
          pararSeAplicacaoRecusada(err);
          // A dead grant ends the conta: every later call would fail the same way.
          if (err instanceof MercadoLivreReauthRequiredError) throw err;
          if (!(err instanceof MercadoLivreError)) throw err;
          enviosNaoLidos += 1;
          log(
            `  ! conta ${integracaoId}: envio do pedido ${String(order.id)} não lido — ${descreverErro(err)}`,
          );
        }
      }
      pedidos.push({
        chave: String(order.id),
        pedidoId: makePedidoIdMercadoLivre(integracaoId, order.id, order.pack_id ?? null),
        decisao: classificarPedidoMl({ ...linha, envio }),
      });
    }

    offset += linhas.length;
    const total = page.paging?.total ?? null;
    if (total != null && offset >= total) return { pedidos, truncado: false, enviosNaoLidos };
    if (pagina >= MAX_PAGINAS_PEDIDOS_ML) return { pedidos, truncado: true, enviosNaoLidos };
  }
}

/** Map one importer result onto the shared outcome. */
function desfechoDaImportacao(r: Awaited<ReturnType<typeof runOrderImport>>): {
  desfecho: DesfechoAplicacao;
  detalhe: string;
} {
  if (r.skipped !== null) return { desfecho: 'ignorado', detalhe: r.skipped };
  // The importer does not report "nothing changed": an existing pedido it
  // re-ran is an update (its own staleness gates decide what is written).
  return r.created
    ? { desfecho: 'criado', detalhe: 'created' }
    : { desfecho: 'atualizado', detalhe: 'importado' };
}

interface AplicacaoDaConta {
  readonly resultados: ResultadoAlvo[];
  /** Set when the conta's grant died mid-run: the rest of its pedidos were not tried. */
  readonly interrompida: string | null;
}

async function aplicar(
  db: Firestore,
  ctx: MercadoLivreContext,
  plano: PlanoDespachoConta,
  opcoes: OpcoesExecucaoMl,
): Promise<AplicacaoDaConta> {
  const resultados: ResultadoAlvo[] = [];
  let interrompida: string | null = null;
  // One import per PEDIDO: the importer resolves a cart's whole pack from any
  // one of its orders, so the second order of a pack would only redo it.
  const feitos = new Set<string>();
  for (const alvo of plano.alvos) {
    if (feitos.has(alvo.pedidoId)) continue;
    feitos.add(alvo.pedidoId);
    let resultado: ResultadoAlvo;
    try {
      const r = await runOrderImport(db, ctx, Number(alvo.chave));
      resultado = {
        chave: alvo.chave,
        pedidoId: r.pedidoId ?? alvo.pedidoId,
        ...desfechoDaImportacao(r),
      };
    } catch (err) {
      pararSeAplicacaoRecusada(err);
      if (!falhaContida(err)) throw err;
      resultado = {
        chave: alvo.chave,
        pedidoId: alvo.pedidoId,
        desfecho: 'falha',
        detalhe: descreverErro(err),
      };
      // A dead grant fails every later call the same way: stop this conta.
      if (err instanceof MercadoLivreReauthRequiredError) interrompida = resultado.detalhe;
    }
    resultados.push(resultado);
    opcoes.evidencia.escrever({ kind: 'resultado', integracaoId: ctx.integracaoId, ...resultado });
    if (resultado.desfecho === 'falha') {
      opcoes.log(`  ! conta ${ctx.integracaoId}: pedido ${alvo.chave} — ${resultado.detalhe}`);
    }
    if (interrompida !== null) break;
  }
  return { resultados, interrompida };
}

export async function executarPedidosADespacharMl(
  opcoes: OpcoesExecucaoMl,
): Promise<ResumoExecucaoMl> {
  const { db, log, evidencia } = opcoes;
  const desdeIso = new Date(opcoes.agoraMs - opcoes.dias * 86_400_000).toISOString();
  const todas = await listarContasMl(db);
  const contas = opcoes.contas
    ? opcoes.contas.map(
        (id) =>
          todas.find((c) => c.integracaoId === id) ?? {
            integracaoId: id,
            userId: null,
            ausente: true,
          },
      )
    : todas;

  let contasComErro = 0;
  let encontrados = 0;
  let aDespachar = 0;
  let criar = 0;
  let atualizar = 0;
  let enviosNaoLidos = 0;
  const todosResultados: ResultadoAlvo[] = [];

  for (const conta of contas) {
    const { integracaoId } = conta;
    let falhou = false;
    const erroDaConta = (motivo: string): void => {
      falhou = true;
      evidencia.escrever({ kind: 'conta-erro', integracaoId, erro: motivo });
      log(`conta ${integracaoId}: NÃO LIDA — ${motivo}`);
    };
    if ('ausente' in conta) {
      erroDaConta('não é uma integração Mercado Livre ativa neste projeto');
      contasComErro += 1;
      continue;
    }
    if (conta.userId === null) {
      erroDaConta('integração sem user_id — reconecte a conta');
      contasComErro += 1;
      continue;
    }
    try {
      const ctx = await loadMercadoLivreContext(db, integracaoId);
      const canal = await ctx.resolveChannelContext();
      const api = createMercadoLivreApi({
        getAccessToken: canal.getAccessToken,
        onAccessTokenRejected: canal.invalidateAccessToken,
      });
      const listagem = await listarPedidosDaConta(api, integracaoId, conta.userId, desdeIso, log);
      const existentes = await pedidosExistentes(db, pedidoIdsParaConferir(listagem.pedidos));
      const plano = planejarDespachoDaConta(listagem.pedidos, existentes);

      encontrados += plano.encontrados;
      aDespachar += plano.aDespachar;
      criar += plano.criar;
      atualizar += plano.atualizar;
      enviosNaoLidos += listagem.enviosNaoLidos;
      evidencia.escrever({
        kind: 'plano',
        integracaoId,
        desde: desdeIso,
        encontrados: plano.encontrados,
        aDespachar: plano.aDespachar,
        pedidos: plano.pedidos,
        criar: plano.criar,
        atualizar: plano.atualizar,
        ignoradosPorMotivo: plano.ignoradosPorMotivo,
        enviosNaoLidos: listagem.enviosNaoLidos,
        truncado: listagem.truncado,
        alvos: plano.alvos.map((a) => ({ orderId: a.chave, pedidoId: a.pedidoId, acao: a.acao })),
      });
      log(linhaDoPlano(integracaoId, plano));
      if (listagem.truncado) {
        log(
          `  ! conta ${integracaoId}: listagem TRUNCADA em ${String(MAX_PAGINAS_PEDIDOS_ML)} páginas — rode com --dias menor`,
        );
      }
      if (listagem.enviosNaoLidos > 0 || listagem.truncado) falhou = true;

      if (opcoes.apply && plano.alvos.length > 0) {
        const { resultados, interrompida } = await aplicar(db, ctx, plano, opcoes);
        todosResultados.push(...resultados);
        log(linhaDaAplicacao(integracaoId, contarAplicacao(resultados)));
        if (interrompida !== null) erroDaConta(`aplicação interrompida — ${interrompida}`);
      }
    } catch (err) {
      pararSeAplicacaoRecusada(err);
      if (!falhaContida(err)) throw err;
      erroDaConta(descreverErro(err));
    }
    if (falhou) contasComErro += 1;
  }

  return {
    contas: contas.length,
    contasComErro,
    encontrados,
    aDespachar,
    criar,
    atualizar,
    enviosNaoLidos,
    aplicacao: opcoes.apply ? contarAplicacao(todosResultados) : null,
  };
}
