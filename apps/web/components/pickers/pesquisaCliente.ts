import type { Firestore } from 'firebase/firestore';
import { execute } from 'firebase/firestore/pipelines';
import { buildPipeline, isPipelineSupported, type PipelineFieldFilter } from '@delfrance/data';
import { normalizarTelefoneBusca, normalizeDocumento, type Cliente } from '@delfrance/schemas';
import { filtrosBuscaCliente } from '@/lib/clientes/busca';
import { documentoCliente, formasDocumento } from '@/lib/clientes/documento';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { lookupByValue, type LookupCondition } from '@/lib/data/lookupByValue';
import { clientePhoneSearchShapes } from './clientePhoneSearch';

/**
 * The cliente pickers' typed search: ONE index seek per term class, never a
 * regex scan.
 *
 * ⚠️ Why — Firestore Enterprise bills data scanned. The pickers used to send
 * `regex_contains` over nome, cpf_cnpj, idEstrangeiro, email and telefone, ORed,
 * sorted by recency, limit 5. No index can serve a regex, so every debounced
 * keystroke walked `clientes` until 5 rows matched: in production, week of
 * 2026-12-14, 99 searches scanned ~79k clientes each, 8.1M read units, the
 * largest single query of the week.
 *
 * Each class searches only the field(s) it can name, through a declared index:
 *
 * | Term | Lookup | Index |
 * |---|---|---|
 * | valid CPF/CNPJ | `cpf_cnpj in [digits, punctuated]` | `cpf_cnpj` |
 * | contains `@` | `email in [typed, lowercase]` + lowercase prefix | `email` |
 * | phone-shaped, 3+ digits | `telefoneBuscaTermos` contains + `cpf_cnpj` prefix; a full phone also `telefone in` + `telefonesAdicionais` contains-any | `telefoneBuscaTermos, ultimaModificacao desc`, `cpf_cnpj`, `telefone`, `telefonesAdicionais` |
 * | anything else | `idEstrangeiro ==`; a partial CNPJ (`/` or letters, 1+ digit) also `cpf_cnpj` prefix; from 2 chars also `nomeBuscaFragmentos` contains + `nomeBusca` literal | `idEstrangeiro`, `cpf_cnpj`, `nomeBuscaFragmentos, ultimaModificacao desc` |
 *
 * So a name fragment no longer finds a cliente by e-mail or phone, and the
 * middle of a CPF or e-mail no longer matches. The /clientes list keeps its own
 * filters for those (its "Contém" modes, which say they are slow).
 * `pesquisaCliente.test.ts` pins every class's plan to a declared index.
 *
 * Every lookup is one-shot (never a Listen) and the lookups of one class run in
 * parallel, merged by id in table order. Rows are RAW stored data, like the
 * picker's other sources.
 */

type Passo =
  | { tipo: 'valor'; where: LookupCondition }
  | {
      tipo: 'pipeline';
      filters: PipelineFieldFilter[];
      orderBy: { field: string; direction: 'asc' | 'desc' };
    };

const POR_RECENCIA = { field: 'ultimaModificacao', direction: 'desc' } as const;
const FIM = '\uf8ff';

function prefixo(field: string, value: string): Passo {
  return {
    tipo: 'pipeline',
    filters: [
      { field, op: 'gte', value },
      { field, op: 'lte', value: value + FIM },
    ],
    orderBy: { field, direction: 'asc' },
  };
}

/**
 * A partial CPF/CNPJ the phone class cannot take: one with a `/`, or an
 * alphanumeric CNPJ. Prefix ranges on the normalized form and, for legacy
 * rows stored punctuated, on the typed form (uppercase, as CNPJ letters are
 * stored) — the same two shapes `formasDocumento` covers for a full one.
 */
function prefixosDocumento(term: string): Passo[] {
  if (!/^[\da-z./-]+$/i.test(term) || !/\d/.test(term)) return [];
  const normalizado = normalizeDocumento(term);
  if (normalizado.length < 3) return [];
  const digitado = term.toUpperCase();
  return [
    prefixo('cpf_cnpj', normalizado),
    ...(digitado !== normalizado ? [prefixo('cpf_cnpj', digitado)] : []),
  ];
}

/** Pure, so the index test can derive what every class needs. */
export function planoBuscaCliente(input: string): Passo[] {
  const term = input.trim();
  if (!term) return [];

  const documento = documentoCliente(term);
  if (documento) {
    return [
      { tipo: 'valor', where: { field: 'cpf_cnpj', op: 'in', value: formasDocumento(documento) } },
    ];
  }

  if (term.includes('@')) {
    const minusculo = term.toLowerCase();
    return [
      {
        tipo: 'valor',
        where: { field: 'email', op: 'in', value: [...new Set([term, minusculo])] },
      },
      prefixo('email', minusculo),
    ];
  }

  if (/^\+?[\d\s().-]+$/.test(term)) {
    const digitos = normalizarTelefoneBusca(term);
    if (!digitos) return [];
    // A FULL phone is also looked up exactly, as the principal or as an
    // inactive history entry: one lookup per field, never an OR (an OR
    // across the two full-scans `clientes` even as a pipeline, 18k RU).
    // A historical phone never establishes an automatic identity; the
    // operator still picks the row (`describeClienteOption` labels it).
    const formas = clientePhoneSearchShapes(term);
    const exatos: Passo[] = formas.length
      ? [
          { tipo: 'valor', where: { field: 'telefone', op: 'in', value: formas } },
          {
            tipo: 'valor',
            where: { field: 'telefonesAdicionais', op: 'array-contains-any', value: formas },
          },
        ]
      : [];
    // A partial CPF/CNPJ is phone-shaped too. Legacy rows may store it
    // punctuated, so the typed form gets its own prefix when it differs.
    return [
      ...exatos,
      { tipo: 'pipeline', filters: filtrosBuscaCliente('telefone', term), orderBy: POR_RECENCIA },
      prefixo('cpf_cnpj', digitos),
      ...(term !== digitos ? [prefixo('cpf_cnpj', term)] : []),
    ];
  }

  const nome = filtrosBuscaCliente('nome', term);
  return [
    { tipo: 'valor', where: { field: 'idEstrangeiro', op: '==', value: term } },
    ...prefixosDocumento(term),
    ...(nome.length ? [{ tipo: 'pipeline' as const, filters: nome, orderBy: POR_RECENCIA }] : []),
  ];
}

type Linha = { id: string; data: Cliente };

async function executar(db: Firestore, passo: Passo, count: number): Promise<Linha[]> {
  if (passo.tipo === 'valor') {
    const rows = await lookupByValue(db, {
      source: { collection: clienteCollection },
      where: passo.where,
      limit: count,
    });
    return rows.map((r) => ({ id: r.id, data: r.data as Cliente }));
  }
  // Every pipeline step is pipeline-only (array-contains + literalContains,
  // or a sorted range on a possibly-missing field). The SDK always has it.
  if (!isPipelineSupported(db)) return [];
  const snap = await execute(
    buildPipeline(db, {
      collection: clienteCollection.resolvePath({}),
      filters: passo.filters,
      orderBy: [passo.orderBy],
      limit: count,
    }),
  );
  return snap.results.flatMap((r) => {
    const id = r.ref?.id ?? r.id;
    return id ? [{ id, data: r.data() as Cliente }] : [];
  });
}

/** `CollectionSelect`'s `searchOptions` for every cliente picker. */
export async function pesquisarClientes(
  db: Firestore,
  input: string,
  options: {
    filters?: PipelineFieldFilter[];
    limit: number;
    excludeIds?: string[];
    signal: AbortSignal;
  },
): Promise<{ rows: Linha[] }> {
  // No cliente picker narrows by filter today; refuse rather than ignore one.
  if (options.filters?.length) throw new Error('Filtro de cliente não suportado.');
  const excluded = new Set(options.excludeIds);
  const count = options.limit + excluded.size;
  const plano = planoBuscaCliente(input);
  options.signal.throwIfAborted();
  const resultados = await Promise.all(plano.map((passo) => executar(db, passo, count)));
  options.signal.throwIfAborted();
  const porId = new Map<string, Linha>();
  for (const row of resultados.flat())
    if (!excluded.has(row.id) && !porId.has(row.id)) porId.set(row.id, row);
  return { rows: [...porId.values()].slice(0, options.limit) };
}
