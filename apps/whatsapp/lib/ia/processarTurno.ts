import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { createVertexConversarFn, type ConversarFn } from '@delfrance/ai/admin';
import {
  ferramentaDeFrete,
  ferramentasDeCatalogo,
  ferramentasDoCliente,
  novaMemoriaDoTurno,
  type ContextoDoFrete,
} from '@delfrance/data/admin/atendimento-ia';
import {
  controleIaCollection,
  conversaCollection,
  integracaoCollection,
  limiteIaCollection,
  turnoIaCollection,
  versaoPromptIaCollection,
} from '@delfrance/data/admin/collections';
import {
  bloqueioTurno,
  comEsperaDePessoa,
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  ESTADO_TURNO_IA,
  expiraEmApos,
  idFromRefOrNull,
  modoEfetivo,
  MODO_ATENDIMENTO_IA,
  MOTIVO_TRANSFERENCIA_IA,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  RETENCAO_TURNO_IA_DIAS,
  STATUS_SESSAO_IA,
  versaoPromptIaSchema,
  type AtendimentoIaConversa,
  type ConfigAtendimentoIa,
  type ControleIa,
  type Conversa,
  type PromptAtendimentoIa,
  type TurnoIa,
} from '@delfrance/schemas';
import { ConfigIaRecusadaError } from './config';
import { falhaDoProvedor } from './falhas';
import { criarCotador } from './frete';
import { agendarTurnoIa, type AgendarTurnoIa, type TarefaTurnoIa } from './fila';
import { AUDIO_NAO_TRANSCRITO, lerHistorico, type MensagemLida } from './historico';
import { contadoresDeTurnos, expiraContador, gastoHoje, somarGasto } from './limites';
import { escolherModelo } from './modelo';
import { controleIaRef, lerConfigIa, mudarControle, mudarTurno, PRAZO_TURNO_MS } from './sessao';
import { lerSugestaoAberta } from './sugestao';
import { transcreverAudio, type BaixarArquivo } from './transcricao';
import {
  gerarTurno,
  mascararParaOModelo,
  novoRegistroTurno,
  type RegistroTurno,
  type ResultadoTurno,
} from './turno';

/** Someone still typing after this long gets the answer to what they wrote so far. */
const ESPERA_MAXIMA_MS = 30_000;
/** Transcribing, thinking and tools, all together. */
const PRAZO_GERACAO_MS = 90_000;
/**
 * How long a turn keeps the others out. ⚠️ At least the timeout of the function: past it
 * the turn is surely dead, never just slow.
 */
export const LEASE_TURNO_MS = 120_000;
/** After a failure of the provider. */
const ATRASO_NOVA_TENTATIVA_S = 20;
const MAX_DETALHE = 500;

export type DesfechoTurno =
  /** Nothing to do; the reason goes to the log. */
  | { fim: 'nada'; porque: string }
  | { fim: TurnoIa['estado']; turnoId: string; motivo: string | null };

export interface ProcessarTurnoDeps {
  conversar?: ConversarFn;
  modelo?: (escolhido: string | null) => Promise<{ modelo: string }>;
  agendar?: AgendarTurnoIa;
  baixar?: BaixarArquivo;
  buscarTexto?: Parameters<typeof ferramentasDeCatalogo>[0]['buscarTexto'];
  cotar?: ContextoDoFrete['cotar'];
  relogio?: () => number;
}

interface Estado {
  conversa: Conversa;
  controle: ControleIa;
  config: ConfigAtendimentoIa | null;
}

/** The conversa, its session and the settings, as this transaction sees them. */
async function lerEstado(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
): Promise<Estado | null> {
  const [conversaSnap, controleSnap] = await tx.getAll(
    conversaCollection.docRef(db, {}, conversaId),
    controleIaRef(db, conversaId),
  );
  if (!conversaSnap?.exists || !controleSnap?.exists) return null;
  return {
    conversa: conversaCollection.parseRead(conversaSnap.data()),
    controle: controleIaCollection.parseRead(controleSnap.data()),
    config: await lerConfigIa(tx, db),
  };
}

/** The session goes to a person. ⚠️ Only for a session read in this transaction as `ativa`. */
export function chamarPessoa(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  { config, conversa }: { config: ConfigAtendimentoIa | null; conversa: Conversa },
  { motivo, resumo, agora }: Pick<AtendimentoIaConversa, 'motivo' | 'resumo'> & { agora: number },
): void {
  const sessao = conversa.atendimentoIa!;
  // ⚠️ By the mode of now: an account lowered to shadow has open sessions of a higher one.
  const emSombra = modoEfetivo({ config, conversa }) === MODO_ATENDIMENTO_IA.sombra;
  tx.update(
    conversaCollection.docRef(db, {}, conversaId),
    conversaCollection.parseMerge({
      atendimentoIa: {
        ...(emSombra ? sessao : comEsperaDePessoa(sessao, agora)),
        status: STATUS_SESSAO_IA.aguardandoHumano,
        motivo,
        resumo,
      },
    }),
  );
}

/** A turn whose worker died: its lease ended and nobody closed it. */
export function fecharTurnoMorto(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  controle: ControleIa,
  agora: number,
): void {
  if (controle.lease)
    mudarTurno(tx, db, conversaId, controle.lease.id, {
      estado: ESTADO_TURNO_IA.erro,
      detalhe: 'interrompido',
      concluidoEm: agora,
    });
}

interface TurnoAberto {
  turnoId: string;
  seq: number;
  config: ConfigAtendimentoIa;
  conversa: Conversa;
  sessao: NonNullable<Conversa['atendimentoIa']>;
  controle: ControleIa;
}

/** Takes the lease and counts the turn, or says why there is nothing to do. */
function abrirTurno(
  db: Firestore,
  tarefa: TarefaTurnoIa,
  agora: number,
  gasto: number,
): Promise<TurnoAberto | DesfechoTurno> {
  const { conversaId, sessaoId } = tarefa;
  const contadores = contadoresDeTurnos(db, conversaId, agora);
  return db.runTransaction(async (tx) => {
    const estado = await lerEstado(tx, db, conversaId);
    if (!estado) return { fim: 'nada', porque: 'semSessao' };
    const { conversa, controle, config } = estado;
    const sessao = conversa.atendimentoIa;
    if (controle.sessaoId !== sessaoId || sessao?.sessaoId !== sessaoId)
      return { fim: 'nada', porque: 'outraSessao' };
    if (controle.seq <= controle.seqAtendida) return { fim: 'nada', porque: 'jaAtendida' };
    // Its worker asks again for whatever arrived meanwhile.
    if (controle.lease && controle.lease.ate > agora) return { fim: 'nada', porque: 'emAndamento' };
    const esperando = agora - ((controle.prazoTurno ?? agora) - PRAZO_TURNO_MS);
    if (!tarefa.imediata && controle.seq > tarefa.seq && esperando < ESPERA_MAXIMA_MS)
      return { fim: 'nada', porque: 'digitando' };

    const usos = await tx.getAll(contadores.hora, contadores.dia);
    const [naHora, noDia] = usos.map((s) => Number(s.get('used') ?? 0)) as [number, number];

    fecharTurnoMorto(tx, db, conversaId, controle, agora);
    const bloqueio = bloqueioTurno({ config, conversa });
    if (bloqueio || !config) {
      // Nothing is pending any more, or the sweep would call a person for it.
      mudarControle(tx, db, conversaId, { prazoTurno: null, lease: null });
      return { fim: 'nada', porque: bloqueio ?? 'desligada' };
    }

    const turnoId = turnoIaCollection.newDocId(db, { conversaId });
    const { limites } = config;
    const estourou =
      gasto >= limites.gastoDiarioUsd
        ? 'gasto do dia'
        : naHora >= limites.turnosPorHora
          ? 'turnos por hora'
          : noDia >= limites.turnosPorDia
            ? 'turnos por dia'
            : controle.turnos >= limites.turnosPorSessao
              ? 'turnos por atendimento'
              : null;
    const motivo = estourou ? MOTIVO_TRANSFERENCIA_IA.limiteAtingido : null;
    tx.create(
      turnoIaCollection.docRef(db, { conversaId }, turnoId),
      turnoIaCollection.parse({
        sessaoId,
        seq: controle.seq,
        modo: modoEfetivo({ config, conversa }),
        estado: estourou ? ESTADO_TURNO_IA.transferido : ESTADO_TURNO_IA.gerando,
        versaoPrompt: controle.versaoPrompt,
        modelo: controle.modelo,
        motivo,
        detalhe: estourou,
        criadoEm: agora,
        concluidoEm: estourou ? agora : null,
        expiraEm: expiraEmApos(agora, RETENCAO_TURNO_IA_DIAS),
      }),
    );
    if (estourou) {
      chamarPessoa(tx, db, conversaId, { config, conversa }, { motivo, resumo: null, agora });
      mudarControle(tx, db, conversaId, {
        seqAtendida: controle.seq,
        prazoTurno: null,
        lease: null,
      });
      return { fim: ESTADO_TURNO_IA.transferido, turnoId, motivo };
    }
    for (const [ref, usado] of [
      [contadores.hora, naHora],
      [contadores.dia, noDia],
    ] as const)
      tx.set(ref, limiteIaCollection.parse({ used: usado + 1, expiraEm: expiraContador(agora) }));
    mudarControle(tx, db, conversaId, {
      turnos: controle.turnos + 1,
      lease: { id: turnoId, ate: agora + LEASE_TURNO_MS },
    });
    return { turnoId, seq: controle.seq, config, conversa, sessao, controle };
  });
}

/** The prompt of the session's version. Null when the document is gone or broken. */
export async function lerPrompt(
  db: Firestore,
  versao: number,
): Promise<PromptAtendimentoIa | null> {
  if (versao === 0) return PROMPT_PADRAO_ATENDIMENTO_IA;
  const ref = versaoPromptIaCollection.docRef(
    db,
    { agenteId: CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID },
    String(versao),
  );
  const lida = versaoPromptIaSchema.safeParse((await ref.get()).data());
  return lida.success ? lida.data.prompt : null;
}

type Transferencia = Extract<ResultadoTurno, { fim: 'transferir' }>;

const transferir = (
  motivo: keyof typeof MOTIVO_TRANSFERENCIA_IA,
  detalhe: string,
): Transferencia => ({ fim: 'transferir', motivo, resumo: null, detalhe });

/** What survives a turn that breaks. */
interface RegistroDoTurno extends RegistroTurno {
  /** The one that ran: Google may have retired the one of the session. */
  modelo: string;
}

type Resultado =
  | Transferencia
  | (Extract<ResultadoTurno, { fim: 'resposta' }> & { imagemArquivoId: string | null })
  /** Nothing of the customer's to answer. */
  | { fim: 'semPergunta' }
  /** The provider failed. */
  | { fim: 'falhou'; detalhe: string; tentarDeNovo: boolean };

/** Reads, transcribes and answers. Writes no conversa and no controle. */
async function gerar(
  db: Firestore,
  conversaId: string,
  { config, conversa, controle, sessao }: TurnoAberto,
  registro: RegistroDoTurno,
  mensagens: MensagemLida[],
  deps: Required<Pick<ProcessarTurnoDeps, 'conversar' | 'modelo'>> & ProcessarTurnoDeps,
  agora: number,
): Promise<Resultado> {
  const prompt = await lerPrompt(db, controle.versaoPrompt);
  if (!prompt) return transferir('falhaTecnica', `versão ${controle.versaoPrompt} não existe`);
  const contaId = idFromRefOrNull(conversa.integracaoOuterRef);
  const contaSnap = contaId ? await integracaoCollection.docRef(db, {}, contaId).get() : null;
  if (!contaSnap?.exists) return transferir('falhaTecnica', 'conta não encontrada');
  const conta = integracaoCollection.parseRead(contaSnap.data(), contaSnap.ref.path);

  const memoria = novaMemoriaDoTurno();
  const sinal = AbortSignal.timeout(PRAZO_GERACAO_MS);
  try {
    const { modelo } = await deps.modelo(controle.modelo);
    registro.modelo = modelo;
    for (const m of mensagens) {
      if (!m.audioRef || controle.audiosIlegiveis.includes(m.id)) continue;
      const t = await transcreverAudio(db, {
        conversaId,
        mensagemId: m.id,
        audioRef: m.audioRef,
        modelo,
        maximoSegundos: config.limites.segundosAudioPorDia,
        agora,
        sinal,
        registro: registro.agente,
        conversar: deps.conversar,
        baixar: deps.baixar,
      });
      if (t.fim === 'limite') return transferir('limiteAtingido', 'segundos de áudio por dia');
      if (t.fim === 'texto') m.texto = m.texto.replace(AUDIO_NAO_TRANSCRITO, () => t.texto);
      else
        await controleIaRef(db, conversaId).update('audiosIlegiveis', FieldValue.arrayUnion(m.id));
    }
    const textosDoCliente = mensagens.filter((m) => m.de === 'cliente').map((m) => m.texto);
    const resultado = await gerarTurno({
      conversar: deps.conversar,
      ferramentas: {
        ...ferramentasDeCatalogo({
          db,
          listaDePrecosId: idFromRefOrNull(conta.tabelaNormalOuterRef),
          depositoId: idFromRefOrNull(conta.depositoOuterRef),
          politicas: config.politicas,
          memoria,
          buscarTexto: deps.buscarTexto,
        }),
        ...ferramentaDeFrete({
          db,
          integracoes: config.integracoesFrete,
          textosDoCliente,
          memoria,
          cotar: deps.cotar ?? criarCotador(),
        }),
        ...ferramentasDoCliente({
          db,
          conversaId,
          sessaoId: sessao.sessaoId,
          telefone:
            conversa.whatsappDestino?.tipo === 'telefone' ? conversa.whatsappDestino.valor : null,
          textosDoCliente,
          agora,
          memoria,
        }),
      },
      memoria,
      modelo,
      config,
      prompt,
      mensagens,
      agora,
      sinal,
      registro,
      // Shadow shows what the AI would say by itself; a suggestion goes out as the person's.
      apresentar: modoEfetivo({ config, conversa }) === MODO_ATENDIMENTO_IA.sombra,
    });
    return resultado.fim === 'resposta'
      ? { ...resultado, imagemArquivoId: memoria.imagem?.arquivoId ?? null }
      : resultado;
  } catch (err) {
    const falha = falhaDoProvedor(err, sinal);
    if (!falha) throw err;
    return {
      fim: 'falhou',
      detalhe: falha.message,
      tentarDeNovo: !(falha instanceof ConfigIaRecusadaError),
    };
  }
}

/** Who the customer proved to be, when the conversa is linked to somebody else. */
function outroCliente(conversa: Conversa, { confirmacao }: ControleIa): string | null {
  const daConversa = idFromRefOrNull(conversa.clienteOuterRef);
  if (!confirmacao || confirmacao.clienteDaConversaId !== daConversa) return null;
  const { clienteIds } = confirmacao;
  return daConversa !== null && clienteIds.includes(daConversa) ? null : (clienteIds[0] ?? null);
}

/**
 * Closes the turn: everything is decided again on what the documents say NOW. A person may
 * have entered, the customer may have written more, a switch may be off.
 */
function concluirTurno(
  db: Firestore,
  tarefa: TarefaTurnoIa,
  aberto: TurnoAberto,
  resultado: Resultado,
  escrito: Pick<TurnoIa, 'entrada' | 'ferramentas' | 'modelo' | 'uso' | 'ultimaMensagemEm'>,
  agora: number,
): Promise<{ desfecho: DesfechoTurno; seguinte: [TarefaTurnoIa, number?] | null }> {
  const { conversaId, sessaoId } = tarefa;
  const { turnoId, seq } = aberto;
  return db.runTransaction(async (tx) => {
    const estado = await lerEstado(tx, db, conversaId);
    // The conversa was deleted, and the turn with it.
    if (!estado) return { desfecho: { fim: 'nada', porque: 'semSessao' }, seguinte: null };
    const { conversa, controle, config } = estado;
    const fecharSugestao = await lerSugestaoAberta(tx, db, conversaId, controle);
    const fechar = (
      patch: Partial<TurnoIa> & Pick<TurnoIa, 'estado'>,
      seguinte: [TarefaTurnoIa, number?] | null = null,
    ) => {
      const detalhe = patch.detalhe?.slice(0, MAX_DETALHE) ?? null;
      mudarTurno(tx, db, conversaId, turnoId, {
        ...escrito,
        ...patch,
        detalhe,
        concluidoEm: agora,
      });
      const motivo = patch.motivo ?? detalhe;
      return { desfecho: { fim: patch.estado, turnoId, motivo }, seguinte };
    };

    const sessao = conversa.atendimentoIa;
    if (
      controle.sessaoId !== sessaoId ||
      controle.lease?.id !== turnoId ||
      sessao?.sessaoId !== sessaoId
    )
      // Without the lease in the same session: a person answered, or it took too long.
      return fechar({
        estado: ESTADO_TURNO_IA.descartado,
        detalhe: controle.sessaoId === sessaoId ? 'semLease' : 'outraSessao',
      });

    const bloqueio = bloqueioTurno({ config, conversa });
    if (bloqueio) {
      mudarControle(tx, db, conversaId, { seqAtendida: seq, prazoTurno: null, lease: null });
      return fechar({ estado: ESTADO_TURNO_IA.descartado, detalhe: bloqueio });
    }

    const proxima = { ...tarefa, seq: controle.seq, falhas: 0 };
    if (resultado.fim === 'falhou' && resultado.tentarDeNovo && tarefa.falhas === 0) {
      mudarControle(tx, db, conversaId, { lease: null });
      return fechar({ estado: ESTADO_TURNO_IA.erro, detalhe: resultado.detalhe }, [
        { ...proxima, imediata: true, falhas: 1 },
        ATRASO_NOVA_TENTATIVA_S,
      ]);
    }

    const chegouMais = controle.seq > seq;
    if (resultado.fim === 'resposta' && chegouMais && !tarefa.imediata) {
      mudarControle(tx, db, conversaId, { lease: null });
      return fechar(
        {
          estado: ESTADO_TURNO_IA.descartado,
          resposta: resultado.texto,
          detalhe: 'mensagemNova',
        },
        // Once: that turn answers even if the customer writes yet again.
        [{ ...proxima, imediata: true }, 0],
      );
    }

    if (resultado.fim === 'resposta' || resultado.fim === 'semPergunta') {
      const sugere =
        resultado.fim === 'resposta' &&
        modoEfetivo({ config, conversa }) !== MODO_ATENDIMENTO_IA.sombra;
      mudarControle(tx, db, conversaId, {
        seqAtendida: seq,
        prazoTurno: chegouMais ? agora + PRAZO_TURNO_MS : null,
        lease: null,
        ...(sugere ? { sugestaoId: turnoId } : {}),
      });
      if (sugere) {
        fecharSugestao({ estado: ESTADO_TURNO_IA.descartado, detalhe: 'mensagemNova' });
        tx.update(
          conversaCollection.docRef(db, {}, conversaId),
          conversaCollection.parseMerge({ atendimentoIa: comEsperaDePessoa(sessao, agora) }),
        );
      }
      return fechar(
        resultado.fim === 'resposta'
          ? {
              estado: sugere ? ESTADO_TURNO_IA.sugerido : ESTADO_TURNO_IA.sombra,
              resposta: resultado.texto,
              imagemArquivoId: resultado.imagemArquivoId,
              outroClienteId: outroCliente(conversa, controle),
            }
          : { estado: ESTADO_TURNO_IA.descartado, detalhe: 'semPergunta' },
        // The task of the newer message found this turn running and left.
        chegouMais ? [{ ...proxima, imediata: false }] : null,
      );
    }

    // To a person, whatever arrived meanwhile: they read all of it.
    const { motivo, resumo } =
      resultado.fim === 'transferir'
        ? resultado
        : { motivo: MOTIVO_TRANSFERENCIA_IA.falhaTecnica, resumo: null };
    chamarPessoa(tx, db, conversaId, { config, conversa }, { motivo, resumo, agora });
    mudarControle(tx, db, conversaId, {
      seqAtendida: controle.seq,
      prazoTurno: null,
      lease: null,
    });
    return fechar({
      estado: resultado.fim === 'falhou' ? ESTADO_TURNO_IA.erro : ESTADO_TURNO_IA.transferido,
      motivo,
      detalhe: resultado.detalhe,
    });
  });
}

/**
 * The conversation up to the last thing the customer said.
 *
 * What the shop said after that is left out in shadow mode (`devidas` null): a person's
 * answer is what this one is compared with. Otherwise it goes before the messages this turn
 * still owes an answer to. Its time is later than theirs, but it did not answer them: "Enviar
 * mesmo assim", or a reply that left while the newest message was still being stored.
 */
export function ateOCliente<T extends { de: string }>(lidas: T[], devidas: number | null): T[] {
  const fim = lidas.map((m) => m.de).lastIndexOf('cliente') + 1;
  const ate = lidas.slice(0, fim);
  if (devidas === null || fim === 0 || fim === lidas.length) return ate;
  let i = fim;
  // Never across another answer of the shop, and always with one message left to answer.
  for (let n = Math.max(1, devidas); n > 0 && i > 0 && ate[i - 1]!.de === 'cliente'; n--) i--;
  return [...ate.slice(0, i), ...lidas.slice(fim), ...ate.slice(i)];
}

/**
 * One turn of the attendant, asked for by a customer message. In shadow mode it ends in the
 * turn log: nothing is sent, and nobody in the chat notices. In suggestion mode the answer
 * waits there for a person (`sugestao.ts`), who sends it or writes another.
 *
 * Throws only what nobody foresaw. The lease then ends by itself, and the retry of the
 * queue or the sweep (`varrer.ts`) takes over.
 */
export async function processarTurnoIa(
  db: Firestore,
  tarefa: TarefaTurnoIa,
  {
    conversar = createVertexConversarFn(),
    modelo = escolherModelo,
    agendar = agendarTurnoIa,
    relogio = Date.now,
    ...resto
  }: ProcessarTurnoDeps = {},
): Promise<DesfechoTurno> {
  const agora = relogio();
  const aberto = await abrirTurno(db, tarefa, agora, await gastoHoje(db, agora));
  if ('fim' in aberto) return aberto;

  const registro: RegistroDoTurno = {
    ...novoRegistroTurno(),
    modelo: aberto.controle.modelo,
  };
  const mensagens = ateOCliente(
    await lerHistorico(db, tarefa.conversaId, aberto.sessao.iniciadoEm),
    modoEfetivo(aberto) === MODO_ATENDIMENTO_IA.sombra
      ? null
      : aberto.seq - aberto.controle.seqAtendida,
  );
  const pendentes = mensagens.slice(mensagens.map((m) => m.de).lastIndexOf('loja') + 1);
  let resultado: Resultado;
  try {
    resultado =
      pendentes.length === 0
        ? { fim: 'semPergunta' }
        : await gerar(
            db,
            tarefa.conversaId,
            aberto,
            registro,
            mensagens,
            { conversar, modelo, ...resto },
            agora,
          );
  } finally {
    // Also for a turn that dies here: Google bills it anyway.
    await somarGasto(db, {
      modelo: registro.modelo,
      uso: registro.agente.uso,
      agora,
    });
  }
  const { desfecho, seguinte } = await concluirTurno(
    db,
    tarefa,
    aberto,
    resultado,
    {
      entrada: mascararParaOModelo(pendentes.map((m) => m.texto).join('\n')),
      ferramentas: registro.agente.ferramentas,
      modelo: registro.modelo,
      uso: registro.agente.uso,
      ultimaMensagemEm: pendentes.at(-1)?.em ?? null,
    },
    relogio(),
  );
  if (seguinte) await agendar(...seguinte);
  return desfecho;
}
