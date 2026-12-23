/**
 * The price and stock of one variation an Enviar edited (master plan step 11): a task on each flow's
 * own queue, through that queue's producer, for a variation whose edit settled with no problem. The
 * send runs decide everything when they run, from fresh reads: what the price and the stock are,
 * whether a price may go down (`baixar`, the click's "Permitir baixar preços"), whether the store
 * already shows them. A task carries ids only and never touches `ativo`.
 *
 * Nothing under a dry run of the Enviar. Per flow, in order: the flow's valve for this variation's
 * store id (the send run's own question, so only what it would send is queued); the conta's normal
 * tabela or depósito; for stock, a variation the ERP never stocked, at any depósito, keeps the
 * store's number (a kit its components count is not that case); then the enqueue. The queue's
 * refusal is the flow's outcome, never the edit's; anything else is thrown. The price goes first,
 * and each flow is independent of the other.
 *
 * A retried step queues again: within the same minute the task's name is the same and the queue
 * keeps one; later, a second send run finds what the first one wrote.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ORIGEM_TAREFA_ESTOQUE_LI, ORIGEM_TAREFA_PRECO_LI } from '@delfrance/schemas';

import { FLUXO_LI, MODO_LI, decidirAlvo, lerValvula } from '../core/valvulas';
import {
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
  enfileirarTarefaEstoqueLi,
} from '../estoque/agendadorEstoque';
import { lerProdutoEstoqueLi, temEstoqueEmQualquerDepositoLi } from '../estoque/leituraEstoqueErp';
import { kitRestritoLi } from '../estoque/planoEstoqueLi';
import { enfileirarTarefaPrecoLi } from '../preco/agendadorPreco';
import type { EntradaComMotorLi } from './despachoAnuncio';
import { modoDoEnviarLi } from './entradaEnviar';
import { lerContaDoPreflightLi } from './entradaStatus';

/**
 * What happened to one flow of one variation. `sumiu`: the produto was deleted from the ERP during
 * the step; no stock task is queued, and nothing reports the deletion.
 */
export type DesfechoDoFluxoLi =
  | 'na-fila'
  | 'desligado'
  | 'sem-tabela'
  | 'sem-deposito'
  | 'fila-recusou'
  | 'sem-estoque-no-erp'
  | 'sumiu';

async function enfileirarLi(enfileirar: () => Promise<unknown>): Promise<DesfechoDoFluxoLi> {
  try {
    await enfileirar();
    return 'na-fila';
  } catch (err) {
    if (err instanceof LiTarefasDesligadasError || err instanceof LiTarefasTransitoriasError) {
      return 'fila-recusou';
    }
    throw err;
  }
}

/** The price and stock tasks of one settled variation (module header); `null` under a dry run. */
export async function tarefasDoFilhoLi(
  e: EntradaComMotorLi,
  filho: { readonly produtoId: string; readonly idLi: number },
): Promise<{ readonly preco: DesfechoDoFluxoLi; readonly estoque: DesfechoDoFluxoLi } | null> {
  const { contaId, produtoId: raiz } = e.doc;
  const { ambiente, agoraMs } = e.deps;
  if (modoDoEnviarLi(ambiente, contaId, raiz) !== MODO_LI.on) return null;
  const aberto = (fluxo: typeof FLUXO_LI.preco | typeof FLUXO_LI.estoque) =>
    decidirAlvo(lerValvula(fluxo, ambiente), { contaId, recurso: filho.idLi }).modo === MODO_LI.on;
  const precoAberto = aberto(FLUXO_LI.preco);
  const estoqueAberto = aberto(FLUXO_LI.estoque);
  const conta = precoAberto || estoqueAberto ? await lerContaDoPreflightLi(e.db, contaId) : null;
  const { produtoId } = filho;

  let preco: DesfechoDoFluxoLi = 'desligado';
  if (precoAberto) {
    preco =
      conta?.tabelaNormalId == null
        ? 'sem-tabela'
        : await enfileirarLi(() =>
            enfileirarTarefaPrecoLi(e.deps.agendadorPreco, agoraMs, {
              contaId,
              produtoId,
              origem: ORIGEM_TAREFA_PRECO_LI.manual,
              geracao: 0,
              baixar: e.doc.opcoes.baixarPreco,
            }),
          );
  }

  let estoque: DesfechoDoFluxoLi = 'desligado';
  if (estoqueAberto) {
    estoque = conta?.temDeposito === true ? await estoqueDoFilhoLi(e, produtoId) : 'sem-deposito';
  }
  return { preco, estoque };
}

/**
 * `true`: a produto with its own stock (not a kit its components count) and no stock record in any
 * depósito; `null`: the produto is gone from the ERP.
 */
export async function semEstoqueNoErpLi(db: Firestore, produtoId: string): Promise<boolean | null> {
  const produto = await lerProdutoEstoqueLi(db, produtoId);
  if (produto === null) return null;
  return !kitRestritoLi(produto) && !(await temEstoqueEmQualquerDepositoLi(db, produtoId));
}

async function estoqueDoFilhoLi(
  e: EntradaComMotorLi,
  produtoId: string,
): Promise<DesfechoDoFluxoLi> {
  const semEstoque = await semEstoqueNoErpLi(e.db, produtoId);
  if (semEstoque === null) return 'sumiu';
  if (semEstoque) return 'sem-estoque-no-erp';
  return enfileirarLi(() =>
    enfileirarTarefaEstoqueLi(e.deps.agendadorEstoque, e.deps.agoraMs, {
      contaId: e.doc.contaId,
      produtoId,
      origem: ORIGEM_TAREFA_ESTOQUE_LI.publicacao,
      estoqueId: null,
      apagado: false,
      estoqueIds: null,
      geracao: 0,
    }),
  );
}
