/**
 * `POST /api/marketplace/loja-integrada/anuncio-status` — a Pausar or a Reativar of up to
 * `MAX_PRODUTOS_ANUNCIO_STATUS_LI` selected products of one Loja Integrada conta (master plan step
 * 11). Body `corpoAnuncioStatusLiSchema` (strict). Requires `PERM.integracao.write`, the bit the
 * price push requires. Answers 200 `respostaAnuncioStatusLiSchema`, one row per main product, or the
 * `erroContaLojaIntegradaSchema` envelope.
 *
 * It calls no store and reads no credential: it writes the listing documents and queues each job's
 * first task. How a selection becomes jobs and rows is
 * `lib/lojaIntegrada/anuncio/statusManualAnuncio.ts`.
 *
 * In order, each refusal before any read where it says so:
 *
 *  1. the caller (401/403) and the strict body (400 `LI_CORPO_INVALIDO`, field paths only);
 *  2. the listing valve `LOJA_INTEGRADA_MODO_ANUNCIO`: `off` ⇒ 503 `LI_ANUNCIO_DESLIGADO` (one valve
 *     line when the value is unrecognised);
 *  3. the read switch `LOJA_INTEGRADA_CHAMADAS`, not exactly `on` ⇒ 503 `LI_CHAMADAS_DESLIGADAS` and
 *     one `chamada-bloqueada` line: each job reads the store before it decides anything;
 *  4. this backend's Cloud Tasks valve `LOJA_INTEGRADA_TASKS_DISABLED=1` ⇒ 503
 *     `LI_TAREFAS_DESLIGADAS`;
 *  5. the queues' region (`regiaoDasFilasLiAppHosting`): unset ⇒ `MissingRegionError`, a 500;
 *     — zero Firestore reads up to here —
 *  6. the conta, read UNCACHED: missing or not `tipo` 3 ⇒ 404 `LI_CONTA_NAO_ENCONTRADA`, inactive ⇒
 *     409 `LI_CONTA_INATIVA`, one answer for the whole selection;
 *  7. the core: 200, whatever became of each product. A failure it does not own is rethrown, a 500.
 *
 * ONE structured line per answer of the core (`core/log.ts`'s writer), counts only; and one ERROR
 * line per listing document that does not read, with its product, so an operator can find it.
 */
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { corpoAnuncioStatusLiSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  agendadorAnuncioLiDoAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} from '@/lib/firebase/filasLi';
import type { RespostaInicioStatusLi } from '@/lib/lojaIntegrada/anuncio/inicioStatus';
import { statusManualAnuncioLi } from '@/lib/lojaIntegrada/anuncio/statusManualAnuncio';
import { LiContaInativaError, LiContaNaoEncontradaError } from '@/lib/lojaIntegrada/core/erros';
import { lerContaLojaIntegrada } from '@/lib/lojaIntegrada/core/leituraDaConta';
import { escritorPadrao } from '@/lib/lojaIntegrada/core/log';
import {
  lerCorpoLi,
  respostaAnuncioDesligado,
  respostaChamadasDesligadas,
  respostaDeErroLi,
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

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const LOG = '[loja-integrada/anuncio-status]';

/** The operation the read switch's line names. */
const OPERACAO_ANUNCIO_STATUS_LI = 'anuncioStatus';

/** The start whose row gets a line of its own. */
const ILEGIVEL = 'documento-ilegivel' satisfies RespostaInicioStatusLi['kind'];

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;

  const corpo = await lerCorpoLi(req, corpoAnuncioStatusLiSchema);
  if (!corpo.ok) return corpo.resposta;
  const { contaId, acao, produtoIds } = corpo.dados;

  // The environment, read once, before any read.
  const ambiente = process.env;
  const valvula = lerValvula(FLUXO_LI.anuncio, ambiente);
  if (valvula.modo === MODO_LI.off) {
    if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: contaId });
    return respostaAnuncioDesligado();
  }
  if (!lerChaveDeChamadas(ambiente)) {
    registrarChamadaBloqueadaLi(OPERACAO_ANUNCIO_STATUS_LI, ambiente, { conta: contaId });
    return respostaChamadasDesligadas();
  }
  if (tarefasLiDesligadasNoAppHosting()) return respostaTarefasDesligadas();
  // Resolved here once, before any read; the producer resolves it again per enqueue.
  regiaoDasFilasLiAppHosting();

  const db = getAdminFirestore();
  const conta = await lerContaLojaIntegrada(db, contaId);
  if (conta === null) return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));
  if (conta.ativo === false) return respostaDeErroLi(new LiContaInativaError(contaId));

  const { resposta, contagens } = await statusManualAnuncioLi(
    db,
    { contaId, acao, produtoIds, modo: valvula.modo },
    {
      agoraMs: () => Date.now(),
      novoId: () => randomUUID(),
      agendador: agendadorAnuncioLiDoAppHosting(),
      ambiente,
    },
  );
  escritorPadrao('INFO', `${LOG} respondido`, {
    integracaoId: contaId,
    acao,
    modo: valvula.modo,
    ...contagens,
  });
  for (const linha of resposta.listings) {
    if (linha.motivo !== ILEGIVEL) continue;
    escritorPadrao('ERROR', `${LOG} ${ILEGIVEL}`, {
      integracaoId: contaId,
      produtoId: linha.produtoId,
      acao,
    });
  }
  return NextResponse.json(resposta, { headers: { 'Cache-Control': 'no-store' } });
}
