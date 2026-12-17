import { randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { nowMicros } from '@delfrance/core/datetime';
import {
  compraEtiquetaCollection,
  etiquetaIncidenteCollection,
} from '@delfrance/data/admin/collections';
import {
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  operacoesFreteIncidente,
  resolucaoSchema,
  toOuterRef,
  type Incidente,
} from '@delfrance/schemas';
import type {
  PedidoFreteIncidente,
  ResultadoFreteIncidente,
  Order,
} from '@delfrance/integrations-freight-br';
import {
  COMPRA_ETIQUETA_LEASE_MS,
  COMPRA_ETIQUETA_JANELA_PAGA_MS,
  leaseDe,
  ehDesfechoPagoIncerto,
} from './compraEtiqueta';
import { resolverEstadoFinalCompraEtiqueta } from './estadoEtiqueta';
import { intFreteIdFromOuterRef } from './notificacao';
import { loadMelhorEnvioContext } from './melhorEnvio';
import {
  type Compra,
  exigir,
  FreteIncidenteError,
  hash,
  preparar,
  lerAlvo,
  cotar,
  inserir,
  largarSeRecusado,
  validarCarrinho,
} from './freteIncidente';

type Pagar = Compra | Extract<PedidoFreteIncidente, { acao: 'retomar' }>;
type Frete = NonNullable<NonNullable<Incidente['resolucao']>['frete']>;

function validarVinculo(f: Frete | null | undefined, id: string, intFreteId: string) {
  exigir(
    f?.printLabelId === id && intFreteIdFromOuterRef(f.integracaoFreteOuterRef) === intFreteId,
    'Vínculo alterado. Verifique o frete no Melhor Envio antes de tentar novamente.',
    412,
  );
}
function aceitarOrdem(o: Order, id: string) {
  exigir(o.id === id, 'Identificador divergente no Melhor Envio.');
  exigir(
    !o.canceled_at &&
      !o.expired_at &&
      !o.suspended_at &&
      !['canceled', 'cancelled', 'expired', 'suspended', 'paused'].includes(o.status ?? ''),
    'Frete cancelado, expirado ou suspenso. Confira no Melhor Envio.',
  );
}

function resultado(o: Order, codigo: boolean): ResultadoFreteIncidente {
  return {
    tipo: 'situacao',
    id: o.id,
    gerado: !!o.generated_at,
    codigo: codigo && o.generated_at ? o.tracking?.trim() || null : null,
  };
}

async function sincronizar(
  db: Firestore,
  req: PedidoFreteIncidente,
  intFreteId: string,
  order: Order,
  versao: Awaited<ReturnType<typeof lerAlvo>>['updateTime'],
  check?: (tx: Transaction) => Promise<void>,
) {
  return db.runTransaction(async (tx) => {
    const { frete: f, ref, updateTime } = await lerAlvo(db, req, tx);
    exigir(
      versao.isEqual(updateTime),
      'O incidente mudou durante a consulta. Atualize a situação.',
      412,
    );
    exigir(f, 'Incidente sem frete.', 404);
    validarVinculo(f, order.id, intFreteId);
    if (check) await check(tx);
    const codigo = f.operacaoIncidente === 'codigo';
    const patch: Record<string, unknown> = { ultimaModificacao: nowMicros() };
    if (order.generated_at) {
      patch['resolucao.frete.geradoEm'] = order.generated_at;
      patch['resolucao.frete.compraPendente'] = false;
      if (codigo && order.tracking?.trim())
        patch['resolucao.frete.codigoDevolucao'] = order.tracking.trim();
      if (codigo && order.expired_at) patch['resolucao.frete.validadeCodigo'] = order.expired_at;
    }
    if (order.tracking?.trim()) patch['resolucao.frete.codRastreio'] = order.tracking.trim();
    if (
      order.generated_at ||
      order.canceled_at ||
      order.suspended_at ||
      order.status === 'canceled' ||
      order.status === 'suspended'
    )
      patch['resolucao.frete.estado'] = resolverEstadoFinalCompraEtiqueta(
        f.estado,
        order.canceled_at ? 'canceled' : order.suspended_at ? 'suspended' : (order.status ?? null),
      );
    if (Object.keys(patch).length > 1) tx.update(ref, patch);
    return resultado(order, codigo);
  });
}

/** No ME call inside an OCC retry. An admin-only binding authorizes a resume,
 * never the editable incident or a label id supplied by a browser. */
async function comprar(db: Firestore, req: Pagar, uid: string, inicio: number) {
  const { pedidoId, incidenteId } = req;
  const claim = compraEtiquetaCollection.docRef(db, { pedidoId }, 'incidente-' + hash(incidenteId));
  const dono = randomUUID();
  const janela = inicio + COMPRA_ETIQUETA_JANELA_PAGA_MS;
  const alvo = await db.runTransaction(async (tx) => {
    const a = await lerAlvo(db, req, tx);
    const atual = await tx.get(claim);
    const now = Date.now();
    const lease = leaseDe(atual.data(), now, pedidoId);
    exigir(
      !lease || lease.leaseExpiraEmMs <= now,
      'Compra em andamento. Aguarde e atualize a situação.',
      423,
    );
    const id = a.frete?.printLabelId;
    const op = req.confirmacao;
    exigir(operacoesFreteIncidente(a.inc).includes(op), 'Direção não permitida.');
    let intFreteId: string;
    let versao: string;
    let servico: number;
    let preco: number;
    if (req.acao === 'comprar') {
      exigir(req.operacao === op && !id, 'Frete ou confirmação alterados. Atualize o incidente.');
      ({ intFreteId, versao, servico, preco } = req);
    } else {
      exigir(
        id && !id.includes('/') && a.frete?.operacaoIncidente === op && a.frete.compraPendente,
        'Não há compra pendente para retomar.',
      );
      const snap = await tx.get(etiquetaIncidenteCollection.docRef(db, {}, id));
      exigir(snap.exists, 'Compra sem vínculo seguro. Confira no Melhor Envio.');
      const vinculo = etiquetaIncidenteCollection.parse(snap.data());
      exigir(
        vinculo.pedidoId === pedidoId &&
          vinculo.incidenteId === incidenteId &&
          vinculo.operacao === op,
        'Vínculo de compra divergente.',
      );
      ({ intFreteId, versao, servico, preco } = vinculo);
      validarVinculo(a.frete, id, intFreteId);
    }
    tx.set(
      claim,
      compraEtiquetaCollection.parse({
        dono,
        uid,
        intFreteId,
        criadoEmMs: now,
        leaseExpiraEmMs: now + COMPRA_ETIQUETA_LEASE_MS,
      }),
    );
    return { id, intFreteId, versao, servico, preco, operacao: op, pedidoId, incidenteId };
  });
  const posse = async (tx: Transaction) => {
    const atual = leaseDe((await tx.get(claim)).data(), Date.now(), pedidoId);
    exigir(
      atual?.dono === dono && Date.now() < atual.leaseExpiraEmMs,
      'Compra interrompida. Atualize a situação.',
    );
  };
  const { intFreteId, operacao, versao, servico } = alvo;
  // The most this cart may cost: the binding's on a resume; on a buy, the
  // quote — or the dearer cart price the operator accepted (`inserir` says).
  let teto = alvo.preco;
  let incerto = false;
  try {
    const { api } = await loadMelhorEnvioContext(db, intFreteId);
    let order: Order;
    if (req.acao === 'comprar') {
      const ctx = await preparar(db, req);
      const criado = await inserir(db, api, ctx, req);
      order = criado.order;
      teto = criado.teto;
      const id = order.id;
      const pago = !!(order.paid_at || order.generated_at);
      // Until the anchor commits, a refusal leaves this item unpaid in the cart
      // and linked to nothing. Once a transaction attempt has run to the end its
      // commit may have landed (a retried commit re-runs the callback, which
      // then refuses on our own anchor), so from there on the item is kept.
      let ancoraTentada = false;
      await largarSeRecusado(
        api,
        id,
        async () => {
          aceitarOrdem(order, id);
          exigir(!pago, 'Carrinho já processado.');
          await db.runTransaction(async (tx) => {
            const atual = await preparar(db, req, tx);
            await posse(tx);
            exigir(atual.resumo.versao === versao, 'Dados alterados durante a compra.');
            const frete = resolucaoSchema.shape.frete.parse({
              ...atual.frete,
              estado: ESTADO_FRETE.iniciado,
              ehReverso: atual.reverso,
              operacaoIncidente: operacao,
              compraPendente: true,
              printLabelId: id,
              externalOptionIntegracao: INTEGRACAO_FRETE.melhorEnvios,
              externalOptionId: String(servico),
              externalOptionData: {
                id: servico,
                name: criado.opcao.name,
                company: criado.opcao.company ?? null,
                agency: req.agencia,
              },
              integracaoFreteOuterRef: toOuterRef('int_frete/' + intFreteId),
              clienteRecebedorOuterReference: toOuterRef('clientes/' + atual.clienteId),
              enderecoFreteOuterReference: toOuterRef(
                'clientes/' + atual.clienteId + '/enderecos/' + atual.enderecoId,
              ),
              itensIncidente: req.dados.itens.map((i, n) => ({
                ...i,
                nome: criado.products[n]!.name,
              })),
              volumes: req.dados.volumes.map((v) => ({
                quantidade: 1,
                pesoBruto: v.weight,
                dimensoes: { altura: v.height, largura: v.width, comprimento: v.length },
              })),
              valor_assegurado: req.dados.seguro,
              // What Melhor Envio quoted and what its cart charges (never above
              // `teto`, which the binding below keeps for the checkout and a resume).
              custoCalculado: criado.precoCotado,
              custoFinal: criado.precoCarrinho,
              codRastreio: null,
            });
            tx.create(
              etiquetaIncidenteCollection.docRef(db, {}, id),
              etiquetaIncidenteCollection.parse({
                pedidoId,
                incidenteId,
                intFreteId,
                versao,
                servico,
                preco: teto,
                operacao,
              }),
            );
            tx.update(atual.ref, { 'resolucao.frete': frete, ultimaModificacao: nowMicros() });
            ancoraTentada = true;
          });
        },
        () => pago || ancoraTentada,
      );
    } else {
      exigir(alvo.id, 'Compra sem etiqueta.');
      order = await api.getOrder(alvo.id);
      aceitarOrdem(order, alvo.id);
    }
    const id = order.id;
    const pago = async (etapa: 'checkout' | 'generate') => {
      await db.runTransaction(async (tx) => {
        await posse(tx);
        const a = await lerAlvo(db, req, tx);
        validarVinculo(a.frete, id, intFreteId);
        exigir(
          a.frete?.operacaoIncidente === operacao &&
            a.frete.ehReverso === (operacao !== 'reenvio') &&
            operacoesFreteIncidente(a.inc).includes(operacao),
          'Direção alterada durante a compra.',
        );
        if (etapa === 'checkout') {
          const ctx = await preparar(
            db,
            { acao: 'preparar', pedidoId, incidenteId, intFreteId, operacao },
            tx,
            id,
          );
          validarCarrinho(order, { servico, preco: teto }, ctx);
          exigir(
            ctx.resumo.versao === versao,
            'Dados alterados. Confira o carrinho no Melhor Envio.',
          );
        }
      });
      exigir(Date.now() < janela, 'Prazo da compra esgotado. Consulte antes de retomar.');
      try {
        await api[etapa]([id]);
      } catch (err) {
        if (ehDesfechoPagoIncerto(err, etapa)) incerto = true;
        throw err;
      }
    };
    if (!order.paid_at && !order.generated_at) {
      await pago('checkout');
    }
    if (!order.generated_at) await pago('generate');
    const { updateTime } = await lerAlvo(db, req);
    const final = await api.getOrder(id);
    exigir(final.id === id, 'Identificador divergente após pagamento.', 412);
    return await sincronizar(db, req, intFreteId, final, updateTime, posse);
  } finally {
    if (!incerto)
      await db.runTransaction(async (tx) => {
        if ((await tx.get(claim)).get('dono') === dono) tx.delete(claim);
      });
  }
}

export async function operarFreteIncidente(
  db: Firestore,
  req: PedidoFreteIncidente,
  uid: string,
  inicio: number,
): Promise<ResultadoFreteIncidente> {
  if (req.acao === 'comprar' || req.acao === 'retomar') return comprar(db, req, uid, inicio);
  if (req.acao === 'preparar' || req.acao === 'cotar') {
    const ctx = await preparar(db, req);
    if (req.acao === 'preparar') return { tipo: 'preparo', resumo: ctx.resumo };
    const { api } = await loadMelhorEnvioContext(db, req.intFreteId);
    return { tipo: 'cotacao', opcoes: await cotar(api, ctx, req) };
  }
  const { frete, updateTime } = await lerAlvo(db, req);
  const id = frete?.printLabelId;
  const intFreteId = intFreteIdFromOuterRef(frete?.integracaoFreteOuterRef ?? null);
  exigir(
    id &&
      !id.includes('/') &&
      intFreteId &&
      (frete.externalOptionIntegracao == null ||
        frete.externalOptionIntegracao === INTEGRACAO_FRETE.melhorEnvios),
    'Frete Melhor Envio não encontrado.',
    404,
  );
  const { api } = await loadMelhorEnvioContext(db, intFreteId);
  if (req.acao === 'consultar') {
    const order = await api.getOrder(id);
    exigir(order.id === id, 'Identificador de consulta divergente.');
    return sincronizar(db, req, intFreteId, order, updateTime);
  }
  if (req.acao === 'imprimir' && frete.operacaoIncidente === 'codigo')
    throw new FreteIncidenteError('Use o código e imprima apenas a declaração.', 400);
  const doc = req.acao === 'dace' ? await api.dace(id) : await api.print([id]);
  return { tipo: 'documento', url: doc.url };
}
