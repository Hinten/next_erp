import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { ZodError } from 'zod';
import { PERMISSOES_IMPORTAR_TIKTOK, hasPerm } from '@delfrance/auth';
import { millisToMicros } from '@delfrance/core/datetime';
import { normalizeDocumento, validateCNPJ, validateCPF } from '@delfrance/core/documents';
import { normalizeTelefoneInternacional } from '@delfrance/core/phone';
import { centavosDeReais } from '@delfrance/core/money';
import {
  CodigoMunicipioNaoResolvidoError,
  isAlreadyExists,
  isTransientGrpcError,
  resolveCodigoMunicipio,
} from '@delfrance/data/admin';
import { findOrCreateCliente } from '@delfrance/data/admin/clientes';
import {
  depositoCollection,
  filialCollection,
  intFreteCollection,
  integracaoCollection,
  operacaoCollection,
  pagamentoCollection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import { ensureEndereco } from '@delfrance/data/admin/enderecos';
import {
  resolverProdutoPorSkuExato,
  type ResolvedProdutoPorSku,
} from '@delfrance/data/admin/produtos';
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  IND_INTERMED_OPERACAO,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  MARKETPLACE_PEDIDO_TIPO,
  MAX_TIKTOK_CSV_BYTES,
  MODALIDADE_FRETE,
  STATUS_PAGAMENTO,
  TIKTOK_IMPORT_TIMEOUT_MS,
  TIPO_CLIENTE,
  buildEnderecoForcado,
  derivePedidoFreteTotals,
  itemDoPedidoSchema,
  pedidoSchema,
  parseRef,
  tiktokImportInputSchema,
  toOuterRef,
  type ItemDoPedido,
  type Pedido,
  type TikTokImportOrderResult,
  type TikTokImportResult,
} from '@delfrance/schemas';
import { getDb } from '../lib/admin';
import {
  CsvTikTokInvalido,
  PedidoTikTokInvalido,
  agruparCsvTikTok,
  lerPedidoTikTok,
  prazoDespachoTikTok,
} from './csv';
import { syncIntFreteTikTok } from './intFrete';

const MAX_PEDIDOS = 200;
const PEDIDOS_EM_PARALELO = 5;

function idDaConfiguracao(valor: string | null, colecao: string, campo: string): string {
  const ref = valor && parseRef(valor);
  if (!ref || ref.collection !== colecao || !ref.id) {
    throw new HttpsError('failed-precondition', 'Configure ' + campo + ' na conta TikTok Shop.');
  }
  return ref.id;
}

async function carregarConta(db: Firestore, integracaoId: string) {
  const ref = integracaoCollection.docRef(db, {}, integracaoId);
  const snap = await ref.get();
  const conta = snap.data();
  if (!conta?.ativo || conta.tipo !== INTEGRACAO_TIPO.tiktok || !snap.updateTime) {
    throw new HttpsError('failed-precondition', 'Selecione uma conta TikTok Shop ativa.');
  }
  const filialId = idDaConfiguracao(conta.filialIntegracaoPedidoOuterRef, 'filiais', 'a filial');
  const operacaoId = idDaConfiguracao(conta.operacaoOuterRef, 'operacao', 'a operação fiscal');
  const depositoId = idDaConfiguracao(conta.depositoOuterRef, 'depositos', 'o depósito');
  const [filial, operacao, deposito] = await db.getAll(
    filialCollection.docRef(db, {}, filialId),
    operacaoCollection.docRef(db, {}, operacaoId),
    depositoCollection.docRef(db, {}, depositoId),
  );
  if (!filial?.exists || !operacao?.exists || !deposito?.exists) {
    throw new HttpsError(
      'failed-precondition',
      'Confira a filial, a operação fiscal e o depósito da conta.',
    );
  }
  if (
    operacao.data()?.indIntermed === IND_INTERMED_OPERACAO.plataformaTerceiros &&
    (!validateCNPJ(conta.cpf_cnpj ?? '') || (conta.idCadIntTran?.trim().length ?? 0) < 2)
  ) {
    throw new HttpsError(
      'failed-precondition',
      'Configure o CNPJ e o identificador do intermediador.',
    );
  }
  const { intFreteId } = await syncIntFreteTikTok.reconciliarIntFreteDaConta(db, integracaoId);
  return {
    ref,
    updateTime: snap.updateTime,
    operacaoId,
    integracaoFreteOuterRef: intFreteId
      ? toOuterRef(intFreteCollection.docPath({}, intFreteId))
      : null,
  };
}

type ContaImportacao = Awaited<ReturnType<typeof carregarConta>>;
type PedidoLido = ReturnType<typeof lerPedidoTikTok>;

async function resolverItens(
  pedido: PedidoLido,
  resolverSku: (sku: string) => Promise<ResolvedProdutoPorSku>,
) {
  const itens: Pedido['itens'] = {};
  const skusSemVinculo = new Set<string>();
  for (const [indice, item] of pedido.itens.entries()) {
    const produto = await resolverSku(item.sku);
    if (produto.via === 'ambiguous-sku') {
      throw new PedidoTikTokInvalido('Seller SKU ambíguo: ' + item.sku);
    }
    if (produto.produtoId === null) {
      skusSemVinculo.add(item.sku);
    }
    const linha: Pick<
      ItemDoPedido,
      | 'produtoUid'
      | 'sku'
      | 'mktplaceId'
      | 'nomeDeVenda'
      | 'quantidade'
      | 'precoDeVenda'
      | 'descontoUnitario'
      | 'ordem'
      | 'ensureUniqueId'
      | 'timestamp'
    > = {
      produtoUid: produto.produtoId,
      sku: item.sku,
      mktplaceId: item.skuTikTok || null,
      nomeDeVenda: item.nome,
      quantidade: item.quantidade,
      precoDeVenda: item.bruto / (100 * item.quantidade),
      descontoUnitario: (item.bruto - item.liquido) / (100 * item.quantidade),
      ordem: indice + 1,
      ensureUniqueId: String(indice + 1),
      timestamp: pedido.criadoEm,
    };
    (itens[produto.produtoId ?? 'NONE'] ??= []).push(itemDoPedidoSchema.parse(linha));
  }
  return { itens, skusSemVinculo: [...skusSemVinculo] };
}

async function resolverComprador(db: Firestore, pedido: PedidoLido, nowMs: number) {
  const cpf = normalizeDocumento(pedido.cpf);
  if (!validateCPF(cpf) || !pedido.nomeFiscal || !pedido.destinatario) {
    throw new PedidoTikTokInvalido('Nome fiscal, destinatário ou CPF inválido no CSV.');
  }
  const endereco = buildEnderecoForcado(pedido.endereco);
  if (endereco.kind !== 'ok' || !pedido.endereco.logradouro || !pedido.endereco.cidade) {
    throw new PedidoTikTokInvalido('Endereço de entrega incompleto ou inválido no CSV.');
  }
  const codigoMunicipio = await resolveCodigoMunicipio(db, endereco.fields);
  const telefone = pedido.telefone.includes('*')
    ? null
    : normalizeTelefoneInternacional(pedido.telefone);
  const { clienteId } = await findOrCreateCliente(db, {
    nowMs,
    fields: {
      tipo: TIPO_CLIENTE.pessoaFisica,
      nome: pedido.nomeFiscal,
      cpf_cnpj: cpf,
      idEstrangeiro: null,
      ie: null,
      telefone,
      email: null,
    },
  });
  const fiscal = {
    ...endereco.fields,
    nome: pedido.nomeFiscal,
    codigoMunicipio,
    cpf_cnpj: cpf,
    telefone,
  };
  const fiscalId = await ensureEndereco(db, clienteId, fiscal);
  const entregaId =
    pedido.destinatario === pedido.nomeFiscal
      ? fiscalId
      : await ensureEndereco(db, clienteId, { ...fiscal, nome: pedido.destinatario });
  return {
    cliente: toOuterRef('clientes/' + clienteId),
    fiscal: toOuterRef('clientes/' + clienteId + '/enderecos/' + fiscalId),
    entrega: toOuterRef('clientes/' + clienteId + '/enderecos/' + entregaId),
  };
}

const identidadePedido = pedidoSchema.pick({ marketplace: true, integracaoPedidoOuterRef: true });

function verificarExistente(raw: unknown, integracao: string): boolean {
  if (raw === undefined) return false;
  const pedido = identidadePedido.safeParse(raw);
  if (
    !pedido.success ||
    pedido.data.marketplace?.tipo !== MARKETPLACE_PEDIDO_TIPO.tiktok ||
    pedido.data.integracaoPedidoOuterRef !== integracao
  ) {
    throw new PedidoTikTokInvalido('Este pedido já existe em outra conta.');
  }
  return true;
}

async function importarPedido(
  db: Firestore,
  conta: ContaImportacao,
  orderId: string,
  lerPedido: () => PedidoLido,
  resolverSku: (sku: string) => Promise<ResolvedProdutoPorSku>,
  nowMs: number,
  prazo: number,
): Promise<TikTokImportOrderResult> {
  // TikTok order IDs are globally unique. The channel prefix also isolates the
  // new documents from ERP orders and is the identity for a future API import.
  const pedidoId = 'tiktok-' + orderId;
  const ref = pedidoCollection.docRef(db, {}, pedidoId);
  const integracao = toOuterRef(conta.ref.path);
  const existente = { status: 'existente', orderId, pedidoId } as const;
  if (verificarExistente((await ref.get()).data(), integracao)) return existente;

  const pedido = lerPedido();
  const { itens, skusSemVinculo } = await resolverItens(pedido, resolverSku);
  const totais = derivePedidoFreteTotals({
    itens: Object.values(itens).flat(),
    descontoTotal: 0,
    freteInicial: null,
  });
  if (centavosDeReais(totais.valorCobrado) !== pedido.valorCentavos) {
    throw new PedidoTikTokInvalido('Os subtotais do CSV não fecham no pedido.');
  }
  const comprador = await resolverComprador(db, pedido, nowMs);
  const nowUs = millisToMicros(nowMs);
  const pagamentoRef = pagamentoCollection.docRef(db, { pedidoId }, pedidoId);
  const corpo = pedidoCollection.parse({
    estado: ESTADO_PEDIDO.pago,
    numero: orderId,
    integracaoPedidoOuterRef: integracao,
    operacaoPedidoOuterRef: toOuterRef('operacao/' + conta.operacaoId),
    clientePedidoOuterRef: comprador.cliente,
    enderecoFiscalOuterRef: comprador.fiscal,
    itens,
    itensIds: Object.keys(itens),
    valorCobrado: totais.valorCobrado,
    freteInicial: {
      modalidade: MODALIDADE_FRETE.fob,
      estado: ESTADO_FRETE.aguardandoNFe,
      externalOptionIntegracao: INTEGRACAO_FRETE.tiktok,
      externalOptionId: orderId,
      integracaoFreteOuterRef: conta.integracaoFreteOuterRef,
      enderecoFreteOuterReference: comprador.entrega,
      valorCobrado: 0,
      prazoDespacho: prazo,
      timestamp: pedido.criadoEm,
      ultimaModificacao: nowUs,
      pacotes: pedido.pacotes.map((numero) => ({ numero, fonte: 'csv' })),
    },
    marketplace: { tipo: MARKETPLACE_PEDIDO_TIPO.tiktok, status: 'Aguardando envio' },
    timestamp: pedido.criadoEm,
    ultimaModificacao: nowUs,
  });
  const pagamento = pagamentoCollection.parse({
    id: pedidoId,
    valor: totais.valorCobrado,
    forma_de_pagamento: pedido.forma,
    status_pagamento: STATUS_PAGAMENTO.aprovado,
    descricaoPagamento: pedido.descricaoPagamento,
    vencimento: pedido.pagoEm,
    ultimaModificacao: nowUs,
  });

  let criado: boolean;
  try {
    criado = await db.runTransaction(async (tx) => {
      const atual = await tx.get(ref);
      if (verificarExistente(atual.data(), integracao)) return false;
      const config = await tx.get(conta.ref);
      if (!config.updateTime?.isEqual(conta.updateTime)) {
        throw new PedidoTikTokInvalido(
          'A conta mudou durante a importação. Confira os dados e tente novamente.',
        );
      }
      tx.create(ref, corpo);
      tx.create(pagamentoRef, pagamento);
      return true;
    });
  } catch (err) {
    if (isAlreadyExists(err) && verificarExistente((await ref.get()).data(), integracao)) {
      return existente;
    }
    throw err;
  }
  return criado
    ? {
        status: 'importado',
        orderId,
        pedidoId,
        freteExcluidoCentavos: pedido.freteExcluidoCentavos,
        diferencaExcluidaCentavos: pedido.diferencaExcluidaCentavos,
        skusSemVinculo,
      }
    : existente;
}

export async function importarCsvTikTok(
  db: Firestore,
  integracaoId: string,
  csv: string,
  nowMs: number,
): Promise<TikTokImportResult> {
  const entradas = [...agruparCsvTikTok(csv)];
  if (entradas.length > MAX_PEDIDOS) {
    throw new CsvTikTokInvalido('O CSV deve conter até 200 pedidos.');
  }
  const conta = await carregarConta(db, integracaoId);
  const prazo = prazoDespachoTikTok(nowMs);
  const skus = new Map<string, Promise<ResolvedProdutoPorSku>>();
  function resolverSku(sku: string): Promise<ResolvedProdutoPorSku> {
    const existente = skus.get(sku);
    if (existente) return existente;
    const pendente = resolverProdutoPorSkuExato(db, sku);
    skus.set(sku, pendente);
    return pendente;
  }

  const pedidos: TikTokImportOrderResult[] = [];
  for (let i = 0; i < entradas.length; i += PEDIDOS_EM_PARALELO) {
    const lote = entradas.slice(i, i + PEDIDOS_EM_PARALELO);
    const resultados = await Promise.all(
      lote.map(async ([orderId, linhas]): Promise<TikTokImportOrderResult> => {
        try {
          return await importarPedido(
            db,
            conta,
            orderId,
            () => lerPedidoTikTok(linhas),
            resolverSku,
            nowMs,
            prazo,
          );
        } catch (err) {
          if (err instanceof PedidoTikTokInvalido) {
            return { status: 'rejeitado', orderId, motivo: err.message };
          }
          if (err instanceof CodigoMunicipioNaoResolvidoError) {
            return {
              status: 'rejeitado',
              orderId,
              motivo: 'Não foi possível validar o município do endereço.',
            };
          }
          if (err instanceof ZodError) {
            return {
              status: 'rejeitado',
              orderId,
              motivo: 'Algum dado do pedido não é compatível com o cadastro do ERP.',
            };
          }
          if (isTransientGrpcError(err)) {
            return {
              status: 'rejeitado',
              orderId,
              motivo: 'Falha temporária ao importar. Tente novamente.',
            };
          }
          throw err;
        }
      }),
    );
    pedidos.push(...resultados);
  }
  return { pedidos };
}

export const importarPedidosTikTokCsv = onCall(
  { timeoutSeconds: TIKTOK_IMPORT_TIMEOUT_MS / 1000 - 10 },
  async (request): Promise<TikTokImportResult> => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Usuário não autenticado.');
    const { permissions, su } = request.auth.token;
    if (
      su !== true &&
      !hasPerm(
        typeof permissions === 'string' ? permissions : undefined,
        PERMISSOES_IMPORTAR_TIKTOK,
      )
    ) {
      throw new HttpsError('permission-denied', 'Sem permissão para importar pedidos TikTok Shop.');
    }
    const input = tiktokImportInputSchema.safeParse(request.data);
    if (!input.success || Buffer.byteLength(input.data.csv, 'utf8') > MAX_TIKTOK_CSV_BYTES) {
      throw new HttpsError('invalid-argument', 'Escolha um arquivo CSV de até 1 MB.');
    }
    try {
      return await importarCsvTikTok(getDb(), input.data.integracaoId, input.data.csv, Date.now());
    } catch (err) {
      if (err instanceof CsvTikTokInvalido) throw new HttpsError('invalid-argument', err.message);
      throw err;
    }
  },
);
