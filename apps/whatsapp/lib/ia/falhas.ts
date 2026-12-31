import { AiNotConfiguredError, VertexApiError } from '@delfrance/ai/admin';
import { ConfigIaRecusadaError, IaIndisponivelError } from './config';

/**
 * A failure of the provider in words, or null for anything else, which is a bug of ours.
 * `ConfigIaRecusadaError` comes back the same on a second try; `IaIndisponivelError` may not.
 */
export function falhaDoProvedor(
  err: unknown,
  sinal: AbortSignal,
): ConfigIaRecusadaError | IaIndisponivelError | null {
  if (sinal.aborted)
    return new IaIndisponivelError('A IA demorou demais para responder. Tente de novo.');
  if (err instanceof VertexApiError && (err.status === 400 || err.status === 404))
    return new ConfigIaRecusadaError(
      `O Google recusou o pedido (erro ${err.status}). Confira o modelo, o raciocínio e o tamanho da resposta.`,
    );
  if (err instanceof VertexApiError && (err.status === 401 || err.status === 403))
    return new ConfigIaRecusadaError(
      `O Google negou o acesso (erro ${err.status}). Confira se a API Vertex AI está ativa e se a conta de serviço pode usá-la.`,
    );
  if (err instanceof VertexApiError)
    return new IaIndisponivelError(`O Google não respondeu (erro ${err.status}). Tente de novo.`);
  // What `fetch` throws when the connection drops. A bug of ours has no cause.
  if (err instanceof TypeError && err.cause != null)
    return new IaIndisponivelError('A conexão com o Google caiu. Tente de novo.');
  if (err instanceof AiNotConfiguredError) return new IaIndisponivelError(err.message);
  return null;
}
