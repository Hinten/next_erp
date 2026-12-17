import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  clienteCollection,
  enderecoCollection,
  filialCollection,
  incidenteCollection,
  intFreteCollection,
  pedidoCollection,
  nfev4Collection,
} from '@delfrance/data/admin/collections';
import {
  INTEGRACAO_FRETE,
  decomporChaveAcesso,
  flattenPedidoItens,
  freteIncidenteBloqueado,
  idFromRefOrNull,
  operacoesFreteIncidente,
  partesFrete,
  toDocPathOrNull,
} from '@delfrance/schemas';
import {
  buildCalculatePayload,
  buildCartItem,
  isErroredOption,
  meOptionPrice,
  MelhorEnvioError,
  montarReversa,
  parseMePrice,
  toVolumeInput,
  normalizeVolume,
  type CartAddressInput,
  type MelhorEnvioApi,
  type PedidoFreteIncidente,
  type ResumoFreteIncidente,
} from '@delfrance/integrations-freight-br';
import { normalizeDocumento } from '@delfrance/core/documents';
import { centavosDeReais, formatReais, roundReais } from '@delfrance/core/money';
import { wireNumber } from '@delfrance/core/wire';
import { localTelefoneOrNull } from '@delfrance/core/phone';

export class FreteIncidenteError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

/**
 * The cart costs MORE than the operator agreed to pay. Still a 409
 * `ME_INCIDENTE` on the wire (an older browser reads it as a plain refusal);
 * the numbers ride along so the modal can offer to buy at the real price.
 */
export class PrecoCarrinhoError extends FreteIncidenteError {
  constructor(
    message: string,
    readonly detalhes: {
      readonly precoCarrinho: number;
      readonly precoCotado: number;
      readonly seguroCarrinho: number | null;
    },
  ) {
    super(message);
  }
}

const mesmoValor = (a: number, b: number) => centavosDeReais(a) === centavosDeReais(b);
/** The cart may cost what was quoted or less; never more without `precoAceito`. */
const cabeNoTeto = (preco: number, teto: number) => centavosDeReais(preco) <= centavosDeReais(teto);

export type Compra = Extract<PedidoFreteIncidente, { acao: 'comprar' }>;
type Cotacao = Compra | Extract<PedidoFreteIncidente, { acao: 'cotar' }>;
type Preparo = Cotacao | Extract<PedidoFreteIncidente, { acao: 'preparar' }>;

export function exigir(ok: unknown, msg: string, status = 409): asserts ok {
  if (!ok) throw new FreteIncidenteError(msg, status);
}
export const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

function resumoParte(p: CartAddressInput) {
  exigir(
    [
      p.name,
      p.address,
      p.number,
      p.district,
      p.city,
      p.stateAbbr,
      p.companyDocument || p.document,
    ].every((v) => v?.trim()) && /^\d{8}$/.test(p.postalCode),
    'Revise nome, documento e endereço completo de ambas as partes.',
    400,
  );
  return {
    nome: p.name,
    endereco: [p.address, p.number, p.complement, p.district, p.city, p.stateAbbr, p.postalCode]
      .filter(Boolean)
      .join(', '),
    cidade: p.city,
    uf: p.stateAbbr,
    cep: p.postalCode,
  };
}

export async function lerAlvo(
  db: Firestore,
  req: Pick<PedidoFreteIncidente, 'pedidoId' | 'incidenteId'>,
  tx?: Transaction,
) {
  const { pedidoId, incidenteId } = req;
  const ref = incidenteCollection.docRef(db, { pedidoId }, incidenteId);
  const pr = pedidoCollection.docRef(db, {}, pedidoId);
  const [p, i] = tx ? await tx.getAll(pr, ref) : await db.getAll(pr, ref);
  exigir(p?.exists && i?.exists, 'Pedido ou incidente não encontrado.', 404);
  const inc = incidenteCollection.parseRead(i.data());
  const pedido = pedidoCollection.parseRead(p.data());
  return { ref, inc, pedido, frete: inc.resolucao?.frete, updateTime: i.updateTime! };
}

/** Read every shipping input again when anchoring and just before spending.
 * The incident freight itself changes when anchored, so version the resolution
 * identity and physical inputs separately from the provider progress. */
export async function preparar(db: Firestore, req: Preparo, tx?: Transaction, ancora?: string) {
  const alvo = await lerAlvo(db, req, tx);
  const { inc, pedido, frete } = alvo;
  exigir(
    operacoesFreteIncidente(inc).includes(req.operacao),
    'Operação incompatível com a resolução do incidente.',
  );
  exigir(
    ancora ? frete?.printLabelId === ancora : !freteIncidenteBloqueado(inc),
    'O frete deste incidente já foi iniciado. Atualize a página.',
  );
  const ir = intFreteCollection.docRef(db, {}, req.intFreteId);
  const integracaoSnap = tx ? await tx.get(ir) : await ir.get();
  exigir(integracaoSnap.exists, 'Integração não encontrada.', 404);
  const conta = intFreteCollection.parseRead(integracaoSnap.data());
  exigir(
    conta.ativo && conta.tipo === INTEGRACAO_FRETE.melhorEnvios && conta.enderecoDeOrigem,
    'Selecione uma integração Melhor Envio ativa com endereço de origem.',
  );
  const inicial = pedido.freteInicial;
  const enderecoRef =
    frete?.enderecoFreteOuterReference ??
    inicial?.enderecoFreteOuterReference ??
    pedido.enderecoFiscalOuterRef;
  const path = toDocPathOrNull(enderecoRef);
  const clienteId = idFromRefOrNull(
    frete?.clienteRecebedorOuterReference ??
      inicial?.clienteRecebedorOuterReference ??
      pedido.clientePedidoOuterRef,
  );
  const filialId = idFromRefOrNull(conta.filialIntegracaoFreteOuterRef);
  const enderecoId = idFromRefOrNull(enderecoRef);
  exigir(
    clienteId &&
      filialId &&
      enderecoId &&
      path === 'clientes/' + clienteId + '/enderecos/' + enderecoId,
    'Confira o cliente e o endereço de entrega do pedido.',
    400,
  );
  const refs = [
    filialCollection.docRef(db, {}, filialId),
    clienteCollection.docRef(db, {}, clienteId),
    enderecoCollection.docRef(db, { clienteId }, enderecoId),
  ];
  const [f, c, e] = tx ? await tx.getAll(...refs) : await db.getAll(...refs);
  exigir(f?.exists && c?.exists && e?.exists, 'Filial, cliente ou endereço não encontrado.', 404);
  const { from: loja, to: cliente } = partesFrete({
    enderecoOrigem: conta.enderecoDeOrigem,
    filial: filialCollection.parseRead(f.data()),
    enderecoDestino: enderecoCollection.parseRead(e.data()),
    clienteDestino: clienteCollection.parseRead(c.data()),
  });
  const reverso = req.operacao !== 'reenvio';
  exigir(pedido.itens && typeof pedido.itens === 'object', 'Pedido sem itens.', 400);
  const itens = flattenPedidoItens(pedido.itens).map((it) => ({
    nome: it.nomeDeVenda || it.sku || 'Item',
    quantidade: it.quantidade,
    unitario: roundReais(it.precoDeVenda - (it.descontoUnitario ?? 0)),
  }));
  exigir(itens.length, 'Pedido sem itens.', 400);
  const original =
    inicial?.externalOptionIntegracao === INTEGRACAO_FRETE.melhorEnvios &&
    idFromRefOrNull(inicial.integracaoFreteOuterRef) === req.intFreteId
      ? inicial.printLabelId
      : null;
  const versao = hash([
    req.pedidoId,
    req.incidenteId,
    req.intFreteId,
    req.operacao,
    inc.tipo,
    inc.origem,
    inc.resolucao?.tipo,
    inc.timestamp,
    pedido.itens,
    loja,
    cliente,
    original,
    path,
  ]);
  const volumes = frete?.volumes ?? inicial?.volumes;
  const resumo: ResumoFreteIncidente = {
    versao,
    remetente: resumoParte(reverso ? cliente : loja),
    destinatario: resumoParte(reverso ? loja : cliente),
    email: cliente.email ?? '',
    telefone: cliente.phone ?? '',
    itens,
    volumes: volumes?.length
      ? volumes.map((v) => normalizeVolume(toVolumeInput(v)))
      : [normalizeVolume({})],
  };
  return { ...alvo, original, loja, cliente, resumo, reverso, clienteId, enderecoId };
}
export type Contexto = Awaited<ReturnType<typeof preparar>>;

export function selecionar(ctx: Pick<Contexto, 'resumo'>, req: Cotacao) {
  const { dados, operacao } = req;
  exigir(req.versao === ctx.resumo.versao, 'O pedido ou endereço mudou. Reabra o frete.');
  exigir(
    new Set(dados.itens.map((i) => i.linha)).size === dados.itens.length,
    'Item repetido.',
    400,
  );
  const produtos = dados.itens.map(({ linha, quantidade }) => {
    const it = ctx.resumo.itens[linha];
    exigir(
      it && quantidade > 0 && quantidade <= it.quantidade && it.unitario > 0,
      'Quantidade ou valor inválido. Revise os itens.',
      400,
    );
    return { name: it.nome, quantity: quantidade, unitaryValue: it.unitario };
  });
  if (operacao === 'codigo') {
    exigir(
      dados.volumes.length === 1 &&
        dados.email &&
        /^\d{10,11}$/.test(localTelefoneOrNull(dados.telefone) ?? ''),
      'Código de devolução exige um volume, e-mail e telefone com DDD.',
      400,
    );
  }
  if (operacao === 'reenvio') {
    exigir(
      dados.chave
        ? !dados.declaracao && decomporChaveAcesso(dados.chave)?.mod === '55'
        : dados.declaracao,
      'Informe outra chave de NF-e válida ou confirme a declaração de conteúdo.',
      400,
    );
  } else exigir(!dados.chave, 'A devolução não reutiliza a nota de envio.', 400);
  return produtos;
}

export async function cotar(api: MelhorEnvioApi, ctx: Contexto, req: Cotacao) {
  selecionar(ctx, req);
  const opcoes = await api.calculate(
    buildCalculatePayload({
      fromPostalCode: ctx.resumo.remetente.cep,
      toPostalCode: ctx.resumo.destinatario.cep,
      volumes: req.dados.volumes,
      insuranceValue: req.dados.seguro,
    }),
  );
  return opcoes.filter(
    (o) =>
      !isErroredOption(o) &&
      (meOptionPrice(o) ?? 0) > 0 &&
      (req.operacao !== 'codigo' || o.id === 1 || o.id === 2),
  );
}

const parteMe = z.object({
  postal_code: z.string().transform((v) => v.replace(/-/g, '')),
  document: z.string().nullish(),
  company_document: z.string().nullish(),
});
const partesMe = z.object({ from: parteMe, to: parteMe });
const produtosMe = z.array(
  z.object({ name: z.string(), quantity: wireNumber(), unitary_value: wireNumber() }),
);
export async function inserir(db: Firestore, api: MelhorEnvioApi, ctx: Contexto, req: Compra) {
  const products = selecionar(ctx, req);
  const { dados, operacao, servico } = req;
  exigir(req.confirmacao === operacao, 'Confirme a direção do frete.', 400);
  if (dados.chave) {
    const notas = await nfev4Collection.ref(db, { pedidoId: req.pedidoId }).get();
    exigir(
      !notas.docs.some((n) => n.get('chave') === dados.chave),
      'Não reutilize a NF-e do envio original.',
      400,
    );
  }
  const opcao = (await cotar(api, ctx, req)).find((o) => o.id === servico);
  // `preco` is bound to a LIVE quote: the server never trusts a number the
  // browser merely sent, so a stale or tampered price is a new quote, not a cap.
  const precoCotado = opcao ? meOptionPrice(opcao) : null;
  exigir(
    opcao && precoCotado != null && mesmoValor(precoCotado, req.preco),
    'Serviço ou preço mudou. Faça nova cotação.',
  );
  const telefone = localTelefoneOrNull(dados.telefone);
  const cart = buildCartItem({
    service: servico,
    agency: req.agencia,
    reverse: ctx.reverso,
    from: ctx.loja,
    to: { ...ctx.cliente, email: dados.email, phone: telefone },
    products,
    volumes: dados.volumes,
    options: { insuranceValue: dados.seguro, invoiceKey: dados.chave },
  });
  const parcial =
    products.length !== ctx.resumo.itens.length ||
    dados.itens.some((it) => it.quantidade !== ctx.resumo.itens[it.linha]?.quantidade);
  let original: string | null = null;
  if (operacao === 'codigo') {
    exigir(
      req.agencia === null && (servico === 1 || servico === 2),
      'Serviço inválido para devolução.',
      400,
    );
    if (ctx.original && !parcial) {
      const o = await api.getOrder(ctx.original);
      const partes = partesMe.safeParse(o);
      exigir(
        o.id === ctx.original &&
          o.delivered_at &&
          partes.success &&
          partes.data.from.postal_code === ctx.loja.postalCode &&
          partes.data.to.postal_code === ctx.cliente.postalCode,
        'Confira a entrega e os endereços do envio original.',
      );
      original = o.id;
    }
  }
  const adicionado =
    operacao === 'codigo'
      ? await api.addReverse(montarReversa(cart, { ...dados, telefone: telefone ?? '' }, original))
      : await api.addToCart(cart);
  exigir(
    adicionado.id &&
      !adicionado.id.includes('/') &&
      adicionado.id !== ctx.pedido.freteInicial?.printLabelId,
    'Identificador de frete inválido.',
  );
  const id = adicionado.id;
  let lido: Record<string, unknown> | null = null;
  return largarSeRecusado(
    api,
    id,
    async () => {
      const order = await api.getOrder(id);
      lido = order;
      exigir(order.id === id, 'Identificador do carrinho divergente.');
      const precoCarrinho = validarCarrinho(order, { ...req, seguro: dados.seguro }, ctx);
      if (parcial) {
        const accepted = produtosMe.safeParse(order.products ?? adicionado.products);
        exigir(
          accepted.success &&
            accepted.data.length === products.length &&
            products.every((p, i) => {
              const item = accepted.data[i];
              return (
                item?.name === p.name.slice(0, 50) &&
                item.quantity === p.quantity &&
                item.unitary_value === roundReais(p.unitaryValue)
              );
            }),
          'O Melhor Envio não confirmou os itens parciais. Nada foi pago.',
        );
      }
      // The ceiling this cart was accepted under — what the checkout and a
      // resume validate it against: the quote, or the price the operator accepted.
      const teto = cabeNoTeto(precoCarrinho, req.preco) ? req.preco : precoCarrinho;
      return { order, opcao, products, precoCotado, precoCarrinho, teto };
    },
    () => jaProcessado(lido),
  );
}

const jaProcessado = (o: Record<string, unknown> | null) => !!(o?.paid_at || o?.generated_at);

/**
 * Runs `etapa` on an item that sits in the Melhor Envio cart but is neither
 * paid nor anchored on the incident. If it refuses, the item would wait unpaid
 * in the account's cart — where "pay all" in the Melhor Envio panel buys it —
 * so it is dropped. Only on errors that prove nothing was written: our own
 * refusal (`FreteIncidenteError`, thrown before any commit) and a failed
 * Melhor Envio read. Anything else may have anchored it, so it stays; and so
 * does an item `manter` says is paid or possibly anchored.
 */
export async function largarSeRecusado<T>(
  api: MelhorEnvioApi,
  id: string,
  etapa: () => Promise<T>,
  manter: () => boolean,
): Promise<T> {
  try {
    return await etapa();
  } catch (err) {
    if ((err instanceof FreteIncidenteError || err instanceof MelhorEnvioError) && !manter())
      await removerDoCarrinho(api, id);
    throw err;
  }
}

async function removerDoCarrinho(api: MelhorEnvioApi, id: string) {
  try {
    await api.removeFromCart(id);
  } catch (err) {
    if (!(err instanceof MelhorEnvioError)) throw err;
    console.warn('[frete-incidente] item não pago ficou no carrinho', id, err.message);
  }
}

const valorMe = z.union([z.number(), z.string()]);

/** Check the cart Melhor Envio built before paying it; answers its price. */
export function validarCarrinho(
  o: Record<string, unknown>,
  req: Pick<Compra, 'servico' | 'preco' | 'precoAceito'> & { readonly seguro?: number },
  ctx: Contexto,
): number {
  const p = valorMe.safeParse(o.price);
  const precoCarrinho = p.success ? parseMePrice(p.data) : null;
  exigir(precoCarrinho != null, 'Preço do carrinho ilegível. Confira antes de pagar.');
  // Above the quote only at EXACTLY the price the operator accepted: a number
  // Melhor Envio itself produced, so a bogus `precoAceito` pays nothing.
  const aceito = req.precoAceito != null && mesmoValor(precoCarrinho, req.precoAceito);
  if (!cabeNoTeto(precoCarrinho, req.preco) && !aceito) {
    const s = wireNumber().safeParse(o.insurance_value);
    const seguroCarrinho = s.success ? s.data : null;
    // Named only when it differs from what we sent — that is the line that
    // says WHY Melhor Envio priced the cart above its own quote.
    const seguro =
      seguroCarrinho != null && seguroCarrinho !== req.seguro
        ? ` Seguro aplicado pelo Melhor Envio: ${formatReais(seguroCarrinho)}` +
          (req.seguro != null ? ` (informado: ${formatReais(req.seguro)}).` : '.')
        : '';
    throw new PrecoCarrinhoError(
      `O Melhor Envio cobra ${formatReais(precoCarrinho)} no carrinho; a cotação confirmada era ` +
        `${formatReais(req.preco)}.${seguro} Nada foi pago.`,
      { precoCarrinho, precoCotado: req.preco, seguroCarrinho },
    );
  }
  const service = wireNumber().safeParse(o.service_id);
  exigir(service.success && service.data === req.servico, 'Serviço do carrinho divergente.');
  const partes = partesMe.safeParse(o);
  exigir(
    partes.success &&
      partes.data.from.postal_code === ctx.resumo.remetente.cep &&
      partes.data.to.postal_code === ctx.resumo.destinatario.cep,
    'Origem ou destino do carrinho divergente. Nada foi pago.',
  );
  const { from, to } = partes.data;
  if (from.postal_code === to.postal_code) {
    exigir(
      (from.document || from.company_document) && (to.document || to.company_document),
      'CEPs iguais sem confirmação dos documentos das duas partes. Nada foi pago.',
    );
  }
  const cliente = ctx.reverso ? from : to;
  const loja = ctx.reverso ? to : from;
  for (const [parte, prevista] of [
    [cliente, ctx.cliente],
    [loja, ctx.loja],
  ] as const) {
    const doc = parte.company_document || parte.document;
    if (doc)
      exigir(
        normalizeDocumento(doc) ===
          normalizeDocumento(
            prevista.companyDocument || ('document' in prevista ? prevista.document : null) || '',
          ),
        'Documento do remetente ou destinatário divergente.',
      );
  }
  return precoCarrinho;
}
