/**
 * Did Mercado Livre actually TAKE the quantity the resend sent? (#2094)
 *
 * A `200` on a stock PUT is acceptance, not proof: on a `warehouse_management`
 * conta ML silently ignores `PUT /items` stock, and the issue asks for the
 * provider's own number. So each sent listing is read back — `available_quantity`
 * on the item, or the `seller_warehouse` location of its user product when the
 * conta's stock goes out through the User-Products endpoint.
 *
 * A mismatch is read again once after a pause before it is reported: ML's read
 * side lags a write briefly, and a sale in between moves the number for real.
 * What survives the second read is `divergente-provedor`, with both values, for
 * the operator to retry from current ERP stock (`--somente-falhas`).
 */
import {
  MercadoLivreError,
  STOCK_LOCATION_TYPE,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';

import { resolverModoEstoque } from '../estoque/bulkEstoquePlan';
import type { PushEstoqueListing } from '../estoque/estoqueManual';
import { descreverFalhaMl, lerItens } from './evidenciaProvedor';

export type ResultadoVerificacao =
  | 'confirmado'
  | 'divergente-provedor'
  | 'nao-verificavel'
  | 'nao-enviado'
  | 'falhou';

export interface VerificacaoDoAnuncio {
  anuncioId: string | null;
  produtoId: string;
  enviado: number | null;
  observado: number | null;
  resultado: ResultadoVerificacao;
  detalhe: string | null;
}

export type VerificacaoApi = Pick<
  MercadoLivreApi,
  'getMe' | 'getItemsByIds' | 'getUserProductStock'
>;

/** Reads the provider's current quantity of each listing; null when ML did not say. */
async function lerQuantidades(
  api: VerificacaoApi,
  modo: 'items' | 'userProduct',
  ids: readonly string[],
  integracaoId: string,
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  let itens;
  try {
    itens = await lerItens(api, ids, ['id', 'available_quantity', 'user_product_id']);
  } catch (err) {
    if (!(err instanceof MercadoLivreError)) throw err;
    descreverFalhaMl(err, integracaoId); // rethrows a 429 as the conta-wide stop
    for (const id of ids) out.set(id, null);
    return out;
  }
  for (const id of ids) {
    const item = itens.get(id);
    if (!item) {
      out.set(id, null);
      continue;
    }
    if (modo === 'items') {
      out.set(id, typeof item.available_quantity === 'number' ? item.available_quantity : null);
      continue;
    }
    if (!item.user_product_id) {
      out.set(id, null);
      continue;
    }
    try {
      const { stock } = await api.getUserProductStock(item.user_product_id);
      const local = (stock.locations ?? []).find(
        (l) => l.type === STOCK_LOCATION_TYPE.sellerWarehouse,
      );
      out.set(id, typeof local?.quantity === 'number' ? local.quantity : null);
    } catch (err) {
      if (!(err instanceof MercadoLivreError)) throw err;
      descreverFalhaMl(err, integracaoId); // rethrows a 429 as the conta-wide stop
      out.set(id, null);
    }
  }
  return out;
}

export async function verificarEstoqueNoProvedor(args: {
  api: VerificacaoApi;
  integracaoId: string;
  listings: readonly PushEstoqueListing[];
  esperar: (ms: number) => Promise<void>;
  esperaMs: number;
}): Promise<VerificacaoDoAnuncio[]> {
  const { api, integracaoId, listings, esperar, esperaMs } = args;
  const out: VerificacaoDoAnuncio[] = [];
  const aVerificar: PushEstoqueListing[] = [];
  for (const l of listings) {
    if (l.outcome !== 'enviado' || l.quantidade == null || !l.anuncioId) {
      out.push({
        anuncioId: l.anuncioId,
        produtoId: l.produtoId,
        enviado: l.quantidade,
        observado: null,
        resultado: 'nao-enviado',
        detalhe: l.motivo ?? l.outcome,
      });
    } else if (l.variacoes != null) {
      // A legacy bulk `variations[]` PUT sends one number per variation and the
      // envelope keeps only their count — nothing to compare against.
      out.push({
        anuncioId: l.anuncioId,
        produtoId: l.produtoId,
        enviado: null,
        observado: null,
        resultado: 'nao-verificavel',
        detalhe: 'envio-em-lote-de-variacoes',
      });
    } else {
      aVerificar.push(l);
    }
  }
  if (aVerificar.length === 0) return out;

  let modo: 'items' | 'userProduct';
  try {
    const resolucao = resolverModoEstoque((await api.getMe()).tags);
    if (resolucao.modo == null) {
      for (const l of aVerificar) {
        out.push({
          anuncioId: l.anuncioId,
          produtoId: l.produtoId,
          enviado: l.quantidade,
          observado: null,
          resultado: 'nao-verificavel',
          detalhe: resolucao.recusa,
        });
      }
      return out;
    }
    modo = resolucao.modo;
  } catch (err) {
    if (!(err instanceof MercadoLivreError)) throw err;
    const detalhe = descreverFalhaMl(err, integracaoId);
    for (const l of aVerificar) {
      out.push({
        anuncioId: l.anuncioId,
        produtoId: l.produtoId,
        enviado: l.quantidade,
        observado: null,
        resultado: 'falhou',
        detalhe,
      });
    }
    return out;
  }

  const ids = aVerificar.map((l) => l.anuncioId!);
  let lidas = await lerQuantidades(api, modo, ids, integracaoId);
  const divergentes = aVerificar.filter((l) => lidas.get(l.anuncioId!) !== l.quantidade);
  if (divergentes.length > 0) {
    await esperar(esperaMs);
    const relidas = await lerQuantidades(
      api,
      modo,
      divergentes.map((l) => l.anuncioId!),
      integracaoId,
    );
    lidas = new Map([...lidas, ...relidas]);
  }
  for (const l of aVerificar) {
    const observado = lidas.get(l.anuncioId!) ?? null;
    out.push({
      anuncioId: l.anuncioId,
      produtoId: l.produtoId,
      enviado: l.quantidade,
      observado,
      resultado:
        observado == null
          ? 'falhou'
          : observado === l.quantidade
            ? 'confirmado'
            : 'divergente-provedor',
      detalhe: observado == null ? 'leitura-indisponivel' : null,
    });
  }
  return out;
}
