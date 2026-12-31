import type { Firestore } from 'firebase-admin/firestore';
import { custoUsd } from '@delfrance/ai';
import { createVertexConversarFn, type ConversarFn } from '@delfrance/ai/admin';
import {
  ferramentaDeFrete,
  ferramentasDeCatalogo,
  ferramentasDoClienteDeTeste,
  novaMemoriaDoTurno,
  type ContextoDoFrete,
} from '@delfrance/data/admin/atendimento-ia';
import { integracaoCollection } from '@delfrance/data/admin/collections';
import {
  idFromRefOrNull,
  INTEGRACAO_TIPO,
  type TestarIaResposta,
  type testarIaPedidoSchema,
} from '@delfrance/schemas';
import type { z } from 'zod';
import { ConfigIaRecusadaError } from './config';
import { falhaDoProvedor } from './falhas';
import { criarCotador } from './frete';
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
  cotar?: ContextoDoFrete['cotar'];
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
    cotar = criarCotador(),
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
  const textosDoCliente = mensagens.filter((m) => m.de === 'cliente').map((m) => m.texto);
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
        ...ferramentaDeFrete({
          db,
          integracoes: config.integracoesFrete,
          textosDoCliente,
          memoria,
          cotar,
        }),
        ...ferramentasDoClienteDeTeste({ agora, memoria, textosDoCliente }, estado),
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
    throw falhaDoProvedor(err, sinal) ?? err;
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
