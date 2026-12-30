import { z } from 'zod';
import { idFromRefOrNull, type ItemDoPedido, type Pedido } from '@delfrance/schemas';
import { catalogId, readProducts } from '../catalogo';
import { clienteDoPedido, lerSessao, pedidosDoCliente, pedidosPeloNumero } from './clientes';
import type { PedidoLido } from './clientes';
import { ferramenta, lerCatalogo, RecusaAtendenteError, type ContextoDoCliente } from './contexto';
import { situacaoDaEntrega, situacaoDoPedido } from './situacoes';

const MAX_PEDIDOS = 5;
const MAX_ITENS = 20;
const DIA_US = 86_400_000_000;

export const CLIENTE_NAO_CONFIRMADO =
  'O cliente ainda não foi confirmado. Use confirmar_cliente antes de falar de pedidos.';
export const NENHUM_PEDIDO =
  'Nenhum pedido deste cliente com esses dados. Confira o número com ele ou busque sem filtro.';

/** What a customer may read about their own order. No price, no cost, no internal note. */
export interface PedidoParaCliente {
  pedidoId: string;
  numero: string | null;
  /** dd/mm/yyyy, in Brazil. */
  data: string | null;
  situacao: string;
  itens: { nome: string; quantidade: number }[];
  maisItens?: number;
  entrega: {
    situacao: string;
    transportadora: string | null;
    rastreios: string[];
    previsao: string | null;
    entregueEm: string | null;
  } | null;
}

const DATA = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
/** From the microseconds a pedido stores. */
export const dataBr = (us: number | null | undefined) =>
  typeof us === 'number' ? DATA.format(us / 1000) : null;

/** The lines in the order the pedido shows them, a returned one included. */
const itensDe = (pedido: Pedido): ItemDoPedido[] =>
  Object.values(pedido.itens ?? {})
    .flat()
    .sort((a, b) => a.ordem - b.ordem);

function entregaDe(frete: Pedido['freteInicial']): PedidoParaCliente['entrega'] {
  if (!frete) return null;
  const entregueEm = dataBr(frete.dataEntrega);
  return {
    situacao: situacaoDaEntrega(frete.estado),
    transportadora: frete.transportadora?.nome ?? null,
    rastreios: [
      ...new Set([frete.codRastreio, ...(frete.rastreiosPacotes ?? [])].filter((r) => !!r)),
    ] as string[],
    previsao: entregueEm === null ? dataBr(frete.dataPrevisaoEntrega) : null,
    entregueEm,
  };
}

export const buscarPedidos = (ctx: ContextoDoCliente) =>
  ferramenta({
    descricao:
      'Mostra os pedidos do cliente desta conversa, do mais novo ao mais antigo: data, itens, situação, ' +
      'entrega e rastreio. Só funciona depois que confirmar_cliente confirmar. ' +
      'Não informa valores; para isso, transfira para uma pessoa.',
    schema: z.object({
      numeroPedido: z
        .string()
        .max(40)
        .nullable()
        .default(null)
        .describe('Um pedido específico. Sem ele, vêm os mais recentes.'),
      ultimosDias: z
        .number()
        .int()
        .min(1)
        .max(730)
        .nullable()
        .default(null)
        .describe('Só os pedidos feitos neste período.'),
    }),
    async executar({ numeroPedido, ultimosDias }) {
      const { achados, nomes } = await lerCatalogo(ctx.db, async (leitura) => {
        const { tx } = leitura;
        const { clienteIds } = (await lerSessao(tx, ctx)).confirmacao;
        if (clienteIds.length === 0) throw new RecusaAtendenteError(CLIENTE_NAO_CONFIRMADO);
        const lidos: PedidoLido[] = numeroPedido
          ? (await pedidosPeloNumero(tx, ctx, numeroPedido)).filter((p) =>
              clienteIds.includes(clienteDoPedido(p) ?? ''),
            )
          : (await Promise.all(clienteIds.map((id) => pedidosDoCliente(tx, ctx, id)))).flat();
        const desde = ultimosDias === null ? 0 : ctx.agora * 1000 - ultimosDias * DIA_US;
        const achados = lidos
          .filter((p) => ultimosDias === null || (p.data.timestamp ?? 0) >= desde)
          .sort((a, b) => (b.data.timestamp ?? 0) - (a.data.timestamp ?? 0));
        const ids = achados
          .slice(0, MAX_PEDIDOS)
          .flatMap((p) => itensDe(p.data).slice(0, MAX_ITENS))
          .flatMap((i) => idFromRefOrNull(i.produtoUid) ?? []);
        const produtos = await readProducts(
          leitura,
          ids.filter((id) => catalogId.safeParse(id).success),
        );
        return {
          achados,
          nomes: new Map([...produtos].map(([id, p]) => [id, p.data.nome])),
        };
      });
      if (achados.length === 0) throw new RecusaAtendenteError(NENHUM_PEDIDO);
      const pedidos = achados.slice(0, MAX_PEDIDOS).map(({ id, data }): PedidoParaCliente => {
        const itens = itensDe(data);
        return {
          pedidoId: id,
          numero: data.numero,
          data: dataBr(data.timestamp),
          situacao: situacaoDoPedido(data.estado) ?? '',
          itens: itens.slice(0, MAX_ITENS).map((i) => ({
            // Never the SKU or the id, which `nomeDoItem` falls back to.
            nome: nomes.get(idFromRefOrNull(i.produtoUid) ?? '') || i.nomeDeVenda || 'Produto',
            quantidade: i.quantidade,
          })),
          ...(itens.length > MAX_ITENS ? { maisItens: itens.length - MAX_ITENS } : {}),
          entrega: entregaDe(data.freteInicial),
        };
      });
      for (const p of pedidos) ctx.memoria.pedidos.set(p.pedidoId, p);
      return { pedidos, ...(achados.length > MAX_PEDIDOS ? { haMais: true } : {}) };
    },
  });
