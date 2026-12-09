/**
 * `POST /api/marketplace/loja-integrada/enviar-precos` — the produtos table's "enviar preços" for a
 * Loja Integrada conta (master plan step 13, PR 13-g). Body `corpoEnvioPrecoLiSchema`
 * (`{ contaId, produtoIds[1..200], baixarPreco? }`, strict; an absent `baixarPreco` is `false`).
 * Requires `PERM.integracao.write`, the bit the stock push requires. Answers 200
 * `respostaEnvioPrecoLiSchema`, or the `erroContaLojaIntegradaSchema` envelope.
 *
 * ENQUEUE-ONLY: no Loja Integrada call, no credential read, no price read, no Firestore write. One
 * price send task per linked child (`origem: manual`, ids and the lowering choice only); a queued
 * row says `enfileirado`, never "sent" — the send run reads the ERP and the store later and
 * decides. The work, its reads and its bound are `lib/lojaIntegrada/preco/envioManualPrecoLi.ts`.
 *
 * In order, each refusal before any read where it says so:
 *
 *  1. the caller (401/403) and the strict body (400 `LI_CORPO_INVALIDO`, field paths only);
 *  2. the price valve `LOJA_INTEGRADA_MODO_PRECO`: `off` ⇒ 503 `LI_PRECO_DESLIGADO` (one valve line
 *     when the value is unrecognised) — the send run would drop every task;
 *  3. the read switch `LOJA_INTEGRADA_CHAMADAS`, not exactly `on` ⇒ 503 `LI_CHAMADAS_DESLIGADAS`
 *     and one `chamada-bloqueada` line: every send run needs its deciding GET, so it could only
 *     skip;
 *  4. this backend's Cloud Tasks valve `LOJA_INTEGRADA_TASKS_DISABLED=1` ⇒ 503
 *     `LI_TAREFAS_DESLIGADAS`;
 *  5. the queues' region (`regiaoDasFilasLiAppHosting`): unset ⇒ `MissingRegionError`, a 500;
 *     — zero Firestore reads up to here —
 *  6. the conta, read UNCACHED (one read): missing or not `tipo` 3 ⇒ 404 `LI_CONTA_NAO_ENCONTRADA`,
 *     inactive ⇒ 409 `LI_CONTA_INATIVA`, no normal price tabela ⇒ 409
 *     `LI_CONTA_SEM_TABELA_NORMAL`. No depósito is asked for: a price send needs none;
 *  7. the core: 400 `LI_SELECAO_EXCEDE_LIMITE` (with `limite` and `encontrados`) when the selection
 *     reaches more children than one push may enqueue, nothing listed or enqueued; else 200.
 *
 * The failure rules are the stock push's: a transient enqueue failure is that row's `falha`; a 500
 * from the core (a Firestore failure, a deploy-shaped enqueue refusal, a valve that closed under
 * step 4) may come after some tasks landed, and repeating within the minute collides with them
 * harmlessly. ONE structured INFO line per answer the core gave (`core/log.ts`'s writer): the conta
 * id and counts only, no produto id and no price.
 */
import { NextResponse } from 'next/server';
import { corpoEnvioPrecoLiSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  agendadorPrecoLiDoAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} from '@/lib/firebase/filasLi';
import { escritorPadrao } from '@/lib/lojaIntegrada/core/log';
import {
  lerCorpoLi,
  respostaChamadasDesligadas,
  respostaDaContaDoPrecoLi,
  respostaPrecoDesligado,
  respostaSelecaoExcedeLimite,
  respostaTarefasDesligadas,
} from '@/lib/lojaIntegrada/core/respond';
import {
  FLUXO_LI,
  MODO_LI,
  lerChaveDeChamadas,
  lerValvula,
  registrarChamadaBloqueadaLi,
  registrarValvulaLi,
} from '@/lib/lojaIntegrada/core/valvulas';
import { contaDoPrecoLi } from '@/lib/lojaIntegrada/preco/contaDoPrecoLi';
import { enviarPrecoManualLi } from '@/lib/lojaIntegrada/preco/envioManualPrecoLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const LOG = '[loja-integrada/enviar-precos]';

/** The operation the read switch's line names. */
const OPERACAO_ENVIO_PRECO_LI = 'enviarPrecoManual';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;

  const corpo = await lerCorpoLi(req, corpoEnvioPrecoLiSchema);
  if (!corpo.ok) return corpo.resposta;
  const { contaId, produtoIds, baixarPreco } = corpo.dados;

  // The environment, read once, before any read.
  const ambiente = process.env;
  const valvula = lerValvula(FLUXO_LI.preco, ambiente);
  if (valvula.modo === MODO_LI.off) {
    if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: contaId });
    return respostaPrecoDesligado();
  }
  if (!lerChaveDeChamadas(ambiente)) {
    registrarChamadaBloqueadaLi(OPERACAO_ENVIO_PRECO_LI, ambiente, { conta: contaId });
    return respostaChamadasDesligadas();
  }
  if (tarefasLiDesligadasNoAppHosting()) return respostaTarefasDesligadas();
  // Resolved here once, before any read; the producer resolves it again per enqueue.
  regiaoDasFilasLiAppHosting();

  const db = getAdminFirestore();
  const conta = await contaDoPrecoLi(db, contaId, { exigeDeposito: false });
  if (conta.tipo !== 'ok') return respostaDaContaDoPrecoLi(contaId, conta);

  const r = await enviarPrecoManualLi(
    { contaId, produtoIds, modo: valvula.modo, baixarPreco },
    { db, agendador: agendadorPrecoLiDoAppHosting(), agoraMs: () => Date.now() },
  );
  // ONE structured INFO line (Cloud Logging severity), the conta id and counts only.
  escritorPadrao('INFO', `${LOG} ${r.tipo}`, {
    integracaoId: contaId,
    modo: valvula.modo,
    baixarPreco,
    ...r.contagens,
  });
  if (r.tipo === 'excede-limite') return respostaSelecaoExcedeLimite(r.limite, r.alvos, 'preço');
  return NextResponse.json(r.resposta, { headers: { 'Cache-Control': 'no-store' } });
}
