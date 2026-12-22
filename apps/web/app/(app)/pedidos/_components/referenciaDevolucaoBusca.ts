import {
  getDocsFromServer,
  query,
  where,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { execute } from 'firebase/firestore/pipelines';
import {
  buildPipeline,
  groupQuery,
  PIPELINE_ID_FIELD,
  type PipelineFieldFilter,
} from '@delfrance/data';
import { buscaNumeroPedido, CHAVE_NFE_REGEX, normalizarRastreio } from '@delfrance/schemas';
import { incidenteCollection } from '@/lib/data/incidenteCollection';
import { pedidoCollection, orderMLCollection } from '@/lib/data/pedidoCollection';
import { nfeCollection, NFEV4_COLLECTION_GROUP } from '@/lib/data/nfeCollection';

// `transporte` is what saved links carry in `?q=`; the screen says Rastreio.
export const modos = { pedido: 'Pedido', nfe: 'NF-e', transporte: 'Rastreio' };
export type Modo = keyof typeof modos;

export function lerReferencia(value: string) {
  const [tipo, ...partes] = value.split(':');
  const modo: Modo = tipo === 'nfe' || tipo === 'transporte' ? tipo : 'pedido';
  const termo = partes.join(':').trim();
  return { modo, termo };
}

export function erroReferencia(modo: Modo, termo: string) {
  if (!termo.trim()) return 'Informe o que deseja buscar.';
  if (
    modo === 'nfe' &&
    !CHAVE_NFE_REGEX.test(termo) &&
    !(/^\d{1,9}$/.test(termo) && Number(termo) > 0)
  ) {
    return 'Digite o número da NF-e ou a chave de 44 dígitos.';
  }
  return undefined;
}

async function pais(
  db: Firestore,
  grupo: 'nfev4' | 'orderML' | 'incidentes',
  campo: string,
  valor: string | number,
  aceita: (doc: QueryDocumentSnapshot) => boolean = () => true,
) {
  const base =
    grupo === NFEV4_COLLECTION_GROUP
      ? groupQuery(db, grupo, nfeCollection.converter)
      : grupo === 'orderML'
        ? groupQuery(db, grupo, orderMLCollection.converter)
        : groupQuery(db, grupo, incidenteCollection.converter);
  const snap = await getDocsFromServer(query(base.withConverter(null), where(campo, '==', valor)));
  const path = pedidoCollection.resolvePath({});
  return [
    ...new Set(
      snap.docs.flatMap((doc) => {
        const pai = doc.ref.parent.parent;
        return pai?.parent.path === path && aceita(doc) ? [pai.id] : [];
      }),
    ),
  ];
}

// Project only direction and rowId. Neither the sale nor the return needs
// to bring its items across the network to resolve this relationship.
async function pedidos(
  db: Firestore,
  saida: boolean,
  filters: PipelineFieldFilter[],
  idIn?: string[],
) {
  if (idIn?.length === 0) return [];
  const snap = await execute(
    buildPipeline(db, {
      collection: pedidoCollection.resolvePath({}),
      idIn,
      filters,
      select: ['ehSaida'],
    }),
  );
  return snap.results.flatMap((row) => {
    const data = row.data();
    const id = data[PIPELINE_ID_FIELD];
    return data.ehSaida === saida && typeof id === 'string' ? [id] : [];
  });
}

function pedidosPorCampo(db: Firestore, saida: boolean, field: string, value: string) {
  return pedidos(db, saida, [
    { field: 'ehSaida', op: 'eq', value: saida },
    { field, op: 'eq', value },
  ]);
}

/**
 * Pedidos of one direction that carry this exact shipment ID or tracking code.
 *
 * ⚠️ Three lookups, never one `or`: Enterprise answers that `or` by reading the
 * whole `ehSaida` slice (see `prefixoNumero` in `@delfrance/schemas`). The
 * package codes have a single-field index, so their direction is checked by
 * `pedidos` on the rows that come back.
 */
async function pedidosPorRastreio(db: Firestore, saida: boolean, codigo: string) {
  const ids = await Promise.all([
    pedidosPorCampo(db, saida, 'freteInicial.externalId', codigo),
    pedidosPorCampo(db, saida, 'freteInicial.codRastreio', codigo),
    pedidos(db, saida, [
      { field: 'freteInicial.rastreiosPacotes', op: 'array-contains', value: codigo },
    ]),
  ]);
  return [...new Set(ids.flat())];
}

/** Sales whose incidente shipped a return under this code. */
async function vendasPorCodigoDevolucao(db: Firestore, codigo: string) {
  const ids = await Promise.all(
    ['resolucao.frete.codigoDevolucao', 'resolucao.frete.codRastreio'].map((campo) =>
      // A `reenvio` is a new shipment TO the customer, not a return.
      pais(
        db,
        'incidentes',
        campo,
        codigo,
        (doc) => doc.get('resolucao.frete.operacaoIncidente') !== 'reenvio',
      ),
    ),
  );
  return ids.flat();
}

async function origens(db: Firestore, modo: Modo, termo: string) {
  if (modo === 'nfe') {
    const ids = CHAVE_NFE_REGEX.test(termo)
      ? await pais(db, 'nfev4', 'chave', termo)
      : await pais(db, 'nfev4', 'numeracao', Number(termo));
    return pedidos(db, true, [], ids);
  }
  if (modo === 'transporte') {
    return (
      await Promise.all([pedidosPorRastreio(db, true, termo), vendasPorCodigoDevolucao(db, termo)])
    ).flat();
  }
  const numero = buscaNumeroPedido(termo);
  const principal = pedidosPorCampo(db, true, 'numero', numero.op === 'eq' ? numero.value : termo);
  // A pack's numero can differ from the individual Mercado Livre order id.
  if (
    !/^\d+$/.test(termo) ||
    String(Number(termo)) !== termo ||
    !Number.isSafeInteger(Number(termo))
  )
    return principal;
  const internos = pais(db, 'orderML', 'id', Number(termo)).then((ids) =>
    pedidos(db, true, [], ids),
  );
  return (await Promise.all([principal, internos])).flat();
}

export async function buscarDevolucoes(db: Firestore, value: string) {
  const lida = lerReferencia(value);
  const { modo } = lida;
  const termo = modo === 'transporte' ? normalizarRastreio(lida.termo) : lida.termo;
  const erro = erroReferencia(modo, termo);
  if (erro || !value.startsWith(modo + ':')) throw new Error(erro ?? 'Referência inválida.');
  const [origensDaBusca, proprias] = await Promise.all([
    origens(db, modo, termo),
    // The return can carry the code itself, with no sale behind it.
    modo === 'transporte' ? pedidosPorRastreio(db, false, termo) : [],
  ]);
  const vendas = [...new Set(origensDaBusca)];
  const ids = new Set<string>(proprias);
  // Multiple matching issuers or series can point to the same return.
  for (let i = 0; i < vendas.length; i += 30) {
    const entradas = await pedidos(db, false, [
      { field: 'saidasRelacionadas', op: 'array-contains-any', value: vendas.slice(i, i + 30) },
    ]);
    for (const id of entradas) ids.add(id);
  }
  return { ids: [...ids] };
}

export async function buscarSaidasPorRastreio(db: Firestore, value: string) {
  const codigo = normalizarRastreio(value);
  return { ids: codigo ? await pedidosPorRastreio(db, true, codigo) : [] };
}
