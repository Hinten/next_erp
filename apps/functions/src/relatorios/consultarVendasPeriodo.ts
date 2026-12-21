import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import * as p from '@google-cloud/firestore/pipelines';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { hasPerm, PERMISSOES_RELATORIOS_VENDAS } from '@delfrance/auth';
import { dataCivilNoFuso, MICROS_LOWER_BOUND } from '@delfrance/core/datetime';
import { centavosDeReais } from '@delfrance/core/money';
import {
  ESTADO_PEDIDO,
  FIN_NFE_OPERACAO,
  FUSO_FISCAL,
  TIPO_NFE,
  integracaoTipoSchema,
  janelasVendas,
  limitesTimestampPedido,
  naoDocId,
  toOuterRefOrNull,
  vendasPeriodoConsultaSchema,
  vendasPeriodoRespostaSchema,
  type JanelaVendas,
  type LinhaVendas,
  type VendasPeriodo,
} from '@delfrance/schemas';
import { getDb } from '../lib/admin';

export function buildVendasPeriodoPipeline(db: Firestore, janela: JanelaVendas) {
  const { inicioUs, fimUs, inicioMs, fimMs } = limitesTimestampPedido(
    janela.inicioUs,
    janela.fimExclusivoUs,
  );
  const ts = p.field('timestamp');
  const instante = p.conditional(
    ts.greaterThanOrEqual(MICROS_LOWER_BOUND),
    ts.unixMicrosToTimestamp(),
    ts.unixMillisToTimestamp(),
  );
  const saida = p.field('ehSaida').ifAbsent(true);
  const valor = p.field('valorCobrado').ifAbsent(false).ifNull(false);
  const valido = p.and(
    valor.isType('number'),
    valor.greaterThanOrEqual(0),
    valor.lessThanOrEqual(Number.MAX_SAFE_INTEGER / 100),
  );
  return db
    .pipeline()
    .collection('pedidos')
    .where(
      p.and(
        p.or(
          p.and(ts.greaterThanOrEqual(inicioUs), ts.lessThan(fimUs)),
          p.and(ts.greaterThanOrEqual(inicioMs), ts.lessThan(fimMs)),
        ),
        p.equalAny(p.field('estado'), [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado]),
        p.equalAny(saida, [true, false]),
      ),
    )
    .sort(p.descending(ts))
    .aggregate({
      groups: [
        instante.timestampTruncate('day', FUSO_FISCAL).timestampToUnixMillis().as('diaMs'),
        p.field('integracaoPedidoOuterRef').ifAbsent(null).as('conta'),
        saida.as('saida'),
        p
          .conditional(
            saida.equal(false),
            p.field('operacaoPedidoOuterRef').ifAbsent(null),
            p.constant(null),
          )
          .as('operacao'),
      ],
      accumulators: [
        p.sum(p.conditional(valido, valor.round(2), p.constant(0))).as('reais'),
        p.countAll().as('quantidade'),
        p.sum(p.conditional(valido, p.constant(0), p.constant(1))).as('invalidos'),
      ],
    });
}

function refId(raw: unknown, collection: string) {
  const path = toOuterRefOrNull(raw)?.split('/');
  return path?.length === 3 && path[1] === collection && !naoDocId(path[2]) ? path[2]! : null;
}

const grupo = z.object({
  diaMs: z.int(),
  saida: z.boolean(),
  reais: z.number().nonnegative(),
  conta: z.unknown().transform((raw) => refId(raw, 'integracao')),
  operacao: z.unknown().transform((raw) => refId(raw, 'operacao')),
  quantidade: z.int().positive(),
  invalidos: z.int().nonnegative(),
});

async function lerReferencias(
  db: Firestore,
  collection: string,
  ids: Set<string>,
  fieldMask: string[],
) {
  const docs = new Map<string, Record<string, unknown>>();
  const refs = Array.from(ids, (id) => db.doc(collection + '/' + id));
  for (let i = 0; i < refs.length; i += 100) {
    const lote = await db.getAll(...refs.slice(i, i + 100), { fieldMask });
    for (const snap of lote) {
      const data = snap.data();
      if (data) docs.set(snap.id, data);
    }
  }
  return docs;
}

const contaSchema = z.object({
  nome: z.string().min(1),
  tipo: integracaoTipoSchema,
  ativo: z.boolean().default(true),
  cor: z.int().nullable().catch(null),
});

export async function carregarVendasPeriodo(
  db: Firestore,
  periodos: NonNullable<ReturnType<typeof janelasVendas>>,
  geradoEm: number,
  incluirCores = false,
) {
  const grupos = (
    await Promise.all(
      [periodos.atual, periodos.anterior].map(async (janela, i) => {
        if (!janela || janela.inicioUs === janela.fimExclusivoUs) return [];
        const snap = await buildVendasPeriodoPipeline(db, janela).execute();
        return snap.results.map((row) => ({ ...grupo.parse(row.data()), anterior: i === 1 }));
      }),
    )
  ).flat();
  const ids = new Set<string>();
  const operacoes = new Set<string>();
  for (const g of grupos) {
    if (g.conta) ids.add(g.conta);
    if (!g.saida && g.operacao) operacoes.add(g.operacao);
  }
  const [canais, ops] = await Promise.all([
    lerReferencias(db, 'integracao', ids, [
      'nome',
      'tipo',
      'ativo',
      ...(incluirCores ? ['cor'] : []),
    ]),
    lerReferencias(db, 'operacao', operacoes, ['tipo', 'finNFe']),
  ]);
  const contas = new Map<string, VendasPeriodo['contas'][number]>();
  const linhas = new Map<string, LinhaVendas>();
  let valoresInvalidos = 0;
  let operacoesNaoResolvidas = 0;
  for (const g of grupos) {
    if (!g.saida) {
      const op = g.operacao ? ops.get(g.operacao) : undefined;
      if (!op) operacoesNaoResolvidas += g.quantidade;
      if (op?.tipo !== TIPO_NFE.entrada || op.finNFe !== FIN_NFE_OPERACAO.devolucao) continue;
    }
    valoresInvalidos += g.invalidos;
    const canal = g.conta ? contaSchema.safeParse(canais.get(g.conta)) : null;
    const conta = canal?.success ? g.conta : null;
    if (conta && canal?.success) {
      const { nome, tipo, ativo, cor } = canal.data;
      // Older web clients strictly validate the account keys.
      contas.set(conta, { id: conta, nome, tipo, ativa: ativo, ...(incluirCores ? { cor } : {}) });
    }
    const dia = dataCivilNoFuso(g.diaMs, FUSO_FISCAL);
    const key = JSON.stringify([g.anterior, dia, conta]);
    const linha = linhas.get(key) ?? {
      anterior: g.anterior,
      dia,
      conta,
      bruto: 0,
      devolucoes: 0,
      pedidos: 0,
    };
    if (g.saida) {
      linha.bruto += centavosDeReais(g.reais);
      linha.pedidos += g.quantidade;
    } else {
      linha.devolucoes += centavosDeReais(g.reais);
    }
    linhas.set(key, linha);
  }
  return vendasPeriodoRespostaSchema.parse({
    geradoEm,
    contas: [...contas.values()],
    linhas: [...linhas.values()],
    valoresInvalidos,
    operacoesNaoResolvidas,
  });
}

export async function consultarVendasPeriodoHandler(request: CallableRequest<unknown>) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Usuário não autenticado.');
  const { permissions, su } = request.auth.token;
  if (
    su !== true &&
    !hasPerm(
      typeof permissions === 'string' ? permissions : undefined,
      PERMISSOES_RELATORIOS_VENDAS,
    )
  ) {
    throw new HttpsError(
      'permission-denied',
      'Sem permissão para consultar o relatório de vendas.',
    );
  }
  const agora = Date.now();
  const input = vendasPeriodoConsultaSchema.safeParse(request.data);
  const periodos = input.success && janelasVendas(input.data, agora);
  if (!periodos) throw new HttpsError('invalid-argument', 'Informe um período válido até hoje.');
  return carregarVendasPeriodo(getDb(), periodos, agora, input.data.incluirCores === true);
}

export const consultarVendasPeriodo = onCall(consultarVendasPeriodoHandler);
