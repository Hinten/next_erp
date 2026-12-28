import type { Firestore } from 'firebase-admin/firestore';
import * as pipelines from '@google-cloud/firestore/pipelines';
import { z } from 'zod';
import { PERMISSOES_RELATORIO_MAIS_VENDIDOS } from '@delfrance/auth';
import { dataCivilNoFuso, somarDiasCivis } from '@delfrance/core/datetime';
import { createReadCache, READ_CACHE_TTL } from '@delfrance/data/admin/cache';
import { categoriaCollection, integracaoCollection } from '@delfrance/data/admin/collections';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { loadTopProductsReport, readProdutoFields } from '@delfrance/data/admin/relatorios';
import {
  FUSO_FISCAL,
  idFromRefOrNull,
  lastDaysDates,
  normalizarNomeBusca,
  salesPeriods,
  type OrderReportFilters,
  type ReportDates,
  type TopProductsDiagnosticKind,
  type TopProductsReport,
  type TopProductsRow,
} from '@delfrance/schemas';
import { consumeBudget, type Principal } from './auth';
import { catalogId, catalogTool } from './catalogBase';
import { CONTA_FIELDS, contaView } from './catalogSearch';
import { McpError, type Tool } from './types';

/** Two years, one of them a leap year, both ends included. */
export const MAX_DIAS = 731;
const MAX_VARIACOES = 20;
/** Four of the parallel reads of `readProdutoFields`. */
const NAME_BATCH = 400;
/** Answers before the 120 s limit of `erpMcp`, which would cut the connection instead. */
export const SCAN_DEADLINE_MS = 100_000;
const DAY_US = 86_400_000_000;

const REGRA =
  'Unidades de pedidos de saída pagos ou finalizados, pela data de criação do pedido. As variações somam no produto pai. Kits contam como seus componentes, pela composição atual do kit.';

const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.');
const schema = z.strictObject({
  ultimosDias: z.number().int().min(1).max(MAX_DIAS).optional(),
  inicio: dia.optional(),
  fim: dia.optional(),
  integracaoIds: z.array(catalogId).max(30).default([]),
  nome: z.string().trim().min(1).max(180).optional(),
  categoriaId: catalogId.optional(),
  compararAnoAnterior: z.boolean().default(false),
  limite: z.number().int().min(1).max(50).default(10),
});
type Input = z.output<typeof schema>;

/** The civil dates asked for, in the fiscal zone. */
export function periodoPedido({ ultimosDias, inicio, fim }: Input, now: number): ReportDates {
  if (inicio === undefined && fim === undefined) return lastDaysDates(ultimosDias ?? 30, now);
  if (ultimosDias !== undefined)
    throw new McpError('Informe ultimosDias ou o par inicio e fim, não os dois.');
  if (inicio === undefined || fim === undefined)
    throw new McpError('Informe inicio e fim juntos, ou use ultimosDias.');
  const limite = somarDiasCivis(inicio, MAX_DIAS - 1);
  if (!limite || !somarDiasCivis(fim, 0) || inicio > fim)
    throw new McpError(
      'Período inválido: confira se as datas existem e se inicio não passa de fim.',
    );
  if (fim > limite)
    throw new McpError('O período máximo é de ' + String(MAX_DIAS) + ' dias (dois anos).');
  // A period still to come would be compared with complete days of last year.
  const hoje = dataCivilNoFuso(now, FUSO_FISCAL);
  if (fim > hoje)
    throw new McpError('O período não pode passar de hoje (' + hoje + '). Use essa data em fim.');
  return { start: inicio, end: fim };
}

function requireReport(bits: bigint) {
  if ((bits & PERMISSOES_RELATORIO_MAIS_VENDIDOS) !== PERMISSOES_RELATORIO_MAIS_VENDIDOS)
    throw new McpError(
      'Seu usuário do ERP não tem acesso ao relatório de produtos mais vendidos. Peça leitura de relatório de vendas, pedidos, produtos e integrações, e conecte o agente de novo.',
    );
}

interface Ranking {
  report: TopProductsReport;
  geradoEm: number;
}
/** Quantities by product ID only. Permissions are checked before every read of it. */
const rankings = createReadCache<readonly (string | number)[], Ranking>({
  name: 'mcp:mais-vendidos',
  ttlMs: READ_CACHE_TTL.config,
  maxEntries: 8,
});

/** 5 units for each started 90 days: the cost of a scan grows with its orders. */
const scanCost = ({ startUs, endExclusiveUs }: OrderReportFilters) =>
  5 * Math.ceil((endExclusiveUs - startUs) / DAY_US / 90);

const consultaGrande = (cause?: unknown) =>
  new McpError('A consulta ficou grande demais. Use um período menor ou menos contas.', { cause });

/**
 * The rankings of all `periods`, scanned in parallel. Only a scan is charged, so a
 * cached answer costs the call alone, and all of them are charged at once before
 * the first one starts: a refused comparison must not leave half of it running.
 */
async function loadRankings(db: Firestore, actor: Principal, periods: OrderReportFilters[]) {
  let cost = 0;
  // The cache starts a missing loader synchronously, so by the time this runs every
  // uncached period has added its cost.
  const charge = Promise.resolve().then(() => (cost ? consumeBudget(db, actor, cost) : undefined));
  const loads = Promise.all(
    periods.map((filters) =>
      rankings.get([filters.startUs, filters.endExclusiveUs, ...filters.accountIds], async () => {
        cost += scanCost(filters);
        await charge;
        try {
          return {
            report: await loadTopProductsReport(db, pipelines, filters),
            geradoEm: Date.now(),
          };
        } catch (err) {
          // DEADLINE_EXCEEDED or RESOURCE_EXHAUSTED: the period holds too many orders.
          if (isGrpcStatusError(err) && (err.code === 4 || err.code === 8))
            throw consultaGrande(err);
          throw err;
        }
      }),
    ),
  );
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(consultaGrande()), SCAN_DEADLINE_MS);
  });
  try {
    return await Promise.race([loads, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function contas(db: Firestore, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const snapshots = await db.getAll(...ids.map((id) => integracaoCollection.docRef(db, {}, id)), {
    fieldMask: [...CONTA_FIELDS],
  });
  const missing = snapshots.filter((s) => !s.exists).map((s) => s.id);
  if (missing.length)
    throw new McpError(
      'Conta não encontrada: ' +
        missing.join(', ') +
        '. Consulte os IDs em opcoes_catalogo com tipo contas.',
    );
  return snapshots.map((s) => contaView(s.id, s.data()));
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
/** Drops the noise of adding fractional quantities, never a digit the ERP shows. */
const unidades = (value: number) => Number(value.toFixed(6));

type Ranked = { posicao: number; row: TopProductsRow };
/**
 * Walks the whole ranking in order, so a filter never hides a better seller, and
 * stops one match past `limite`.
 */
async function select(
  db: Firestore,
  rows: readonly TopProductsRow[],
  { nome, categoriaId, limite }: Input,
): Promise<{ chosen: Ranked[]; truncado: boolean }> {
  const ranked = rows.map((row, index) => ({ posicao: index + 1, row }));
  if (!nome && !categoriaId)
    return { chosen: ranked.slice(0, limite), truncado: rows.length > limite };
  const words = normalizarNomeBusca(nome).split(' ').filter(Boolean);
  const matches: Ranked[] = [];
  for (let at = 0; at < ranked.length && matches.length <= limite; at += NAME_BATCH) {
    const batch = ranked.slice(at, at + NAME_BATCH);
    const products = await readProdutoFields(
      db,
      batch.map(({ row }) => row.produtoId),
      ['nome', 'categoriaProdutoOuterRef'],
    );
    for (const item of batch) {
      const product = products.get(item.row.produtoId);
      const name = normalizarNomeBusca(product?.nome);
      if (
        product &&
        words.every((word) => name.includes(word)) &&
        (!categoriaId || idFromRefOrNull(product.categoriaProdutoOuterRef) === categoriaId)
      )
        matches.push(item);
    }
  }
  return { chosen: matches.slice(0, limite), truncado: matches.length > limite };
}

const AVISOS: Record<TopProductsDiagnosticKind, string> = {
  'missing-product': 'Produtos excluídos do cadastro, mantidos pelo ID',
  'unlinked-items': 'Itens de pedido sem produto vinculado, fora do ranking',
  'invalid-quantity': 'Itens com quantidade ou estrutura inválida, fora do ranking',
  'invalid-product': 'Produtos com cadastro inválido, contados em parte ou fora do ranking',
  'invalid-kit': 'Kits sem composição válida, contados em parte ou fora do ranking',
  'nested-kit': 'Kits dentro de kits, componente fora do ranking',
};
function avisos({ diagnostics }: TopProductsReport, prefix = '') {
  const groups = new Map<
    TopProductsDiagnosticKind,
    { ids: string[]; count: number; units: number }
  >();
  for (const { kind, produtoId, quantidade } of diagnostics) {
    const group = groups.get(kind) ?? { ids: [], count: 0, units: 0 };
    group.count += 1;
    group.units += quantidade;
    if (produtoId !== null && !group.ids.includes(produtoId)) group.ids.push(produtoId);
    groups.set(kind, group);
  }
  return [...groups].map(([kind, { ids, count, units }]) => {
    // For a rejected line, the report knows how many units of the product were
    // valid, not how many were lost: do not present that number as the loss.
    const amount = kind === 'invalid-quantity' ? '' : ', ' + String(unidades(units)) + ' unidades';
    const examples = ids.length ? '. Exemplos (IDs): ' + ids.slice(0, 5).join(', ') : '';
    return prefix + AVISOS[kind] + ': ' + String(count) + ' ocorrências' + amount + examples + '.';
  });
}

async function rank(db: Firestore, actor: Principal, input: Input, now: number) {
  const dates = periodoPedido(input, now);
  const accounts = [...new Set(input.integracaoIds)].sort();
  const periods = salesPeriods({
    ...dates,
    mode: input.compararAnoAnterior ? 'comparar' : 'periodo',
    accounts,
  });
  if (!periods) throw new McpError('Período inválido.');
  // Refuse unknown IDs before any order is read: a typo must not read as "no sales".
  const [selected, category] = await Promise.all([
    contas(db, accounts),
    input.categoriaId ? categoriaCollection.docRef(db, {}, input.categoriaId).get() : null,
  ]);
  if (category && !category.exists)
    throw new McpError(
      'Categoria não encontrada. Consulte os IDs em opcoes_catalogo com tipo categorias.',
    );
  const [current, previous] = await loadRankings(db, actor, [
    periods.primary,
    ...(periods.comparison ? [periods.comparison] : []),
  ]);
  const { report } = current!;
  const { chosen, truncado } = await select(db, report.rows, input);
  const labels = await readProdutoFields(
    db,
    chosen.flatMap(({ row }) => [
      row.produtoId,
      ...row.variations.slice(0, MAX_VARIACOES).map((item) => item.produtoId),
    ]),
    ['nome', 'sku'],
  );
  const describe = (produtoId: string) => {
    const product = labels.get(produtoId);
    return {
      produtoId,
      nome: text(product?.nome),
      sku: text(product?.sku),
      ...(product ? {} : { excluidoDoCadastro: true }),
    };
  };
  const before = new Map(previous?.report.rows.map((row) => [row.produtoId, row.quantidade]));
  const compare = (now: number, then: number) => ({
    unidadesAnoAnterior: unidades(then),
    variacaoPercentual: then === 0 ? null : Number((((now - then) / then) * 100).toFixed(1)),
  });
  const parcial = periods.primaryDates.end === dataCivilNoFuso(now, FUSO_FISCAL);
  return {
    preview: {
      periodo: {
        inicio: periods.primaryDates.start,
        fim: periods.primaryDates.end,
        fuso: FUSO_FISCAL,
        parcial,
      },
      ...(periods.comparisonDates
        ? {
            periodoAnterior: {
              inicio: periods.comparisonDates.start,
              fim: periods.comparisonDates.end,
            },
          }
        : {}),
      todasAsContas: accounts.length === 0,
      contas: selected,
      geradoEm: new Date(current!.geradoEm).toISOString(),
      totalUnidades: unidades(report.totalQuantidade),
      totalProdutos: report.rows.length,
      ...(previous ? { totalAnoAnterior: unidades(previous.report.totalQuantidade) } : {}),
      produtos: chosen.map(({ posicao, row }) => {
        const own = row.variations.length === 1 && row.variations[0]!.produtoId === row.produtoId;
        return {
          posicao,
          ...describe(row.produtoId),
          unidades: unidades(row.quantidade),
          ...(previous ? compare(row.quantidade, before.get(row.produtoId) ?? 0) : {}),
          variacoes: own
            ? []
            : row.variations.slice(0, MAX_VARIACOES).map((item) => ({
                ...describe(item.produtoId),
                unidades: unidades(item.quantidade),
              })),
          ...(row.variations.length > MAX_VARIACOES
            ? { variacoesOmitidas: row.variations.length - MAX_VARIACOES }
            : {}),
        };
      }),
      truncado,
      regra: REGRA,
    },
    warnings: [
      ...(parcial
        ? [
            'O período inclui hoje, que ainda não terminou' +
              (previous ? ': a comparação usa o mesmo dia completo do ano anterior.' : '.'),
          ]
        : []),
      ...avisos(report),
      ...(previous ? avisos(previous.report, 'Ano anterior: ') : []),
    ],
  };
}
type Answer = Awaited<ReturnType<typeof rank>>;

export const listarMaisVendidos: Tool = {
  ...catalogTool(
    'Liste os produtos mais vendidos de um período, em unidades, com a mesma regra do relatório do ERP. Filtre por conta, nome ou categoria e compare com o ano anterior. Não informa faturamento, pedidos nem clientes.',
    schema,
    'read',
    async (ctx) => {
      // Authorized a second time by now: nothing leaves if the access was revoked mid-scan.
      requireReport(ctx.bits);
      return ctx.remote as Answer;
    },
  ),
  async prepare({ db, actor, bits }, input): Promise<Answer> {
    requireReport(bits);
    return rank(db, actor, schema.parse(input), Date.now());
  },
};
