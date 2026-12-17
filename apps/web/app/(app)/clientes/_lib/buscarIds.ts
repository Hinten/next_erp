import { groupQuery } from '@delfrance/data';
import { incidenteCollection } from '@/lib/data/incidenteCollection';
import {
  documentId,
  getDocs,
  limit,
  or,
  query,
  where,
  type Firestore,
  type Query,
} from 'firebase/firestore';
import { parseRef, toOuterRefOrNull } from '@delfrance/schemas';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { pedidoCollection } from '@/lib/data/pedidoCollection';
import { ENDERECO_SEARCH_LIMIT as LIMIT, searchClienteIdsByEndereco } from './buscaPorEndereco';
import { formasDocumento, type identificarBusca } from './buscaCliente';

function buscar(ref: Query, field: string, value: string) {
  return getDocs(query(ref, where(field, '==', value), limit(LIMIT)));
}

export async function buscarIds(
  db: Firestore,
  { tipo, value }: ReturnType<typeof identificarBusca>,
): Promise<string[]> {
  if (!value) return [];
  if (tipo === 'Endereço') return searchClienteIdsByEndereco(db, value);
  if (tipo === 'CNPJ ou pedido') {
    const [clientes, pedidos] = await Promise.all([
      buscarIds(db, { tipo: 'CNPJ', value }),
      buscarIds(db, { tipo: 'Pedido', value }),
    ]);
    return [...new Set([...clientes, ...pedidos])].slice(0, LIMIT);
  }
  if (tipo !== 'Pedido' && tipo !== 'Rastreio') {
    const field =
      tipo === 'E-mail'
        ? where('email', '==', value)
        : where('cpf_cnpj', 'in', formasDocumento(value));
    const matches = await getDocs(query(clienteCollection.ref(db, {}), field, limit(LIMIT)));
    return matches.docs.map((doc) => doc.id);
  }

  const pedidos = pedidoCollection.ref(db, {}).withConverter(null);
  const ids = new Set<string>();
  function addCliente(raw: unknown) {
    const ref = toOuterRefOrNull(raw);
    if (!ref) return;
    const { collection, id } = parseRef(ref);
    if (collection === 'clientes') ids.add(id);
  }
  const [diretos, ...incidentes] = await Promise.all([
    tipo === 'Pedido'
      ? buscar(pedidos, 'numero', value)
      : getDocs(
          query(
            pedidos,
            or(
              where('freteInicial.codRastreio', '==', value),
              where('freteInicial.rastreiosPacotes', 'array-contains', value),
            ),
            limit(LIMIT),
          ),
        ),
    ...(tipo === 'Rastreio'
      ? ['resolucao.frete.codRastreio', 'resolucao.frete.codigoDevolucao'].map((field) =>
          buscar(groupQuery(db, 'incidentes', incidenteCollection.converter), field, value),
        )
      : []),
  ]);
  const encontrados = new Set(diretos.docs.map((doc) => doc.id));
  for (const doc of diretos.docs) addCliente(doc.get('clientePedidoOuterRef'));
  const faltantes = new Set<string>();
  for (const snapshot of incidentes) {
    for (const doc of snapshot.docs) {
      const parent = doc.ref.parent.parent;
      if (parent?.parent.path === pedidos.path && !encontrados.has(parent.id))
        faltantes.add(parent.id);
    }
  }
  const parents = [...faltantes];
  for (let i = 0; i < parents.length && ids.size < LIMIT; i += LIMIT) {
    const result = await getDocs(
      query(pedidos, where(documentId(), 'in', parents.slice(i, i + LIMIT))),
    );
    for (const doc of result.docs) addCliente(doc.get('clientePedidoOuterRef'));
  }
  return [...ids].slice(0, LIMIT);
}
