import { GoogleAuth } from 'google-auth-library';
import { lerRespostaJson } from '@delfrance/core/wire';
import {
  CotacaoIndisponivelError,
  type ContextoDoFrete,
} from '@delfrance/data/admin/atendimento-ia';
import {
  buildCalculatePayload,
  calculateResponseSchema,
  isErroredOption,
  meOptionPrice,
  toVolumeInput,
  urlCotacaoInterna,
  type CalculateOption,
} from '@delfrance/integrations-freight-br';

const PRAZO_MS = 25_000;

const auth = new GoogleAuth();
const tokenDaConta = async (url: string) =>
  (await auth.getIdTokenClient(url)).idTokenProvider.fetchIdToken(url);

/** The later of what Melhor Envio says: the customer reads it as a promise. */
const prazoDe = ({ delivery_time, custom_delivery_time }: CalculateOption) => {
  const dias = [delivery_time, custom_delivery_time].filter((d) => d != null);
  return dias.length > 0 ? Math.max(...dias) : null;
};

export interface CotarDeps {
  token?: (url: string) => Promise<string>;
  fetchImpl?: typeof fetch;
}

/**
 * Asks `apps/melhor-envio`, which holds the account and its token, for the options of one
 * package. This service proves who it is with its own Google identity.
 */
export function criarCotador({
  token = tokenDaConta,
  fetchImpl = fetch,
}: CotarDeps = {}): ContextoDoFrete['cotar'] {
  return async ({ intFreteId, de, para, volume }) => {
    const url = urlCotacaoInterna(process.env.MELHOR_ENVIO_PUBLIC_URL);
    if (!url) throw new CotacaoIndisponivelError('MELHOR_ENVIO_PUBLIC_URL não configurada');
    // The Google library has no typed error for "no identity here".
    const idToken = await token(url).catch((err: unknown) => {
      console.error('[atendimento-ia] sem token para cotar frete', err);
      throw new CotacaoIndisponivelError('sem token do Google');
    });

    let res: Response;
    let corpo: string;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          intFreteId,
          ...buildCalculatePayload({
            fromPostalCode: de,
            toPostalCode: para,
            volumes: [toVolumeInput(volume)],
          }),
        }),
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      corpo = await res.text();
    } catch (err) {
      const demorou = err instanceof DOMException && err.name === 'TimeoutError';
      // What `fetch` throws when the connection drops. A bug of ours has no cause.
      const caiu = err instanceof TypeError && err.cause != null;
      if (!demorou && !caiu) throw err;
      throw new CotacaoIndisponivelError(demorou ? 'demorou demais' : 'conexão caiu');
    }
    if (!res.ok) throw new CotacaoIndisponivelError(`HTTP ${res.status}`);
    const lida = lerRespostaJson(corpo, calculateResponseSchema);
    if (!lida.ok) throw new CotacaoIndisponivelError(`resposta ilegível: ${lida.motivo}`);

    return lida.data.flatMap((opcao) => {
      const preco = isErroredOption(opcao) ? null : meOptionPrice(opcao);
      if (preco === null) return [];
      // Jadlog's services are called ".Package" and ".Com".
      const servico = opcao.name.replace(/^\./, '');
      const nome = [opcao.company?.name, servico].filter(Boolean).join(' ');
      return [{ nome, preco, prazoDiasUteis: prazoDe(opcao) }];
    });
  };
}
