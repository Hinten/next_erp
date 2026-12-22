/**
 * `POST /api/marketplace/loja-integrada/publicar` — an Enviar of ONE product to a Loja Integrada
 * conta (master plan step 11): saves the typed card and starts the listing job. Body
 * `corpoPublicarLiSchema` (strict; every field of `ficha` is required, so a missing one is never
 * read as "empty"). Requires `PERM.integracao.write`, the bit the price push requires. Answers 202
 * `respostaPublicarLiSchema`, or the `erroContaLojaIntegradaSchema` envelope.
 *
 * It calls no store and reads no credential: it writes the listing document and queues the job's
 * first task. What the write decides, its races and its answers are
 * `lib/lojaIntegrada/anuncio/inicioEnviar.ts`.
 *
 * In order, each refusal before any read where it says so:
 *
 *  1. the caller (401/403) and the strict body (400 `LI_CORPO_INVALIDO`, field paths only);
 *  2. the listing valve `LOJA_INTEGRADA_MODO_ANUNCIO`: `off` ⇒ 503 `LI_ANUNCIO_DESLIGADO` (one valve
 *     line when the value is unrecognised);
 *  3. the read switch `LOJA_INTEGRADA_CHAMADAS`, not exactly `on` ⇒ 503 `LI_CHAMADAS_DESLIGADAS` and
 *     one `chamada-bloqueada` line: the job reads the store before it decides anything;
 *  4. this backend's Cloud Tasks valve `LOJA_INTEGRADA_TASKS_DISABLED=1` ⇒ 503
 *     `LI_TAREFAS_DESLIGADAS`;
 *  5. the queues' region (`regiaoDasFilasLiAppHosting`): unset ⇒ `MissingRegionError`, a 500;
 *     — zero Firestore reads up to here —
 *  6. the conta, read UNCACHED: missing or not `tipo` 3 ⇒ 404 `LI_CONTA_NAO_ENCONTRADA`, inactive ⇒
 *     409 `LI_CONTA_INATIVA`;
 *  7. the core: 202, or its own refusals (`core/respond.ts`, one function each).
 *
 * Any other failure is rethrown, a 500: a Firestore failure, an ERP field that cannot be read, an
 * enqueue refused for a reason that is not temporary (the document then says the job did not start,
 * and the same click may be repeated). ONE structured line per answer the core gave
 * (`core/log.ts`'s writer), ids, counts and refusal codes only: no SKU, no sentence, nothing typed.
 */
import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { type RespostaPublicarLi, corpoPublicarLiSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  agendadorAnuncioLiDoAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} from '@/lib/firebase/filasLi';
import { modoDoEnviarLi } from '@/lib/lojaIntegrada/anuncio/entradaEnviar';
import { iniciarEnviarAnuncioLi } from '@/lib/lojaIntegrada/anuncio/inicioEnviar';
import { LiContaInativaError, LiContaNaoEncontradaError } from '@/lib/lojaIntegrada/core/erros';
import { lerContaLojaIntegrada } from '@/lib/lojaIntegrada/core/leituraDaConta';
import { escritorPadrao } from '@/lib/lojaIntegrada/core/log';
import {
  lerCorpoLi,
  respostaAnuncioDesligado,
  respostaAnuncioEmAndamento,
  respostaAnuncioEmConflito,
  respostaAnuncioIlegivel,
  respostaAnuncioNaoIniciado,
  respostaAnuncioRecusado,
  respostaChamadasDesligadas,
  respostaDeErroLi,
  respostaFichaDesatualizada,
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

const LOG = '[loja-integrada/publicar]';

/** The operation the read switch's line names. */
const OPERACAO_PUBLICAR_LI = 'publicarAnuncio';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;

  const corpo = await lerCorpoLi(req, corpoPublicarLiSchema);
  if (!corpo.ok) return corpo.resposta;
  const { contaId, confirmouAusencia, ...clique } = corpo.dados;

  // The environment, read once, before any read.
  const ambiente = process.env;
  const valvula = lerValvula(FLUXO_LI.anuncio, ambiente);
  if (valvula.modo === MODO_LI.off) {
    if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: contaId });
    return respostaAnuncioDesligado();
  }
  if (!lerChaveDeChamadas(ambiente)) {
    registrarChamadaBloqueadaLi(OPERACAO_PUBLICAR_LI, ambiente, { conta: contaId });
    return respostaChamadasDesligadas();
  }
  if (tarefasLiDesligadasNoAppHosting()) return respostaTarefasDesligadas();
  // Resolved here once, before any read; the producer resolves it again per enqueue.
  regiaoDasFilasLiAppHosting();

  const db = getAdminFirestore();
  const conta = await lerContaLojaIntegrada(db, contaId);
  if (conta === null) return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));
  if (conta.ativo === false) return respostaDeErroLi(new LiContaInativaError(contaId));

  const r = await iniciarEnviarAnuncioLi(
    db,
    { contaId, ...clique, ausenciaConfirmada: confirmouAusencia },
    {
      agoraMs: () => Date.now(),
      novoId: () => randomUUID(),
      agendador: agendadorAnuncioLiDoAppHosting(),
      ambiente,
    },
  );
  // What this family gets, never the valve alone: a family off the canary list runs dry.
  const modo = modoDoEnviarLi(ambiente, contaId, clique.produtoId);
  escritorPadrao(r.kind === 'documento-ilegivel' ? 'ERROR' : 'INFO', `${LOG} ${r.kind}`, {
    integracaoId: contaId,
    produtoId: clique.produtoId,
    modo,
    ...(r.kind === 'iniciado' ? { execucao: r.execucao } : {}),
    ...(r.kind === 'recusado'
      ? {
          recusas: r.recusas.length,
          codigos: [...new Set(r.recusas.map((x) => x.codigo))].sort().join(','),
        }
      : {}),
  });
  switch (r.kind) {
    case 'iniciado': {
      const { execucao, fichaEm } = r;
      return NextResponse.json({ execucao, modo, fichaEm } satisfies RespostaPublicarLi, {
        status: 202,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    case 'recusado':
      return respostaAnuncioRecusado(r.recusas, r.fichaEm);
    case 'documento-ilegivel':
      return respostaAnuncioIlegivel();
    case 'em-andamento':
      return respostaAnuncioEmAndamento();
    case 'ficha-desatualizada':
      return respostaFichaDesatualizada(r.fichaEm);
    case 'fila':
      return respostaAnuncioNaoIniciado(r.fichaEm);
    case 'em-conflito':
      return respostaAnuncioEmConflito();
  }
}
