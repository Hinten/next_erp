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
  type PipelineSpec,
} from '@delfrance/data';
import {
  buscaNumeroPedido,
  CHAVE_NFE_REGEX,
  envioMercadoLivreConhecido,
  normalizarRastreio,
  rastreioConhecido,
  type BuscaNumeroPedido,
} from '@delfrance/schemas';
import { incidenteCollection } from '@/lib/data/incidenteCollection';
import { pedidoCollection, orderMLCollection } from '@/lib/data/pedidoCollection';
import { nfeCollection, NFEV4_COLLECTION_GROUP } from '@/lib/data/nfeCollection';

// `transporte` is what saved links carry in `?q=`; the screen says Rastreio.
export const modos = { busca: 'Busca', pedido: 'Pedido', nfe: 'NF-e', transporte: 'Rastreio' };
export type Modo = keyof typeof modos;

export function lerReferencia(value: string) {
  const [tipo, ...partes] = value.split(':');
  const modo: Modo = tipo === 'nfe' || tipo === 'transporte' || tipo === 'busca' ? tipo : 'pedido';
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
  op: '==' | 'array-contains' = '==',
  aceita: (doc: QueryDocumentSnapshot) => boolean = () => true,
) {
  const base =
    grupo === NFEV4_COLLECTION_GROUP
      ? groupQuery(db, grupo, nfeCollection.converter)
      : grupo === 'orderML'
        ? groupQuery(db, grupo, orderMLCollection.converter)
        : groupQuery(db, grupo, incidenteCollection.converter);
  const snap = await getDocsFromServer(query(base.withConverter(null), where(campo, op, valor)));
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

// Project only the fields needed to identify or join matches.
async function linhasPedido(
  db: Firestore,
  saida: boolean,
  spec: Pick<PipelineSpec, 'filters' | 'idIn' | 'limit' | 'orderBy'>,
  select = ['ehSaida'],
) {
  if (spec.idIn?.length === 0) return [];
  const snap = await execute(
    buildPipeline(db, {
      collection: pedidoCollection.resolvePath({}),
      ...spec,
      select,
    }),
  );
  return snap.results.flatMap((row) => {
    const data = row.data();
    const id = data[PIPELINE_ID_FIELD];
    return data.ehSaida === saida && typeof id === 'string' ? [{ id, data }] : [];
  });
}

async function pedidos(
  db: Firestore,
  saida: boolean,
  filters: PipelineFieldFilter[],
  idIn?: string[],
) {
  return (await linhasPedido(db, saida, { filters, idIn })).map(({ id }) => id);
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
async function correspondenciasDeFrete(db: Firestore, saida: boolean, codigo: string) {
  const [envio, rastreio, pacotes] = await Promise.all([
    pedidosPorCampo(db, saida, 'freteInicial.externalId', codigo),
    pedidosPorCampo(db, saida, 'freteInicial.codRastreio', codigo),
    pedidos(db, saida, [
      { field: 'freteInicial.rastreiosPacotes', op: 'array-contains', value: codigo },
    ]),
  ]);
  return { envio, rastreio: [...new Set([...rastreio, ...pacotes])] };
}

async function pedidosPorRastreio(db: Firestore, saida: boolean, codigo: string) {
  const { envio, rastreio } = await correspondenciasDeFrete(db, saida, codigo);
  return [...new Set([...envio, ...rastreio])];
}

/** Sales whose incidente shipped a return under this code. */
async function vendasPorCodigoDevolucao(db: Firestore, codigo: string) {
  const ids = await Promise.all([
    // The marketplace's own return label, saved by the channel's claim importer.
    pais(db, 'incidentes', 'codigosDevolucao', codigo, 'array-contains'),
    ...['resolucao.frete.codigoDevolucao', 'resolucao.frete.codRastreio'].map((campo) =>
      // A `reenvio` is a new shipment TO the customer, not a return.
      pais(
        db,
        'incidentes',
        campo,
        codigo,
        '==',
        (doc) => doc.get('resolucao.frete.operacaoIncidente') !== 'reenvio',
      ),
    ),
  ]);
  return ids.flat();
}

async function vendasPorIdMercadoLivre(db: Firestore, termo: string) {
  // A pack's numero can differ from the individual Mercado Livre order id.
  if (
    !/^\d+$/.test(termo) ||
    String(Number(termo)) !== termo ||
    !Number.isSafeInteger(Number(termo))
  ) {
    return [];
  }
  const ids = await pais(db, 'orderML', 'id', Number(termo));
  return pedidos(db, true, [], ids);
}

async function origens(db: Firestore, modo: Exclude<Modo, 'busca'>, termo: string) {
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
  return (
    await Promise.all([
      pedidosPorCampo(db, true, 'numero', numero.op === 'eq' ? numero.value : termo),
      vendasPorIdMercadoLivre(db, termo),
    ])
  ).flat();
}

export async function buscarDevolucoes(db: Firestore, value: string) {
  const lida = lerReferencia(value);
  const { modo } = lida;
  const termo = modo === 'transporte' ? normalizarRastreio(lida.termo) : lida.termo;
  const erro = erroReferencia(modo, termo);
  if (erro || !value.startsWith(modo + ':')) throw new Error(erro ?? 'Referência inválida.');
  if (modo === 'busca') return buscarPedidosPorReferencia(db, false, termo);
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

// Two batches of origin sales. Fetch one extra hit to tell a complete list
// from a partial result without counting the rest of a broad prefix.
const LIMITE_PREFIXO = 60;
const TAMANHO_LOTE_ORIGENS = 30;
type RotulosPorId = Map<string, Set<string>>;

function adicionarRotulo(rotulos: RotulosPorId, ids: Iterable<string>, rotulo: string) {
  for (const id of ids) {
    const anteriores = rotulos.get(id);
    if (anteriores) anteriores.add(rotulo);
    else rotulos.set(id, new Set([rotulo]));
  }
}

async function pedidosPorPrefixo(
  db: Firestore,
  saida: boolean,
  prefixo: Extract<BuscaNumeroPedido, { op: 'between' }>,
) {
  // Same seek as the Número filter: (ehSaida ASC, numero DESC).
  const linhas = await linhasPedido(db, saida, {
    filters: [
      { field: 'ehSaida', op: 'eq', value: saida },
      { field: 'numero', op: 'gte', value: prefixo.value },
      { field: 'numero', op: 'lte', value: prefixo.valueTo },
    ],
    orderBy: [{ field: 'numero', direction: 'desc' }],
    limit: LIMITE_PREFIXO + 1,
  });
  return {
    ids: linhas.slice(0, LIMITE_PREFIXO).map(({ id }) => id),
    truncated: linhas.length > LIMITE_PREFIXO,
  };
}

async function entradasPorOrigens(db: Firestore, origens: RotulosPorId, limit?: number) {
  const ids = [...origens.keys()];
  const entradas: RotulosPorId = new Map();
  const lotes = [];
  for (let i = 0; i < ids.length; i += TAMANHO_LOTE_ORIGENS) {
    lotes.push(
      linhasPedido(
        db,
        false,
        {
          filters: [
            {
              field: 'saidasRelacionadas',
              op: 'array-contains-any',
              value: ids.slice(i, i + TAMANHO_LOTE_ORIGENS),
            },
          ],
          limit,
        },
        ['ehSaida', 'saidasRelacionadas'],
      ),
    );
  }
  for (const { id, data } of (await Promise.all(lotes)).flat()) {
    if (!Array.isArray(data.saidasRelacionadas)) continue;
    for (const origem of data.saidasRelacionadas) {
      if (typeof origem !== 'string') continue;
      for (const rotulo of origens.get(origem) ?? []) adicionarRotulo(entradas, [id], rotulo);
    }
  }
  return entradas;
}

async function prefixos(
  db: Firestore,
  saida: boolean,
  prefixo: Extract<BuscaNumeroPedido, { op: 'between' }>,
  rotulos: RotulosPorId,
) {
  const [diretos, vendas] = await Promise.all([
    pedidosPorPrefixo(db, saida, prefixo),
    saida ? null : pedidosPorPrefixo(db, true, prefixo),
  ]);
  adicionarRotulo(rotulos, diretos.ids, saida ? 'Número do pedido' : 'Número da entrada');
  if (!vendas) return diretos.truncated;
  const origens: RotulosPorId = new Map();
  adicionarRotulo(origens, vendas.ids, 'Pedido de origem');
  const entradas = await entradasPorOrigens(db, origens, LIMITE_PREFIXO + 1);
  adicionarRotulo(rotulos, [...entradas.keys()].slice(0, LIMITE_PREFIXO), 'Pedido de origem');
  return diretos.truncated || vendas.truncated || entradas.size > LIMITE_PREFIXO;
}

export async function buscarPedidosPorReferencia(db: Firestore, saida: boolean, value: string) {
  const termo = normalizarRastreio(value);
  if (!termo) return { ids: [] };
  const numero = buscaNumeroPedido(termo);
  const numeroExato = numero.op === 'eq' ? numero.value : termo;
  const rotulos: RotulosPorId = new Map();
  const prefixo =
    numero.op === 'between' && !rastreioConhecido(termo) && !envioMercadoLivreConhecido(termo)
      ? prefixos(db, saida, numero, rotulos)
      : false;
  const [diretos, frete, devolvidos, relacionados, truncated] = await Promise.all([
    pedidosPorCampo(db, saida, 'numero', numeroExato),
    correspondenciasDeFrete(db, saida, termo),
    saida ? vendasPorCodigoDevolucao(db, termo).then((ids) => pedidos(db, true, [], ids)) : [],
    saida ? null : buscarEntradasPorReferenciaDeOrigem(db, termo, numeroExato),
    prefixo,
  ]);
  adicionarRotulo(rotulos, diretos, saida ? 'Número do pedido' : 'Número da entrada');
  adicionarRotulo(rotulos, frete.envio, 'ID do envio');
  adicionarRotulo(rotulos, frete.rastreio, 'Código de rastreio');
  adicionarRotulo(rotulos, devolvidos, 'Código da devolução');
  for (const [id, motivos] of relacionados ?? []) {
    for (const motivo of motivos) adicionarRotulo(rotulos, [id], motivo);
  }
  const ids = [...rotulos.keys()];
  const motivos = new Set([...rotulos.values()].flatMap((valores) => [...valores]));
  const labelsById =
    ids.length > 1 && motivos.size > 1
      ? new Map([...rotulos].map(([id, valores]) => [id, [...valores]]))
      : undefined;
  return { ids, truncated, labelsById };
}

async function buscarEntradasPorReferenciaDeOrigem(
  db: Firestore,
  termo: string,
  numeroExato: string,
) {
  const [vendas, vendasML, frete, incidentes] = await Promise.all([
    pedidosPorCampo(db, true, 'numero', numeroExato),
    vendasPorIdMercadoLivre(db, termo),
    correspondenciasDeFrete(db, true, termo),
    vendasPorCodigoDevolucao(db, termo),
  ]);
  const origens: RotulosPorId = new Map();
  adicionarRotulo(origens, [...vendas, ...vendasML], 'Pedido de origem');
  adicionarRotulo(origens, frete.envio, 'ID do envio de origem');
  adicionarRotulo(origens, [...frete.rastreio, ...incidentes], 'Código de rastreio');
  return entradasPorOrigens(db, origens);
}
