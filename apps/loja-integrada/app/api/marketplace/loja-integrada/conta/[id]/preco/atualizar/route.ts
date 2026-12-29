/**
 * `POST /api/marketplace/loja-integrada/conta/[id]/preco/atualizar` — "Atualizar preços" (master
 * plan step 13, PR 13-g): ONE named FULL reconcile run, enqueued at once on the reads queue, that
 * carries this conta's request — its price sends bypass the nightly mass gate, and may lower a
 * price only when the operator ticked it. Body `corpoAtualizacaoPrecoLiSchema`
 * (`{ permitirBaixar? }`, strict; absent is `false`, an empty body is a 400). Requires
 * `PERM.integracao.write`. Answers 202 `respostaAtualizacaoPrecoLiSchema`, or the
 * `erroContaLojaIntegradaSchema` envelope. The work is
 * `lib/lojaIntegrada/preco/atualizacaoPrecoLi.ts`.
 *
 * In order:
 *
 *  1. the caller (401/403), the id (400 `LI_ID_INVALIDO`), the body (400 `LI_CORPO_INVALIDO`);
 *  2. the price valve `LOJA_INTEGRADA_MODO_PRECO`: `off` ⇒ 503 `LI_PRECO_DESLIGADO` (one valve line
 *     when the value is unrecognised); `dry-run` and `on` alike. The STOCK valve is not a gate: a
 *     price-only run is allowed;
 *  3. this backend's Cloud Tasks valve `LOJA_INTEGRADA_TASKS_DISABLED=1` ⇒ 503
 *     `LI_TAREFAS_DESLIGADAS`; then the queues' region (unset ⇒ `MissingRegionError`, a 500) —
 *     zero Firestore reads up to here;
 *  4. the conta, read UNCACHED (one read): missing or not `tipo` 3 ⇒ 404, inactive ⇒ 409
 *     `LI_CONTA_INATIVA`, no normal price tabela ⇒ 409 `LI_CONTA_SEM_TABELA_NORMAL`, no depósito ⇒
 *     409 `LI_CONTA_SEM_DEPOSITO` — a reconcile run holds only contas with one, so the request
 *     would be lost;
 *  5. the core: a run holding the lease ⇒ 409 `LI_RECONCILE_EM_ANDAMENTO` with its `execucaoId`;
 *     bulk price sends still queued, and no open aviso of the conta asking for this request ⇒ 409
 *     `LI_PRECO_DRENANDO` with the time; otherwise ONE enqueue ⇒ 202. At most five reads in all
 *     (conta, lease, slot, one or two aviso rows), no query;
 *  6. after a 202's enqueue, ONE write: the request's progress record, which `…/atualizar/status`
 *     answers from (`preco/andamentoPrecoLi.ts`). Contained: the run is queued whatever becomes of
 *     it, and its first slice writes the same fields.
 *
 * ⚠️ The read switch `LOJA_INTEGRADA_CHAMADAS` is NOT a gate here, as for the stock reconcile: the
 * run's ERP side still runs with it off. The 202 reports THIS backend's copy (`chamadas`).
 *
 * A 500 (a Firestore failure, a Cloud Tasks failure of any kind) leaves the outcome unknown: the
 * task may exist, and a repeat within the minute collides with it harmlessly. ONE structured INFO
 * line per answer the core gave (`core/log.ts`'s writer), ids only.
 */
import { NextResponse } from 'next/server';
import {
  CONTA_ID_LI_REGEX,
  type RespostaAtualizacaoPrecoLi,
  corpoAtualizacaoPrecoLiSchema,
  respostaAtualizacaoPrecoLiSchema,
} from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  agendadorReconcileLiDoAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} from '@/lib/firebase/filasLi';
import { escritorPadrao } from '@/lib/lojaIntegrada/core/log';
import {
  lerCorpoLi,
  respostaDaContaDoPrecoLi,
  respostaIdInvalido,
  respostaPrecoDesligado,
  respostaPrecoDrenando,
  respostaPrecoEmAndamento,
  respostaTarefasDesligadas,
} from '@/lib/lojaIntegrada/core/respond';
import {
  FLUXO_LI,
  MODO_LI,
  lerChaveDeChamadas,
  lerValvula,
  registrarValvulaLi,
} from '@/lib/lojaIntegrada/core/valvulas';
import {
  iniciarAtualizacaoPrecoLi,
  mensagemAtualizacaoPrecoLi,
} from '@/lib/lojaIntegrada/preco/atualizacaoPrecoLi';
import { anotarAtualizacaoPrecoLi } from '@/lib/lojaIntegrada/preco/andamentoPrecoLi';
import { contaDoPrecoLi } from '@/lib/lojaIntegrada/preco/contaDoPrecoLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const LOG = '[loja-integrada/preco] atualizar';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;
  const { id } = await params;
  if (!CONTA_ID_LI_REGEX.test(id)) return respostaIdInvalido();
  const corpo = await lerCorpoLi(req, corpoAtualizacaoPrecoLiSchema);
  if (!corpo.ok) return corpo.resposta;
  const { permitirBaixar } = corpo.dados;

  // The environment, read once, before any read.
  const ambiente = process.env;
  const valvula = lerValvula(FLUXO_LI.preco, ambiente);
  const { modo } = valvula;
  if (modo === MODO_LI.off) {
    if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: id });
    return respostaPrecoDesligado();
  }
  if (tarefasLiDesligadasNoAppHosting()) return respostaTarefasDesligadas();
  // Resolved here once, before any read; the producer resolves it again per enqueue.
  regiaoDasFilasLiAppHosting();
  const chamadas = lerChaveDeChamadas(ambiente);

  const db = getAdminFirestore();
  const conta = await contaDoPrecoLi(db, id, { exigeDeposito: true });
  if (conta.tipo !== 'ok') return respostaDaContaDoPrecoLi(id, conta);

  const r = await iniciarAtualizacaoPrecoLi({
    db,
    contaId: id,
    permitirBaixar,
    agendador: agendadorReconcileLiDoAppHosting,
    agoraMs: Date.now(),
  });
  // ONE structured INFO line (Cloud Logging severity), ids only.
  escritorPadrao('INFO', `${LOG} ${r.tipo}`, {
    integracaoId: id,
    ...(r.tipo === 'drenando' ? { ateMs: r.ateMs } : { execucaoId: r.execucaoId }),
    modo,
    permitirBaixar,
    ...(r.tipo === 'enfileirado' ? { atrasDaFila: r.atrasDaFila } : {}),
  });
  switch (r.tipo) {
    case 'em-andamento':
      return respostaPrecoEmAndamento(r.execucaoId);
    case 'drenando':
      return respostaPrecoDrenando(r.ateMs);
    case 'tarefas-desligadas':
      return respostaTarefasDesligadas();
    case 'enfileirado':
      break;
  }
  const { execucaoId, atrasDaFila } = r;
  await anotarAtualizacaoPrecoLi(
    db,
    { execucaoId, contaId: id },
    {},
    {
      agoraMs: Date.now(),
      avisar: (mensagem, campos) => {
        escritorPadrao('WARNING', mensagem, campos);
      },
    },
  );
  const resposta: RespostaAtualizacaoPrecoLi = respostaAtualizacaoPrecoLiSchema.parse({
    execucaoId,
    modo,
    permitirBaixar,
    chamadas,
    mensagem: mensagemAtualizacaoPrecoLi({ modo, permitirBaixar, chamadas, atrasDaFila }),
  });
  return NextResponse.json(resposta, { status: 202, headers: { 'Cache-Control': 'no-store' } });
}
