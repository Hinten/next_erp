import type { Firestore } from 'firebase-admin/firestore';
import { custoUsd } from '@delfrance/ai';
import {
  AiNotConfiguredError,
  VertexApiError,
  createVertexConversarFn,
  type ConversarFn,
} from '@delfrance/ai/admin';
import {
  ferramentasDeCatalogo,
  ferramentasDoClienteDeTeste,
  novaMemoriaDoTurno,
} from '@delfrance/data/admin/atendimento-ia';
import { integracaoCollection } from '@delfrance/data/admin/collections';
import {
  idFromRefOrNull,
  INTEGRACAO_TIPO,
  type TestarIaResposta,
  type testarIaPedidoSchema,
} from '@delfrance/schemas';
import type { z } from 'zod';
import { ConfigIaRecusadaError, IaIndisponivelError } from './config';
import { escolherModelo } from './modelo';
import { gerarTurno, novoRegistroTurno, type ResultadoTurno } from './turno';

/** A person is waiting on the page, and App Hosting would cut the request later anyway. */
const PRAZO_MS = 90_000;

/** Enough to understand a call, without a page that never ends. */
const cortar = (v: unknown) =>
  (typeof v === 'string' ? v : (JSON.stringify(v) ?? '')).slice(0, 4_000);

export interface TestarIaDeps {
  conversar?: ConversarFn;
  modelo?: (escolhido: string | null) => Promise<{ modelo: string }>;
  agora?: number;
}

/**
 * One turn with the settings of the page. Real catalogue, a made-up customer. Nothing is
 * saved and nothing is sent.
 */
export async function testarIa(
  db: Firestore,
  { contaId, config, prompt, mensagens, cliente }: z.output<typeof testarIaPedidoSchema>,
  {
    conversar = createVertexConversarFn(),
    modelo: escolher = escolherModelo,
    agora = Date.now(),
  }: TestarIaDeps = {},
): Promise<TestarIaResposta> {
  const snap = await integracaoCollection.docRef(db, {}, contaId).get();
  const conta = snap.exists ? integracaoCollection.parseRead(snap.data(), snap.ref.path) : null;
  if (conta?.tipo !== INTEGRACAO_TIPO.whatsapp)
    throw new ConfigIaRecusadaError('Conta de WhatsApp não encontrada.');

  const inicio = performance.now();
  const memoria = novaMemoriaDoTurno();
  const registro = novoRegistroTurno();
  const ferramentas: TestarIaResposta['ferramentas'] = [];
  const estado = { ...cliente };
  const sinal = AbortSignal.timeout(PRAZO_MS);
  const { modelo } = await escolher(config.modelo);

  let r: ResultadoTurno;
  try {
    r = await gerarTurno({
      conversar,
      ferramentas: {
        ...ferramentasDeCatalogo({
          db,
          listaDePrecosId: idFromRefOrNull(conta.tabelaNormalOuterRef),
          depositoId: idFromRefOrNull(conta.depositoOuterRef),
          politicas: config.politicas,
          memoria,
        }),
        ...ferramentasDoClienteDeTeste(
          {
            agora,
            memoria,
            textosDoCliente: mensagens.filter((m) => m.de === 'cliente').map((m) => m.texto),
          },
          estado,
        ),
      },
      memoria,
      modelo,
      config,
      prompt,
      mensagens,
      agora,
      sinal,
      registro,
      aoUsar: ({ args, resposta, ...uso }) =>
        ferramentas.push({
          ...uso,
          argumentos: cortar(args),
          resultado: cortar(resposta.ok ? resposta.saida : resposta.erro),
        }),
    });
  } catch (err) {
    if (sinal.aborted)
      throw new IaIndisponivelError('A IA demorou demais para responder. Tente de novo.');
    if (err instanceof VertexApiError && (err.status === 400 || err.status === 404))
      throw new ConfigIaRecusadaError(
        `O Google recusou o pedido (erro ${err.status}). Confira o modelo, o raciocínio e o tamanho da resposta.`,
      );
    if (err instanceof VertexApiError)
      throw new IaIndisponivelError(`O Google não respondeu (erro ${err.status}). Tente de novo.`);
    // What `fetch` throws when the connection drops. A bug of ours has no cause.
    if (err instanceof TypeError && err.cause != null)
      throw new IaIndisponivelError('A conexão com o Google caiu. Tente de novo.');
    if (err instanceof AiNotConfiguredError) throw new IaIndisponivelError(err.message);
    throw err;
  }

  const { uso } = registro.agente;
  return {
    resposta: r.fim === 'resposta' ? r.texto : null,
    imagemUrl: r.fim === 'resposta' ? (memoria.imagem?.url ?? null) : null,
    transferencia:
      r.fim === 'transferir' ? { motivo: r.motivo, resumo: r.resumo, detalhe: r.detalhe } : null,
    recusadas: registro.recusadas,
    ferramentas,
    modelo,
    uso,
    custoUsd: custoUsd(modelo, uso),
    duracaoMs: Math.round(performance.now() - inicio),
    cliente: estado,
  };
}
