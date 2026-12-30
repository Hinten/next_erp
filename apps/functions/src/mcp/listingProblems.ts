import type { DocumentSnapshot, Firestore, Query } from 'firebase-admin/firestore';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { problemaAnuncioCollection } from '@delfrance/data/admin/collections';
import {
  canalProblemaAnuncioSchema,
  efeitoProblemaAnuncioSchema,
  SITUACAO_PROBLEMA_ANUNCIO,
  situacaoProblemaAnuncioSchema,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import { catalogId, catalogTool } from './catalogBase';
import { McpError, type Tool } from './types';

/** Rows one call reads at most; past it the newest ones are kept, with a warning. */
export const MAX_LINHAS_LIDAS = 5000;
const MAX_CODIGOS = 20;

const schema = z.strictObject({
  canal: canalProblemaAnuncioSchema.optional(),
  integracaoId: catalogId.optional(),
  efeito: efeitoProblemaAnuncioSchema.optional(),
  codigo: z.string().trim().min(1).max(200).optional(),
  situacao: situacaoProblemaAnuncioSchema.default(SITUACAO_PROBLEMA_ANUNCIO.aberto),
  produtoId: catalogId.optional(),
  limite: z.number().int().min(1).max(50).default(20),
  cursor: z.string().max(3000).optional(),
});
type Input = z.output<typeof schema>;

/**
 * One condition goes to the server, always on a declared index; `matches` applies
 * the rest. The open rows are few, and reading them gives the totals too.
 */
function candidates(db: Firestore, r: Input): Query {
  const base = problemaAnuncioCollection.ref(db, {});
  if (r.produtoId) return base.where('produtoId', '==', r.produtoId);
  const open = base.where('situacao', '==', r.situacao);
  const narrowed = r.integracaoId
    ? open.where('contaId', '==', r.integracaoId)
    : r.efeito
      ? open.where('efeito', '==', r.efeito)
      : r.canal
        ? open.where('canal', '==', r.canal)
        : open;
  return narrowed.orderBy('detectadoEm', 'desc');
}

function matches(row: ProblemaAnuncio, r: Input): boolean {
  return (
    row.situacao === r.situacao &&
    (!r.canal || row.canal === r.canal) &&
    (!r.integracaoId || row.contaId === r.integracaoId) &&
    (!r.efeito || row.efeito === r.efeito) &&
    (!r.codigo || row.codigos.includes(r.codigo))
  );
}

type Row = { id: string; data: ProblemaAnuncio };

/** Newest first; the id breaks ties, which the first fill creates by the hundred. */
const newestFirst = (a: Row, b: Row) =>
  b.data.detectadoEm - a.data.detectadoEm || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const cursorOf = ({ id, data }: Row) => String(data.detectadoEm) + '|' + id;

/** The place after the last row shown, valid even when that row has left the list. */
function afterCursor(rows: Row[], cursor: string | undefined): Row[] {
  if (cursor === undefined) return rows;
  const [, at, id] = /^(\d{1,16})\|(.+)$/.exec(cursor) ?? [];
  if (at === undefined || id === undefined)
    throw new McpError('Cursor inválido. Use o valor de proxima da resposta anterior.');
  const last = { id, data: { detectadoEm: Number(at) } } as Row;
  return rows.filter((row) => newestFirst(last, row) < 0);
}

/** Most frequent first. */
function ranking(values: readonly string[]): [value: string, total: number][] {
  const totals = new Map<string, number>();
  for (const value of values) totals.set(value, (totals.get(value) ?? 0) + 1);
  return [...totals].sort(([, a], [, b]) => b - a);
}

/** Only for our own enums: an object lists numeric keys first, whatever their total. */
const count = (values: readonly string[]) => Object.fromEntries(ranking(values));

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

function view({ data }: Row) {
  return {
    canal: data.canal,
    integracaoId: data.contaId,
    anuncioId: data.anuncioId,
    linkDocId: data.linkDocId,
    produtoId: data.produtoId,
    nome: data.produtoNome,
    sku: data.sku,
    efeito: data.efeito,
    codigos: data.codigos,
    motivoLido: data.motivoLido,
    motivos: data.problemas.map((p) => ({ ...p, prazo: iso(p.prazo) })),
    emAnalise: data.emAnalise,
    prazo: iso(data.prazo),
    detectadoEm: iso(data.detectadoEm),
    ...(data.resolvidoEm === null ? {} : { resolvidoEm: iso(data.resolvidoEm) }),
    ...(data.ignorado ? { ignoradoPorque: data.ignorado.motivo } : {}),
  };
}

async function list(db: Firestore, r: Input) {
  const { docs } = await candidates(db, r)
    .limit(MAX_LINHAS_LIDAS + 1)
    .get();
  const parcial = docs.length > MAX_LINHAS_LIDAS;
  const rows = docs
    .slice(0, MAX_LINHAS_LIDAS)
    .map((d: DocumentSnapshot) => ({
      id: d.id,
      data: problemaAnuncioCollection.parseRead(d.data(), 'problemasAnuncio/' + d.id),
    }))
    .filter(({ data }) => matches(data, r))
    .sort(newestFirst);
  const remaining = afterCursor(rows, r.cursor);
  const page = remaining.slice(0, r.limite);
  const codigos = ranking(rows.flatMap(({ data }) => data.codigos));
  return {
    preview: {
      situacao: r.situacao,
      total: rows.length,
      porEfeito: count(rows.map(({ data }) => data.efeito)),
      porCanal: count(rows.map(({ data }) => data.canal)),
      // A list: Amazon codes are numbers, which an object would put first.
      porCodigo: codigos.slice(0, MAX_CODIGOS).map(([codigo, total]) => ({ codigo, total })),
      problemas: page.map(view),
      proxima: remaining.length > page.length ? cursorOf(page.at(-1)!) : null,
    },
    links: ['/produtos/problemas'],
    warnings: [
      ...(parcial
        ? [
            'Há mais de ' +
              String(MAX_LINHAS_LIDAS) +
              ' problemas: os totais e a lista consideram só os mais recentes. Use mais filtros.',
          ]
        : []),
      ...(codigos.length > MAX_CODIGOS
        ? [
            'porCodigo mostra só os ' +
              String(MAX_CODIGOS) +
              ' códigos mais frequentes, de ' +
              String(codigos.length) +
              '.',
          ]
        : []),
    ],
  };
}
type Answer = Awaited<ReturnType<typeof list>>;

export const problemTools: Record<string, Tool> = {
  listar_problemas_anuncios: {
    ...catalogTool(
      'Liste os problemas que os marketplaces apontam nos anúncios (parado, com menos exposição, removido, com erro), de todos os produtos, com motivo, correção e totais. Filtre por canal, conta, efeito, código ou produto. Só consulta: a correção é feita com as ferramentas propor_*.',
      schema,
      'read',
      // Authorized a second time by now, as for every `prepare`.
      async (ctx) => ctx.remote as Answer,
    ),
    accountPermissions: PERM.integracao.read,
    // Outside the transaction: it would lock thousands of rows the channel triggers write.
    prepare: ({ db }, input): Promise<Answer> => list(db, schema.parse(input)),
  },
};
