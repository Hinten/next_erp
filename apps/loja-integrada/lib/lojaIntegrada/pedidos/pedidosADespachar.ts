/**
 * "Pedidos a despachar" — the PURE half of the one-time script that brings the
 * Loja Integrada orders still waiting to ship into the ERP after the cutover
 * (`scripts/pedidos-a-despachar.ts`, runbook `scripts/pedidos-a-despachar.README.md`).
 *
 * What is here: which situação codigos mean "paid and not yet shipped", how a
 * search row is read for its codigo and its pedido id, and how one import's
 * outcome folds into the shared tally (`@delfrance/data/admin/cli`). The I/O —
 * the conta list, the paced search, the existence read and the import — is
 * `./pedidosADespacharExecucao.ts`.
 *
 * Pure and total: no clock, no network, no Firestore. Codigos are compared
 * EXACTLY, as everywhere in this app: no trim, no case fold.
 */
import type {
  DecisaoDespacho,
  DesfechoAplicacao,
  PedidoDoProvedor,
} from '@delfrance/data/admin/cli';
import type { PedidoBuscaLinhaLi } from '@delfrance/integrations-loja-integrada';
import {
  CODIGO_SITUACAO_LI,
  codigoSituacaoLiSchema,
  numeroPedidoLiSchema,
} from '@delfrance/schemas';

import type { ResultadoNotificacaoLi } from '../notificacoes/notificacao';
import { idPedidoLi } from './orderIdsLi';

/**
 * The codigos of an order that is PAID and still has to be shipped by us:
 * `pedido_pago`, `faturado`, `em_producao` and `pedido_em_separacao`.
 *
 * Deliberately OUT, though the platform counts them as paid
 * (`CODIGOS_LI_PAGO`):
 *  - `pronto_para_retirada`: the goods wait at the store for the buyer to collect,
 *    so there is nothing to dispatch;
 *  - `pedido_enviado` and `pedido_entregue`: already shipped.
 *
 * And OUT because they are not a sale to ship: `pagamento_em_disputa` (a disputed
 * payment must not ship), every unpaid codigo (`pedido_efetuado`,
 * `aguardando_pagamento`, `pagamento_em_analise`) and every reversal.
 */
export const CODIGOS_A_DESPACHAR_LI: ReadonlySet<string> = new Set<string>([
  CODIGO_SITUACAO_LI.pedidoPago,
  CODIGO_SITUACAO_LI.faturado,
  CODIGO_SITUACAO_LI.emProducao,
  CODIGO_SITUACAO_LI.pedidoEmSeparacao,
]);

/** The motivo of a row whose codigo is absent, not a string or not in the platform's catalogue. */
export const MOTIVO_SITUACAO_DESCONHECIDA_LI = 'situacao-desconhecida';

/** The motivo of a row whose `numero` is not a canonical positive integer. */
export const MOTIVO_NUMERO_INVALIDO_LI = 'numero-invalido';

/**
 * Whether an order still has to be dispatched, by its situação codigo alone.
 * `null` (a row with no readable codigo) and a codigo the catalogue does not
 * know are `situacao-desconhecida`; any other codigo out of
 * {@link CODIGOS_A_DESPACHAR_LI} is `situacao-<codigo>`.
 */
export function classificarPedidoLi(codigo: string | null): DecisaoDespacho {
  if (codigo === null || !codigoSituacaoLiSchema.safeParse(codigo).success) {
    return { despachar: false, motivo: MOTIVO_SITUACAO_DESCONHECIDA_LI };
  }
  if (CODIGOS_A_DESPACHAR_LI.has(codigo)) return { despachar: true };
  return { despachar: false, motivo: `situacao-${codigo}` };
}

/**
 * The situação codigo a search row carries (`situacao.codigo`, confirmed by the
 * owner's `pedido-search-*` captures), or `null` when the row has none a
 * string can be read from. The row schema is the poller's own
 * (`liPedidoBuscaLinhaSchema`, `.passthrough()`), so `situacao` rides along
 * unvalidated: a row that lacks it classifies as unknown and never fails its page.
 */
export function codigoDaLinhaLi(linha: PedidoBuscaLinhaLi): string | null {
  const situacao: unknown = linha.situacao;
  if (typeof situacao !== 'object' || situacao === null) return null;
  const codigo: unknown = (situacao as { readonly codigo?: unknown }).codigo;
  return typeof codigo === 'string' ? codigo : null;
}

/**
 * The canonical `numero` of a row (the task payload's grammar), or `null` —
 * the poller's own reading (`pollPedidos.ts`, `lerLinha`).
 */
export function numeroDaLinhaLi(linha: PedidoBuscaLinhaLi): string | null {
  const chave = String(linha.numero);
  return numeroPedidoLiSchema.safeParse(chave).success ? chave : null;
}

/**
 * One search row as the shared plan reads it: its `numero` as the order key,
 * the pedido the importer writes it to (`idPedidoLi`, the import's own digest)
 * and the classifier's verdict. A row whose `numero` is not canonical cannot
 * name a pedido: it is left out as {@link MOTIVO_NUMERO_INVALIDO_LI}, with an
 * empty pedido id the plan never reads (it reads one only for an order to dispatch).
 */
export function pedidoDoProvedorLi(contaId: string, linha: PedidoBuscaLinhaLi): PedidoDoProvedor {
  const numero = numeroDaLinhaLi(linha);
  if (numero === null) {
    return {
      chave: String(linha.numero),
      pedidoId: '',
      decisao: { despachar: false, motivo: MOTIVO_NUMERO_INVALIDO_LI },
    };
  }
  return {
    chave: numero,
    pedidoId: idPedidoLi(contaId, Number(numero)),
    decisao: classificarPedidoLi(codigoDaLinhaLi(linha)),
  };
}

/** The contas one run visits. */
export interface SelecaoDeContasLi {
  /** In the listing's order (by `nome`), each once. */
  readonly alvos: readonly string[];
  /** `--conta` ids that name no Loja Integrada conta: each is an error line, never a silent skip. */
  readonly inexistentes: readonly string[];
  /** Inactive contas left out of a run with no `--conta`. */
  readonly inativasFora: number;
}

/**
 * Which contas a run visits: every ACTIVE one when no `--conta` was given;
 * otherwise exactly the ones named (an inactive one included, so the context
 * loader refuses it out loud instead of the run skipping it silently).
 */
export function selecionarContasLi(
  contas: readonly { readonly integracaoId: string; readonly ativo: boolean }[],
  pedidas: readonly string[] | null,
): SelecaoDeContasLi {
  if (pedidas === null) {
    return {
      alvos: contas.filter((c) => c.ativo).map((c) => c.integracaoId),
      inexistentes: [],
      inativasFora: contas.filter((c) => !c.ativo).length,
    };
  }
  const existentes = new Set(contas.map((c) => c.integracaoId));
  const unicas = [...new Set(pedidas)];
  return {
    alvos: contas.map((c) => c.integracaoId).filter((id) => unicas.includes(id)),
    inexistentes: unicas.filter((id) => !existentes.has(id)),
    inativasFora: 0,
  };
}

/** How one import's outcome folds into the shared tally. */
export interface DesfechoDoImportLi {
  readonly desfecho: DesfechoAplicacao;
  /** The pipeline's own outcome name (`adiado/<motivo>`, `recusa-deterministica/<classe>[/<status>]`). */
  readonly detalhe: string;
}

/**
 * The tally of one import, from the notification pipeline's outcome:
 *
 *  - `importado` ⇒ `criado` when the plan found no pedido, else `atualizado`;
 *  - `sem-mudanca` ⇒ `sem-mudanca`;
 *  - everything else ⇒ `ignorado`, its kind as the detail: `obsoleto` (the
 *    stored pedido is newer; nothing written), `hub`, `situacao-desconhecida`,
 *    `conta-inexistente`, `adiado/<motivo>` (written to the deferred lane),
 *    `pedido-inexistente` and `recusa-deterministica/…` (parked), and
 *    `importador-ausente`.
 *
 * `null` — the pipeline answered no outcome (its payload schema refused the task) — is a `falha`.
 */
export function desfechoDoResultadoLi(
  resultado: ResultadoNotificacaoLi | null,
  existiaAntes: boolean,
): DesfechoDoImportLi {
  if (resultado === null) return { desfecho: 'falha', detalhe: 'sem-resultado' };
  switch (resultado.kind) {
    case 'importado':
      return { desfecho: existiaAntes ? 'atualizado' : 'criado', detalhe: resultado.kind };
    case 'sem-mudanca':
      return { desfecho: 'sem-mudanca', detalhe: resultado.kind };
    case 'adiado':
      return { desfecho: 'ignorado', detalhe: `adiado/${resultado.motivo}` };
    case 'recusa-deterministica':
      return {
        desfecho: 'ignorado',
        detalhe:
          `recusa-deterministica/${resultado.classe}` +
          (resultado.status === null ? '' : `/${String(resultado.status)}`),
      };
    case 'obsoleto':
    case 'hub':
    case 'situacao-desconhecida':
    case 'conta-inexistente':
    case 'pedido-inexistente':
    case 'importador-ausente':
      return { desfecho: 'ignorado', detalhe: resultado.kind };
  }
}

/**
 * The operator's next step for a conta the run could not read, by the error's
 * class name (`erroDeConta` in the evidence), or `null` when there is none to give.
 */
export function dicaDoErroDeContaLi(classe: string): string | null {
  switch (classe) {
    case 'conta-inexistente':
    case 'LiContaNaoEncontradaError':
      return 'nenhuma conta da Loja Integrada com este id neste projeto.';
    case 'LiContaInativaError':
      return 'a conta está inativa no ERP.';
    case 'LiChamadasDesligadasError':
      return 'LOJA_INTEGRADA_CHAMADAS não é exatamente "on" neste shell.';
    case 'LiCredencialAusenteError':
      return 'nenhum Personal Token salvo para esta conta neste projeto: salve-o no painel da conta e rode de novo.';
    case 'LiCredencialInvalidaError':
      return 'a credencial salva não passa no schema: salve o token de novo no painel da conta.';
    case 'LiContaParadaError':
      return 'a Loja Integrada recusou o token salvo (401/403): salve um token válido no painel da conta.';
    case 'LiAuthError':
      return 'a Loja Integrada recusou o token (401/403) nesta leitura: confira o token salvo no painel.';
    case 'LiThrottleError':
      return 'limite de chamadas (429): espere alguns minutos e rode de novo.';
    case 'LiPaginacaoError':
      return 'a busca passou do limite de páginas (ou não avançou): rode com um --dias menor.';
    default:
      return null;
  }
}

/** What "needs dispatch" means here, for the help text and the run's first line. */
export const DEFINICAO_DESPACHO_LI =
  'A despachar = pedido da Loja Integrada com a situação pedido_pago, faturado, em_producao ' +
  'ou pedido_em_separacao (pago e ainda não enviado). Fora: pronto_para_retirada (o ' +
  'comprador retira na loja), pagamento_em_disputa, pedido_enviado, pedido_entregue, os ' +
  'não pagos e os estornos.';

/** The help text. Placeholders only: never a real project or conta id. */
export const USO_PEDIDOS_A_DESPACHAR_LI = [
  'Uso: pnpm --filter @delfrance/loja-integrada-app pedidos:a-despachar --project <project-id> [--conta <integracao-id>]... [--dias <n>] [--apply]',
  '',
  DEFINICAO_DESPACHO_LI,
  '',
  '  --project <id>   OBRIGATÓRIO; precisa ser o projeto da service account.',
  '  --conta <id>     só esta conta (repetível). Sem ele: todas as contas ativas.',
  '  --dias <n>       pedidos modificados nos últimos n dias (1 a 60; padrão 15).',
  '  --apply          importa cada pedido a despachar pelo pipeline de notificação',
  '                   (o mesmo da fila e da importação manual). Sem ele: só o plano.',
  '',
  'Exige LOJA_INTEGRADA_CHAMADAS=on no shell desta execução (o dry run também lê a',
  'Loja Integrada). Evidência JSONL em apps/loja-integrada/out/.',
].join('\n');
