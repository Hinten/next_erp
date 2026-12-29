/**
 * What an "Atualizar preços" request is doing, for the screen: the read side of
 * `andamentoPrecoLi.ts`, behind `GET …/conta/[id]/preco/atualizar/status`. Next-free; `db` and the
 * clock are parameters; no write, no environment read, no Loja Integrada call.
 *
 * ## What it reads
 *
 * The request's progress by id or, with no id, the conta's newest (the declared
 * `(contaId ASC, pedidoEmMs DESC)` index, one document); the run that serves it when that is another
 * one; and that run's send counter. Three documents at most, whatever the size of the run.
 *
 * ## The situation ({@link situarAtualizacaoPrecoLi}, pure)
 *
 * Decided from the stored facts alone, at every read, so nothing has to be stamped for a run that
 * died: a request with no sign of life for {@link SILENCIO_PARADA_PRECO_LI_MS} reads as stopped,
 * and reads as running again if one comes late.
 *
 *  - **A drop** counts only while no run took the request: the first slice's task may be delivered
 *    again after the run ended, meet another run and call itself dropped. A conta left out of the
 *    run is the one drop decided by the run's own take, so it always counts.
 *  - **The sends** outlive the conferência by minutes or hours. They are over when every price of
 *    the total has an outcome or never reached the queue. Until then the clock of the silence is the
 *    newest of the last result, the last slice and the last instant a send was scheduled for.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  atualizacaoPrecoLojaIntegradaCollection,
  contagemEnvioPrecoLojaIntegradaCollection,
} from '@delfrance/data/admin/collections';
import {
  type AndamentoAtualizacaoPrecoLi,
  type AtualizacaoPrecoLiDoc,
  CAUSA_DESCARTE_PRECO_LI,
  type ContagemEnvioPrecoLi,
  type EnviosAtualizacaoPrecoLi,
  MOTIVO_PARADA_PRECO_LI,
  type MotivoParadaPrecoLi,
  SITUACAO_ATUALIZACAO_PRECO_LI,
  type SituacaoAtualizacaoPrecoLi,
  atualizacaoPrecoLiSchema,
  contagemEnvioPrecoLiSchema,
} from '@delfrance/schemas';

import { janelaPrecoLi } from './agendadorPreco';
import { chaveContagemEnvioPrecoLi } from './andamentoPrecoLi';
import { INTERVALO_SLOT_PRECO_LOTE_LI_MS } from './slotPrecoLi';

/**
 * How long without a sign of life before a request reads as stopped. Past the longest honest
 * silence: a slice's or a send's three attempts, 300 s apart, each cut at 300 s, end in 25 minutes.
 */
export const SILENCIO_PARADA_PRECO_LI_MS = 30 * 60_000;

const maior = (...ms: readonly (number | null | undefined)[]): number =>
  Math.max(0, ...ms.map((m) => m ?? 0));

/**
 * When the sends should end: the last one's scheduled instant, or later when they run behind it —
 * never sooner than the prices still without a result take, one per interval. `null` until one is
 * scheduled.
 */
function terminoPrevistoMs(
  run: AtualizacaoPrecoLiDoc,
  pendentes: number,
  agoraMs: number,
): number | null {
  const agendadoMs = run.ultimoEnvioPrevistoMs;
  if (agendadoMs === null || pendentes === 0) return agendadoMs;
  return Math.max(agendadoMs, agoraMs + pendentes * INTERVALO_SLOT_PRECO_LOTE_LI_MS);
}

/** The sends' counts, always adding up to `total` ({@link EnviosAtualizacaoPrecoLi}). */
function enviosDe(
  run: AtualizacaoPrecoLiDoc,
  contagem: ContagemEnvioPrecoLi | null,
  conferenciaAcabou: boolean,
  agoraMs: number,
): EnviosAtualizacaoPrecoLi | null {
  if (run.aEnviar === null) return null;
  const n = (valor: number | undefined): number => valor ?? 0;
  const desfechos = {
    enviados: n(contagem?.enviados),
    iguais: n(contagem?.iguais),
    naoBaixados: n(contagem?.naoBaixados),
    variacaoSuspeita: n(contagem?.variacaoSuspeita),
    pulados: n(contagem?.pulados),
    falhas: n(contagem?.falhas),
  };
  const comResultado = Object.values(desfechos).reduce((a, b) => a + b, 0);
  // Once nothing else will queue, what is not on the queue never gets there.
  const foraDaFila = conferenciaAcabou
    ? run.aEnviar - n(run.enfileirados ?? undefined)
    : n(run.naoEnfileirados ?? undefined);
  // A send may answer before the checkpoint that counts it as queued, or behind a lost one: its
  // result wins, and the parts still add up.
  const naoEnfileirados = Math.max(0, Math.min(foraDaFila, run.aEnviar - comResultado));
  const total = Math.max(run.aEnviar, comResultado);
  const pendentes = total - comResultado - naoEnfileirados;
  return {
    total,
    ...desfechos,
    naoEnfileirados,
    pendentes,
    previstoAteMs: terminoPrevistoMs(run, pendentes, agoraMs),
  };
}

/** The request's progress from its stored facts (module header). `run` serves it; often itself. */
export function situarAtualizacaoPrecoLi(p: {
  readonly execucaoId: string;
  readonly pedido: AtualizacaoPrecoLiDoc;
  readonly run: AtualizacaoPrecoLiDoc;
  readonly contagem: ContagemEnvioPrecoLi | null;
  readonly agoraMs: number;
}): AndamentoAtualizacaoPrecoLi {
  const { pedido, run, contagem, agoraMs } = p;
  const S = SITUACAO_ATUALIZACAO_PRECO_LI;
  const conferenciaAcabou = run.concluidaEmMs !== null || run.falhouEmMs !== null;
  const envios = enviosDe(run, contagem, conferenciaAcabou, agoraMs);
  const emSilencio = (desdeMs: number): boolean => agoraMs - desdeMs > SILENCIO_PARADA_PRECO_LI_MS;

  const decidir = (): readonly [SituacaoAtualizacaoPrecoLi, MotivoParadaPrecoLi | null] => {
    const descartada =
      run.descarteCausa !== null &&
      (run.iniciadaEmMs === null ||
        run.descarteCausa === CAUSA_DESCARTE_PRECO_LI.contaForaDaExecucao);
    if (descartada) return [S.descartada, null];
    if (run.iniciadaEmMs === null) {
      return emSilencio(maior(pedido.pedidoEmMs, run.pedidoEmMs))
        ? [S.parada, MOTIVO_PARADA_PRECO_LI.naoComecou]
        : [S.aguardando, null];
    }
    if (envios !== null && envios.pendentes === 0) return [S.concluida, null];
    if (envios === null) {
      const parou = conferenciaAcabou || emSilencio(maior(run.atualizadaEmMs, run.iniciadaEmMs));
      return parou ? [S.parada, MOTIVO_PARADA_PRECO_LI.conferenciaParou] : [S.lendo, null];
    }
    const vivoEmMs = maior(
      contagem?.atualizadaEmMs,
      run.atualizadaEmMs,
      run.concluidaEmMs,
      run.falhouEmMs,
      run.ultimoEnvioPrevistoMs,
    );
    if (!emSilencio(vivoEmMs)) return [S.enviando, null];
    return [
      S.parada,
      conferenciaAcabou
        ? MOTIVO_PARADA_PRECO_LI.enviosSemResultado
        : MOTIVO_PARADA_PRECO_LI.conferenciaParou,
    ];
  };
  const [situacao, motivoParada] = decidir();
  const sinalDeVidaMs = maior(run.atualizadaEmMs, contagem?.atualizadaEmMs);
  return {
    execucaoId: p.execucaoId,
    permitirBaixar: pedido.permitirBaixar,
    modo: run.modo,
    situacao,
    etapa: run.etapa,
    causaDescarte: situacao === S.descartada ? run.descarteCausa : null,
    motivoParada,
    interrompida: run.interrompida || run.falhouEmMs !== null,
    pedidoEmMs: pedido.pedidoEmMs,
    iniciadaEmMs: run.iniciadaEmMs,
    atualizadaEmMs: sinalDeVidaMs === 0 ? null : sinalDeVidaMs,
    leitura: {
      vinculosLidos: run.vinculosLidos,
      variacoes: run.variacoes,
      lidas: run.variacoesLidas,
      comparadas: run.variacoesComparadas,
      iguais: run.variacoesIguais,
      naoBaixadas: run.variacoesNaoBaixadas,
      diferentes: run.variacoesDiferentes,
      retidas: run.variacoesRetidas,
    },
    envios,
  };
}

/** The conta's newest request: the one indexed query (module header). Exported for its index pin. */
export function consultaAtualizacaoMaisNova(db: Firestore, contaId: string) {
  return atualizacaoPrecoLojaIntegradaCollection
    .ref(db, {})
    .where('contaId', '==', contaId)
    .orderBy('pedidoEmMs', 'desc')
    .limit(1);
}

/** One progress document of `contaId`; `null` when absent, or another conta's. */
async function lerPorId(
  db: Firestore,
  contaId: string,
  execucaoId: string,
): Promise<AtualizacaoPrecoLiDoc | null> {
  const snap = await atualizacaoPrecoLojaIntegradaCollection.docRef(db, {}, execucaoId).get();
  if (!snap.exists) return null;
  const doc = atualizacaoPrecoLiSchema.parse(snap.data());
  return doc.contaId === contaId ? doc : null;
}

/**
 * The progress of `execucaoId`, or of the conta's newest request when it is `null` (module header).
 * `null` when nothing is recorded. A missing request and another conta's are the same answer.
 */
export async function lerAndamentoAtualizacaoPrecoLi(
  db: Firestore,
  p: { readonly contaId: string; readonly execucaoId: string | null; readonly agoraMs: number },
): Promise<AndamentoAtualizacaoPrecoLi | null> {
  const { contaId, agoraMs } = p;
  let execucaoId = p.execucaoId;
  let pedido: AtualizacaoPrecoLiDoc | null;
  if (execucaoId === null) {
    const snap = (await consultaAtualizacaoMaisNova(db, contaId).get()).docs[0];
    if (snap === undefined) return null;
    execucaoId = snap.id;
    pedido = atualizacaoPrecoLiSchema.parse(snap.data());
  } else {
    pedido = await lerPorId(db, contaId, execucaoId);
  }
  if (pedido === null) return null;

  // Two clicks, one run: the second request shows the run that serves it.
  const outra = pedido.iniciadaEmMs === null ? pedido.atendidaPorExecucaoId : null;
  const run = (outra === null ? null : await lerPorId(db, contaId, outra)) ?? pedido;

  let contagem: ContagemEnvioPrecoLi | null = null;
  if (run.iniciadaEmMs !== null && (run.aEnviar ?? 0) > 0) {
    const chave = chaveContagemEnvioPrecoLi({ contaId, janela: janelaPrecoLi(run.iniciadaEmMs) });
    const snap = await contagemEnvioPrecoLojaIntegradaCollection.docRef(db, {}, chave).get();
    if (snap.exists) contagem = contagemEnvioPrecoLiSchema.parse(snap.data());
  }
  return situarAtualizacaoPrecoLi({ execucaoId, pedido, run, contagem, agoraMs });
}
