import { NextResponse } from 'next/server';
import { AlreadyRunningError, resolveModelo, runSingleFlight } from '@delfrance/ai';
import {
  AiNotConfiguredError,
  AiUnparseableAnswerError,
  createVertexListModelsFn,
  getAiModelosCached,
  loadConfigIa,
  modelosParaValidacao,
  VertexApiError,
} from '@delfrance/ai/admin';
import {
  CONFIG_IA_MODELO_PADRAO,
  CONFIG_IA_PRODUTO_DOC_ID,
  PROVEDOR_IA,
  type ConfigIa,
} from '@delfrance/schemas';
import type { z } from 'zod';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { ProdutoAssistenteRespostaInvalidaError } from './sugestoes';

const TIMEOUT_MS = 45_000;

class ProdutoAssistenteRequestError extends Error {
  constructor(
    readonly status: 400 | 413,
    message: string,
  ) {
    super(message);
  }
}

export function erroAssistente(status: number, code: string, error: string): NextResponse {
  return NextResponse.json({ code, error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function configProdutoAssistente(): Promise<ConfigIa> {
  return loadConfigIa(getAdminFirestore(), CONFIG_IA_PRODUTO_DOC_ID);
}

export async function modeloProdutoAssistente(config: ConfigIa, signal: AbortSignal) {
  const lista = await getAiModelosCached(createVertexListModelsFn(signal));
  const env = process.env.PRODUTO_ASSISTENTE_AI_MODEL ?? null;
  const efetivo = resolveModelo({
    stored: config.modelo,
    env,
    padrao: CONFIG_IA_MODELO_PADRAO,
    disponiveis: modelosParaValidacao(lista),
  });
  return {
    ...lista,
    efetivo: {
      ...efetivo,
      origem: config.modelo?.trim() ? 'config' : env?.trim() ? 'env' : 'padrao',
      padrao: CONFIG_IA_MODELO_PADRAO,
    },
  };
}

export async function executarProdutoAssistente<S extends z.ZodType>(
  req: Request,
  schema: S,
  maxBytes: number,
  work: (input: z.output<S>, config: ConfigIa, signal: AbortSignal) => Promise<NextResponse>,
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.read | PERM.produto.write);
  if ('error' in auth) return auth.error;

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = AbortSignal.any([req.signal, timeout]);
  try {
    const parsed = schema.safeParse(await lerJsonLimitado(req, maxBytes));
    if (!parsed.success) {
      return erroAssistente(
        400,
        'AI_ENTRADA_INVALIDA',
        'Confira os dados e as imagens antes de enviar.',
      );
    }
    const config = await configProdutoAssistente();
    if (!config.ativo) {
      return erroAssistente(
        409,
        'AI_DESATIVADA',
        'O assistente está desativado nas configurações de IA.',
      );
    }
    if (config.provedor !== PROVEDOR_IA.vertex) {
      return erroAssistente(
        409,
        'AI_PROVEDOR_NAO_SUPORTADO',
        'Selecione Vertex AI nas configurações do assistente.',
      );
    }
    signal.throwIfAborted();
    return await runSingleFlight(`produto-assistente:${auth.caller.uid}`, () =>
      work(parsed.data, config, signal),
    );
  } catch (err) {
    if (err instanceof ProdutoAssistenteRequestError) {
      return erroAssistente(err.status, 'AI_ENTRADA_INVALIDA', err.message);
    }
    if (err instanceof AlreadyRunningError)
      return erroAssistente(409, 'AI_JA_EM_ANDAMENTO', err.message);
    if (err instanceof AiNotConfiguredError) {
      return erroAssistente(
        503,
        'AI_NAO_CONFIGURADA',
        'O serviço de inteligência artificial não está configurado.',
      );
    }
    if (
      err instanceof AiUnparseableAnswerError ||
      err instanceof ProdutoAssistenteRespostaInvalidaError
    ) {
      return erroAssistente(
        502,
        'AI_RESPOSTA_INVALIDA',
        'O assistente devolveu uma resposta inválida. Tente reformular o pedido.',
      );
    }
    if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return erroAssistente(504, 'AI_TIMEOUT', 'O pedido foi interrompido. Tente novamente.');
    }
    if (err instanceof VertexApiError || (err instanceof TypeError && err.cause != null)) {
      if (signal.aborted)
        return erroAssistente(504, 'AI_TIMEOUT', 'O pedido foi interrompido. Tente novamente.');
      return erroAssistente(
        502,
        'AI_INDISPONIVEL',
        'O serviço de inteligência artificial está indisponível. Tente novamente.',
      );
    }
    throw err;
  }
}

async function lerJsonLimitado(req: Request, maxBytes: number): Promise<unknown> {
  if (!req.body) throw new ProdutoAssistenteRequestError(400, 'Corpo inválido: JSON esperado.');
  if (Number(req.headers.get('content-length')) > maxBytes) {
    throw new ProdutoAssistenteRequestError(
      413,
      'O pedido e as imagens excedem o limite de envio.',
    );
  }

  const leitor = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await leitor.cancel();
        throw new ProdutoAssistenteRequestError(
          413,
          'O pedido e as imagens excedem o limite de envio.',
        );
      }
      chunks.push(value);
    }
  } finally {
    leitor.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown;
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw new ProdutoAssistenteRequestError(400, 'Corpo inválido: JSON esperado.');
    }
    throw err;
  }
}
