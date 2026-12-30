import type { Firestore } from 'firebase-admin/firestore';
import { CLIENTE_DE_TESTE_IA, type ClienteDeTesteIa } from '@delfrance/schemas';
import {
  buscarCliente,
  confirmarCliente,
  exigirDoisFatos,
  MAX_FALHAS_DE_CONFIRMACAO,
  respostaBusca,
  responderConferencia,
} from './clientes';
import {
  ferramenta,
  RecusaAtendenteError,
  type ContextoDoCliente,
  type FerramentaAtendente,
} from './contexto';
import {
  dadosQueOClienteEscreveu,
  FATOS_PARA_CONFIRMAR,
  fatosQueConferem,
  numeroDigitado,
  quantosFatos,
} from './identidade';
import {
  buscarPedidos,
  CLIENTE_NAO_CONFIRMADO,
  dataBr,
  NENHUM_PEDIDO,
  type PedidoParaCliente,
} from './pedidos';
import { situacaoDaEntrega, situacaoDoPedido } from './situacoes';

const DIA = 86_400_000;

const pedidoDeTeste = (agora: number): PedidoParaCliente => ({
  pedidoId: 'pedido-de-teste',
  numero: CLIENTE_DE_TESTE_IA.numeroPedido,
  data: dataBr((agora - 5 * DIA) * 1000),
  situacao: situacaoDoPedido('pago') ?? '',
  itens: [{ nome: 'Camiseta básica de teste', quantidade: 2 }],
  entrega: {
    situacao: situacaoDaEntrega('aCaminho'),
    transportadora: 'Correios',
    rastreios: ['BR123456789BR'],
    previsao: dataBr((agora + 3 * DIA) * 1000),
    entregueEm: null,
  },
});

/**
 * The customer tools for the Testar tab: the same names, arguments, comparison and answers
 * as the real ones, over one made-up customer. They read and write nothing, so a test
 * cannot show a real person's order. `estado` is changed in place.
 */
export function ferramentasDoClienteDeTeste(
  ctx: Pick<ContextoDoCliente, 'agora' | 'memoria' | 'textosDoCliente'>,
  estado: ClienteDeTesteIa,
): Record<string, FerramentaAtendente> {
  const semBanco: ContextoDoCliente = {
    ...ctx,
    // Only the description and the arguments of the real tools are used.
    db: null as unknown as Firestore,
    conversaId: '',
    sessaoId: '',
    telefone: null,
  };
  const pedido = pedidoDeTeste(ctx.agora);
  const busca = buscarCliente(semBanco);
  const confirmacao = confirmarCliente(semBanco);
  const pedidos = buscarPedidos(semBanco);

  return {
    buscar_cliente: ferramenta({
      ...busca,
      executar: async () =>
        estado.confirmado
          ? respostaBusca.confirmado
          : respostaBusca.achados(1, { email: true, nome: true }),
    }),
    confirmar_cliente: ferramenta({
      ...confirmacao,
      async executar(args) {
        if (ctx.memoria.conferencia) return ctx.memoria.conferencia;
        const dados = dadosQueOClienteEscreveu(args, ctx.textosDoCliente);
        exigirDoisFatos(dados);
        if (estado.falhas >= MAX_FALHAS_DE_CONFIRMACAO)
          return responderConferencia(ctx.memoria, { conferiu: false, falhas: estado.falhas });
        const fatos = fatosQueConferem(dados, {
          nome: CLIENTE_DE_TESTE_IA.nome,
          email: CLIENTE_DE_TESTE_IA.email,
          numerosDePedido: [numeroDigitado(CLIENTE_DE_TESTE_IA.numeroPedido)],
          cepsDeEntrega: [CLIENTE_DE_TESTE_IA.cep],
        });
        const conferiu = fatos.length >= FATOS_PARA_CONFIRMAR;
        if (conferiu) estado.confirmado = true;
        // As in the real one: a wrong fact beside two right ones still counts.
        if (!conferiu || fatos.length < quantosFatos(dados)) estado.falhas += 1;
        return responderConferencia(ctx.memoria, { conferiu, falhas: estado.falhas });
      },
    }),
    buscar_pedidos: ferramenta({
      ...pedidos,
      async executar({ numeroPedido, ultimosDias }) {
        if (!estado.confirmado) throw new RecusaAtendenteError(CLIENTE_NAO_CONFIRMADO);
        const outro =
          !!numeroPedido &&
          numeroDigitado(numeroPedido) !== numeroDigitado(CLIENTE_DE_TESTE_IA.numeroPedido);
        if (outro || (ultimosDias !== null && ultimosDias < 5))
          throw new RecusaAtendenteError(NENHUM_PEDIDO);
        ctx.memoria.pedidos.set(pedido.pedidoId, pedido);
        return { pedidos: [pedido] };
      },
    }),
  };
}
