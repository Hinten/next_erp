/**
 * What does Mercado Livre hold for a pedido's shipment: its status, and the NF-e?
 *
 * For an order whose label ML keeps refusing with `invoice_pending` although the
 * note was already sent.
 *
 *   pnpm --filter @delfrance/mercado-livre-app inspect:nota-envio \
 *     --project <id> --pedidoId <id>
 *
 * **Strictly read-only**: two GETs to ML, reads only in Firestore. It uses the
 * access token already stored and stops when that one has expired. It never
 * refreshes a token and never marks a refused one, so it cannot disturb the
 * credential the deployed backend is using.
 *
 * It prints no chave and no buyer data: only whether the chaves match, a few
 * control fields, and the NAMES of the other fields ML sent.
 *
 * `--project` is required, and the service account must belong to it.
 */
import {
  MercadoLivreError,
  MercadoLivreHttpError,
  createMercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import { INTEGRACAO_FRETE, idFromRef } from '@delfrance/schemas';

import { ProjetoDaCredencialError, getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import { createTokenDuravelStore } from '../lib/marketplace/core/tokenStore';
import { chavesDeVendaDoPedido, lerNotaNoEnvio } from '../lib/marketplace/nfe/notaNoEnvio';

function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

/** A reason to stop that the operator can act on: printed without a stack trace. */
class InspectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InspectError';
  }
}

function lerArgs(argv: readonly string[]): { projectId: string; pedidoId: string } {
  const valores = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const nome = argv[i]!;
    const valor = argv[i + 1]?.trim();
    if (nome !== '--project' && nome !== '--pedidoId') {
      throw new InspectError(`Opção desconhecida: ${nome}`);
    }
    if (!valor || valor.startsWith('--')) throw new InspectError(`${nome} exige um valor.`);
    valores.set(nome, valor);
  }
  const projectId = valores.get('--project');
  const pedidoId = valores.get('--pedidoId');
  if (projectId == null) throw new InspectError('--project é obrigatório.');
  if (pedidoId == null) throw new InspectError('--pedidoId é obrigatório.');
  return { projectId, pedidoId };
}

async function main(): Promise<void> {
  const { projectId, pedidoId } = lerArgs(process.argv.slice(2));
  const db = getAdminFirestoreDoProjeto(projectId);

  const snap = await pedidoCollection.docRef(db, {}, pedidoId).get();
  if (!snap.exists) throw new InspectError('Pedido não encontrado neste projeto.');
  const pedido = pedidoCollection.parseRead(
    snap.data() ?? {},
    pedidoCollection.docPath({}, pedidoId),
  );
  const frete = pedido.freteInicial;
  if (
    frete?.externalOptionIntegracao !== INTEGRACAO_FRETE.mercadoLivre ||
    !frete.externalId ||
    pedido.integracaoPedidoOuterRef == null
  ) {
    throw new InspectError('Este pedido não tem um envio do Mercado Livre.');
  }
  const shipmentId = String(frete.externalId);

  const store = createTokenDuravelStore(db, idFromRef(pedido.integracaoPedidoOuterRef));
  const token = await store.loadValid(Date.now());
  if (token == null) {
    throw new InspectError(
      'O token guardado expirou, e este script não renova tokens. ' +
        'O sistema renova sozinho no próximo uso: tente de novo em alguns minutos.',
    );
  }
  // No `onAccessTokenRejected` on purpose: a refusal here must not touch the
  // stored credential.
  const api = createMercadoLivreApi({ getAccessToken: async () => token.access_token });

  const shipment = await api.getShipment(shipmentId);
  log(`envio:         ${shipmentId}`);
  log(`status:        ${shipment.status ?? 'null'} / ${shipment.substatus ?? 'null'}`);

  const chaves = await chavesDeVendaDoPedido(db, pedidoId);
  log(`notas de venda aprovadas no ERP: ${chaves.length}`);

  const { situacao, nota } = await lerNotaNoEnvio(api, shipmentId, chaves);
  log(`nota no ML:    ${situacao}`);
  if (nota != null) {
    log(`  id:          ${nota.id ?? 'null'}`);
    log(`  status:      ${nota.status ?? 'null'}`);
    log(`  fiscal_key:  ${nota.fiscal_key == null ? 'ausente' : typeof nota.fiscal_key}`);
    log(`  campos:      ${Object.keys(nota).sort().join(', ')}`);
  }
}

try {
  await main();
} catch (err) {
  if (err instanceof InspectError || err instanceof ProjetoDaCredencialError) {
    log(`Parado: ${err.message}`);
  } else if (err instanceof MercadoLivreError) {
    // The message only: an ML body can carry order data.
    const status = err instanceof MercadoLivreHttpError ? ` (HTTP ${err.status})` : '';
    log(`O Mercado Livre não respondeu à consulta${status}: ${err.name}`);
  } else {
    throw err;
  }
  process.exitCode = 1;
}
