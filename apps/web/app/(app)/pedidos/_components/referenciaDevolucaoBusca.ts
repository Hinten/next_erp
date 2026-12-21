import { getDocsFromServer, query, where, type Firestore } from 'firebase/firestore';
import { execute } from 'firebase/firestore/pipelines';
import {
  buildPipeline,
  groupQuery,
  PIPELINE_ID_FIELD,
  type PipelineFieldFilter,
} from '@delfrance/data';
import { buscaNumeroPedido, CHAVE_NFE_REGEX } from '@delfrance/schemas';
import { pedidoCollection, orderMLCollection } from '@/lib/data/pedidoCollection';
import { nfeCollection, NFEV4_COLLECTION_GROUP } from '@/lib/data/nfeCollection';

export const modos = { pedido: 'Pedido', nfe: 'NF-e', transporte: 'Transporte' };
export type Modo = keyof typeof modos;

export function lerReferencia(value: string) {
  const [tipo, ...partes] = value.split(':');
  const modo: Modo = tipo === 'nfe' || tipo === 'transporte' ? tipo : 'pedido';
  const termo = partes.join(':').trim();
  return { modo, termo };
}

export function erroReferencia(modo: Modo, termo: string) {
  if (!termo.trim()) return 'Informe a referência da venda.';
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
  grupo: 'nfev4' | 'orderML',
  campo: string,
  valor: string | number,
) {
  const base =
    grupo === NFEV4_COLLECTION_GROUP
      ? groupQuery(db, grupo, nfeCollection.converter)
      : groupQuery(db, grupo, orderMLCollection.converter);
  const snap = await getDocsFromServer(query(base.withConverter(null), where(campo, '==', valor)));
  const path = pedidoCollection.resolvePath({});
  return [
    ...new Set(
      snap.docs.flatMap((doc) => {
        const pai = doc.ref.parent.parent;
        return pai?.parent.path === path ? [pai.id] : [];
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

async function origens(db: Firestore, modo: Modo, termo: string) {
  const porCampo = (field: string, value: string) =>
    pedidos(db, true, [
      { field: 'ehSaida', op: 'eq', value: true },
      { field, op: 'eq', value },
    ]);
  if (modo === 'nfe') {
    const ids = CHAVE_NFE_REGEX.test(termo)
      ? await pais(db, 'nfev4', 'chave', termo)
      : await pais(db, 'nfev4', 'numeracao', Number(termo));
    return pedidos(db, true, [], ids);
  }
  if (modo === 'transporte') {
    const codigo = /^[a-z]{2}\d{9}BR$/i.test(termo) ? termo.toUpperCase() : termo;
    return (
      await Promise.all([
        porCampo('freteInicial.externalId', termo),
        porCampo('freteInicial.codRastreio', codigo),
      ])
    ).flat();
  }
  const numero = buscaNumeroPedido(termo);
  const principal = porCampo('numero', numero.op === 'eq' ? numero.value : termo);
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
  const { modo, termo } = lerReferencia(value);
  const erro = erroReferencia(modo, termo);
  if (erro || !value.startsWith(modo + ':')) throw new Error(erro ?? 'Referência inválida.');
  const vendas = [...new Set(await origens(db, modo, termo))];
  const ids = new Set<string>();
  // Multiple matching issuers or series can point to the same return.
  for (let i = 0; i < vendas.length; i += 30) {
    const entradas = await pedidos(db, false, [
      { field: 'saidasRelacionadas', op: 'array-contains-any', value: vendas.slice(i, i + 30) },
    ]);
    for (const id of entradas) ids.add(id);
  }
  return { ids: [...ids] };
}
