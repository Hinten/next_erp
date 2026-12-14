/**
 * The I/O half of the read-only "pedidos a despachar" report for Amazon
 * (`scripts/pedidos-a-despachar.ts`; the pure half is `pedidosADespachar.ts`,
 * the runbook `scripts/pedidos-a-despachar.README.md`).
 *
 * ## Why it only READS
 *
 * Amazon is held back at the cutover: its App Hosting backend and its functions
 * are not deployed, and the read switch is off in production. The label, the
 * NF-e upload and the Easy Ship scheduling are not live either, so importing an
 * order now would create a pedido that nothing deployed can move forward. The
 * report therefore writes NO document of its own and has no `--apply`: it says,
 * per conta, how many orders are waiting to ship and how many pedidos an import
 * WOULD create or update. Until the channel is live, operators ship from Seller
 * Central's "Unshipped" view.
 *
 * The ONE write it can cause is the context's own, on the channel's guarded
 * token path (`core/contexto.ts`): a stale access token is refreshed and
 * persisted (`credenciais/current`, three fields), and a standing
 * `amazonSegredoLwaRecusado` aviso is resolved — exactly what every Amazon flow
 * does. The report never refreshes a token by any other way.
 *
 * ## Per conta, in order
 *
 *  1. The conta id must be the conta-id grammar (`id-de-conta-invalido`).
 *  2. **The poll.** A `pollPedidosAmazon/{conta}` document means the backstop
 *     poll has run for this conta: the report SKIPS it (`poll-ativo`), with zero
 *     calls. `searchOrders` refills ≈ one token every 179 s per app and seller,
 *     so a second reader would make the poll throttle itself — and that conta
 *     is already being imported anyway (`estrutura.test.ts` allows this module
 *     as `searchOrders`' second caller for exactly this reason).
 *  3. **The context** (`loadAmazonContext`): the read switch, the conta, the
 *     stored credential. Every refusal is the conta's outcome, its token read
 *     off the ONE read-failure ladder (`falhaLeituraAmazon.ts`) plus the error's
 *     class name (never its message: an `AmazonError` message embeds the path).
 *  4. **The read**: pages of the package's `buscarPedidosADespachar` (created in
 *     the last `--dias` days, Brazil marketplace, merchant-fulfilled, still to
 *     ship, the FULFILLMENT block only — no buyer data, D5), each through the
 *     forced-refresh-once rule, at most {@link MAX_PAGINAS_DESPACHO_AMAZON}
 *     pages. More pages left ⇒ the result says `truncada`. A page announcing
 *     the very token it was asked with ends the read (`paginacao-repetida`).
 *  5. **The plan**: one `getAll` (field mask empty: keys only) of the pedido ids
 *     to ship, then the shared `planejarDespachoDaConta`.
 *
 * Anything the ladder does not name (a Firestore error, the LWA pair missing, a
 * bug) is RETHROWN: the shell aborts the run.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { pedidoCollection, pollPedidosAmazonCollection } from '@delfrance/data/admin/collections';
import {
  type PlanoDespachoConta,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
} from '@delfrance/data/admin/cli';
import { MARKETPLACE_ID_BR, buscarPedidosADespachar } from '@delfrance/integrations-amazon-sp-api';

import type { AmbienteAmazon } from '../env';
import { type ContaAmazonResumo, idDeContaValido, listarContasAmazon } from '../core/contas';
import { type ContextoAmazon, loadAmazonContext } from '../core/contexto';
import type { LoggerAmazon } from '../core/log';
import { executarComRenovacaoUnica } from '../core/renovacaoUnica';
import {
  FALHA_LEITURA_AMAZON,
  type FalhaLeituraAmazon,
  classificarFalhaDeLeituraAmazon,
} from './falhaLeituraAmazon';
import { type PedidoADespacharAmazon, lerPaginaADespacharAmazon } from './pedidosADespachar';

/** The flow the call lines carry (`jsonPayload.fluxo`). */
export const FLUXO_DESPACHO_AMAZON = 'relatorio-despacho';

/**
 * Pages read per conta at most: 1 000 orders. The `searchOrders` bucket holds
 * 20 tokens and refills ≈ one every 179 s, so this leaves half of a full
 * bucket, and a second run straight after the first still fits.
 */
export const MAX_PAGINAS_DESPACHO_AMAZON = 10;

/** Rows per page: the model's maximum. */
export const LINHAS_POR_PAGINA_DESPACHO_AMAZON = 100;

const DIA_MS = 24 * 60 * 60 * 1000;

/** The most document refs one `getAll` carries. */
const LOTE_GET_ALL = 100;

/** Why a conta was not read: the read ladder's token, or one of the report's own. */
export type MotivoNaoLidaDespachoAmazon =
  | Exclude<FalhaLeituraAmazon, 'relancar'>
  | 'id-de-conta-invalido'
  | 'conta-nao-listada'
  | 'paginacao-repetida';

export type ResultadoContaDespachoAmazon =
  | {
      readonly tipo: 'lida';
      readonly integracaoId: string;
      readonly nome: string;
      readonly plano: PlanoDespachoConta;
      /** Every order read, in page order (the plan dedupes; this list does not). */
      readonly pedidos: readonly PedidoADespacharAmazon[];
      /** Rows without a usable `orderId`: counted, never planned. */
      readonly linhasInvalidas: number;
      readonly paginas: number;
      /** More pages were left after {@link MAX_PAGINAS_DESPACHO_AMAZON}: the counts are a floor. */
      readonly truncada: boolean;
    }
  | {
      readonly tipo: 'pulada';
      readonly integracaoId: string;
      readonly nome: string;
      readonly motivo: 'poll-ativo';
    }
  | {
      readonly tipo: 'nao-lida';
      readonly integracaoId: string;
      readonly nome: string;
      readonly motivo: MotivoNaoLidaDespachoAmazon;
      /** The refusing error's class name, when an error refused it. Never its message. */
      readonly classe: string | null;
      readonly paginasLidas: number;
    };

export interface OpcoesRelatorioDespachoAmazon {
  /** `--conta`: only these contas (inactive or unknown ones are reported, never read). `null` ⇒ every active one. */
  readonly contas: readonly string[] | null;
  /** `--dias`: the window of order CREATION. */
  readonly dias: number;
}

export interface DepsRelatorioDespachoAmazon {
  /** The process environment: the read switch and the LWA pair (`core/contexto.ts`). */
  readonly ambiente: AmbienteAmazon;
  /** Now, in ms. */
  readonly agora: () => number;
  readonly logger: LoggerAmazon;
  /** Test seams, forwarded to the context as-is. */
  readonly fetch?: typeof globalThis.fetch;
  readonly gerarCorrelationId?: () => string;
}

export interface RelatorioDespachoAmazon {
  /** The `createdAfter` every conta's read used (ISO-8601). */
  readonly criadosDesde: string;
  readonly contas: readonly ResultadoContaDespachoAmazon[];
}

/** Whether the run should exit non-zero: a conta that could not be read, or was read only in part. */
export function relatorioDespachoIncompleto(relatorio: RelatorioDespachoAmazon): boolean {
  return relatorio.contas.some((c) => c.tipo === 'nao-lida' || (c.tipo === 'lida' && c.truncada));
}

/** The contas to report on, in the listing's order (`nome`), then any `--conta` it did not list. */
function contasAlvo(
  listadas: readonly ContaAmazonResumo[],
  pedidas: readonly string[] | null,
): { readonly conta: ContaAmazonResumo; readonly listada: boolean }[] {
  if (pedidas === null) {
    return listadas.filter((c) => c.ativo).map((conta) => ({ conta, listada: true }));
  }
  const porId = new Map(listadas.map((c) => [c.integracaoId, c]));
  return pedidas.map((id) => {
    const conta = porId.get(id);
    return conta === undefined
      ? { conta: { integracaoId: id, nome: '', ativo: false }, listada: false }
      : { conta, listada: true };
  });
}

/** Which of `ids` exist, read keys only (an empty field mask). */
async function existentes(
  db: Firestore,
  ref: (id: string) => DocumentReference,
  ids: readonly string[],
): Promise<Set<string>> {
  const achados = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE_GET_ALL) {
    const lote = ids.slice(i, i + LOTE_GET_ALL);
    if (lote.length === 0) continue;
    const snaps = await db.getAll(...lote.map(ref), { fieldMask: [] });
    for (const snap of snaps) if (snap.exists) achados.add(snap.id);
  }
  return achados;
}

/** One conta, read (module header, steps 1–5). */
async function lerConta(
  db: Firestore,
  conta: ContaAmazonResumo,
  criadosDesde: string,
  deps: DepsRelatorioDespachoAmazon,
): Promise<ResultadoContaDespachoAmazon> {
  const { integracaoId, nome } = conta;
  const naoLida = (
    motivo: MotivoNaoLidaDespachoAmazon,
    classe: string | null,
    paginasLidas: number,
  ): ResultadoContaDespachoAmazon => ({
    tipo: 'nao-lida',
    integracaoId,
    nome,
    motivo,
    classe,
    paginasLidas,
  });

  // 1. The id.
  if (!idDeContaValido(integracaoId)) return naoLida('id-de-conta-invalido', null, 0);

  // 2. A live poll owns this conta's searchOrders budget.
  const poll = await existentes(db, (id) => pollPedidosAmazonCollection.docRef(db, {}, id), [
    integracaoId,
  ]);
  if (poll.has(integracaoId)) return { tipo: 'pulada', integracaoId, nome, motivo: 'poll-ativo' };

  // 3. The context.
  let contexto: ContextoAmazon;
  try {
    contexto = await loadAmazonContext(db, integracaoId, {
      ambiente: deps.ambiente,
      agora: deps.agora,
      logger: deps.logger,
      registro: {
        fluxo: FLUXO_DESPACHO_AMAZON,
        tentativa: null,
        idTarefa: null,
        idNotificacao: null,
      },
      fetch: deps.fetch,
      gerarCorrelationId: deps.gerarCorrelationId,
    });
  } catch (err) {
    const token = classificarFalhaDeLeituraAmazon(err);
    if (token === FALHA_LEITURA_AMAZON.relancar) throw err;
    return naoLida(token, (err as { name: string }).name, 0);
  }

  // 4. The read.
  const pedidos: PedidoADespacharAmazon[] = [];
  let linhasInvalidas = 0;
  let paginas = 0;
  let token: string | null = null;
  let truncada = false;
  for (;;) {
    if (paginas >= MAX_PAGINAS_DESPACHO_AMAZON) {
      truncada = true;
      break;
    }
    const tokenDaPagina: string | null = token;
    let resposta: Awaited<ReturnType<typeof buscarPedidosADespachar>>;
    try {
      resposta = await executarComRenovacaoUnica(contexto, () =>
        buscarPedidosADespachar(contexto.cliente, {
          createdAfter: criadosDesde,
          marketplaceIds: MARKETPLACE_ID_BR,
          maxResultsPerPage: LINHAS_POR_PAGINA_DESPACHO_AMAZON,
          paginationToken: tokenDaPagina,
        }),
      );
    } catch (err) {
      const classe = classificarFalhaDeLeituraAmazon(err);
      if (classe === FALHA_LEITURA_AMAZON.relancar) throw err;
      return naoLida(classe, (err as { name: string }).name, paginas);
    }
    paginas += 1;
    const pagina = lerPaginaADespacharAmazon(integracaoId, resposta.dados.orders);
    pedidos.push(...pagina.pedidos);
    linhasInvalidas += pagina.linhasInvalidas;
    const proximo = resposta.dados.pagination?.nextToken ?? null;
    if (proximo === null) break;
    if (proximo === tokenDaPagina) return naoLida('paginacao-repetida', null, paginas);
    token = proximo;
  }

  // 5. The plan.
  const existe = await existentes(
    db,
    (id) => pedidoCollection.docRef(db, {}, id),
    pedidoIdsParaConferir(pedidos),
  );
  return {
    tipo: 'lida',
    integracaoId,
    nome,
    plano: planejarDespachoDaConta(pedidos, existe),
    pedidos,
    linhasInvalidas,
    paginas,
    truncada,
  };
}

/**
 * The report (module header): every active Amazon conta, or the `--conta` ones,
 * one after the other. Nothing is written by the report itself.
 */
export async function executarRelatorioDespachoAmazon(
  db: Firestore,
  opcoes: OpcoesRelatorioDespachoAmazon,
  deps: DepsRelatorioDespachoAmazon,
): Promise<RelatorioDespachoAmazon> {
  const criadosDesde = new Date(deps.agora() - opcoes.dias * DIA_MS).toISOString();
  const { contas: listadas } = await listarContasAmazon(db);
  const contas: ResultadoContaDespachoAmazon[] = [];
  for (const { conta, listada } of contasAlvo(listadas, opcoes.contas)) {
    if (!listada) {
      contas.push({
        tipo: 'nao-lida',
        integracaoId: conta.integracaoId,
        nome: conta.nome,
        motivo: 'conta-nao-listada',
        classe: null,
        paginasLidas: 0,
      });
      continue;
    }
    if (!conta.ativo) {
      contas.push({
        tipo: 'nao-lida',
        integracaoId: conta.integracaoId,
        nome: conta.nome,
        motivo: FALHA_LEITURA_AMAZON.contaInativa,
        classe: null,
        paginasLidas: 0,
      });
      continue;
    }
    contas.push(await lerConta(db, conta, criadosDesde, deps));
  }
  return { criadosDesde, contas };
}
