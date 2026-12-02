import type { WriteStream } from 'node:fs';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import {
  executarHistoricoDeTokens,
  LeitorDivergenteError,
  NOME_DA_PASSAGEM,
  TokenForaDaListagemError,
  TokenRemanescenteError,
} from './migrate';
import {
  CAMPO_DO_LEITOR,
  censoDaSubcolecao,
  ContagemInvalidaError,
  descreverRemocao,
  DOC_ID_ATUAL,
  idsPermitidosDepois,
  leitorConfere,
  LinhaDuplicadaError,
  type LinhaDoToken,
  planoDaSubcolecao,
  ROTULO_DO_REGISTRO,
  SUBCOLECOES,
  SubcolecaoDesconhecidaError,
  selecionarSubcolecoes,
  TAMANHO_DA_PAGINA,
  tipoRelatorioDe,
} from './transform';

// Sentinel credential value, deliberately NOT shaped like a real token: if it
// ever shows up in a log row, a census line or an error, the migration is
// leaking the credential history it exists to delete.
const SENTINELA = 'sentinela-nao-e-um-token-0000';

/** Live stores and near-misses beside the pruned subcollections. None may be touched. */
const VIZINHAS = [
  'credenciais',
  'oauthState',
  'tokenoaut',
  'tokenduravel',
  'TokenDuravel',
] as const;

/* ------------------------------ transform.ts ------------------------------ */

describe('SUBCOLECOES', () => {
  it('names exactly the six legacy token stores, each once, with the rule its reader dictates', () => {
    expect(SUBCOLECOES.map((s) => `${s.pai}/${s.nome}:${s.regra}`)).toEqual([
      'integracao/tokenDuravel:leitorPorExpiresIn',
      'integracao/token6h:semLeitor',
      'integracao/tokenMagalu:semLeitor',
      'integracao/actokshopee:semLeitor',
      'metodo_pgto/token6hmp:semLeitor',
      'metodo_pgto/tokenDuravelmp:semLeitor',
    ]);
  });

  it('near-miss: tokenoaut (W3) and the live stores are not in the table', () => {
    const nomes = new Set(SUBCOLECOES.map((s) => s.nome));
    for (const vizinha of VIZINHAS) expect(nomes.has(vizinha), vizinha).toBe(false);
  });

  it('keeps the ML store’s own document id and reads one field', () => {
    expect(DOC_ID_ATUAL).toBe('current');
    expect(CAMPO_DO_LEITOR).toBe('expires_in');
  });

  it('pages within one Firestore batch (≤ 500 writes)', () => {
    expect(TAMANHO_DA_PAGINA).toBeGreaterThan(0);
    expect(TAMANHO_DA_PAGINA).toBeLessThanOrEqual(500);
  });
});

describe('selecionarSubcolecoes', () => {
  it('takes every subcollection when --target was not passed', () => {
    expect(selecionarSubcolecoes([])).toEqual([...SUBCOLECOES]);
  });

  it('takes exactly the named ones, in table order', () => {
    expect(selecionarSubcolecoes(['tokenMagalu', 'tokenDuravel']).map((s) => s.nome)).toEqual([
      'tokenDuravel',
      'tokenMagalu',
    ]);
  });

  it('near-miss: refuses a name that differs only in case', () => {
    expect(() => selecionarSubcolecoes(['tokenduravel'])).toThrow(SubcolecaoDesconhecidaError);
    expect(() => selecionarSubcolecoes(['TokenDuravel'])).toThrow(SubcolecaoDesconhecidaError);
  });

  it('refuses tokenoaut and names the pass that owns it', () => {
    expect(() => selecionarSubcolecoes(['tokenoaut'])).toThrow(/amazon-tokenoaut-legado/);
  });
});

const l = (id: string, expiresIn?: unknown): LinhaDoToken =>
  expiresIn === undefined ? { id } : { id, expiresIn };

describe('planoDaSubcolecao — leitorPorExpiresIn', () => {
  it('near-miss: keeps the highest expires_in even when it has the LOWEST id', () => {
    // Auto-ids are random, so the newest token can sit anywhere in key order. A
    // pick by id would keep `zzzz`, the oldest token.
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('aaaa', 3000), l('zzzz', 1000)])).toEqual({
      manter: [{ id: 'aaaa', motivo: 'escolhido-pelo-leitor' }],
      apagar: ['zzzz'],
    });
  });

  it('near-miss: keeps the highest expires_in, never the lowest', () => {
    expect(
      planoDaSubcolecao('leitorPorExpiresIn', [l('a', 100), l('b', 300), l('c', 200)]),
    ).toEqual({ manter: [{ id: 'b', motivo: 'escolhido-pelo-leitor' }], apagar: ['a', 'c'] });
  });

  it('keeps current even when a legacy auto-id outranks it', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('current', 100), l('k', 200)])).toEqual({
      manter: [
        { id: 'current', motivo: 'current' },
        { id: 'k', motivo: 'escolhido-pelo-leitor' },
      ],
      apagar: [],
    });
  });

  it('once current wins, every legacy auto-id goes', () => {
    expect(
      planoDaSubcolecao('leitorPorExpiresIn', [l('a', 100), l('b', 200), l('current', 300)]),
    ).toEqual({ manter: [{ id: 'current', motivo: 'escolhido-pelo-leitor' }], apagar: ['a', 'b'] });
  });

  it('keeps current with no expires_in at all', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('a', 5), l('current')])).toEqual({
      manter: [
        { id: 'a', motivo: 'escolhido-pelo-leitor' },
        { id: 'current', motivo: 'current' },
      ],
      apagar: [],
    });
  });

  it('keeps every document tied at the maximum', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('a', 5), l('b', 5), l('c', 4)])).toEqual({
      manter: [
        { id: 'a', motivo: 'escolhido-pelo-leitor' },
        { id: 'b', motivo: 'escolhido-pelo-leitor' },
      ],
      apagar: ['c'],
    });
  });

  it('deletes a document whose expires_in is ABSENT, even with the highest id', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('a', 5), l('zzz')])).toEqual({
      manter: [{ id: 'a', motivo: 'escolhido-pelo-leitor' }],
      apagar: ['zzz'],
    });
  });

  it.each([
    ['a stored null', null],
    ['a string', '9999999999999'],
    ['a Timestamp-shaped map', { seconds: 1, nanoseconds: 0 }],
    ['NaN', Number.NaN],
    ['+Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['a boolean', true],
  ])('keeps a document whose expires_in is %s — never deleted on a guess', (_nome, valor) => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('a', 5), l('b', 3), l('x', valor)])).toEqual({
      manter: [
        { id: 'a', motivo: 'escolhido-pelo-leitor' },
        { id: 'x', motivo: 'nao-ordenavel' },
      ],
      apagar: ['b'],
    });
  });

  it('with no finite expires_in at all, keeps what is present and deletes what is absent', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [l('a', null), l('b')])).toEqual({
      manter: [{ id: 'a', motivo: 'nao-ordenavel' }],
      apagar: ['b'],
    });
  });

  it('plans nothing for an empty subcollection', () => {
    expect(planoDaSubcolecao('leitorPorExpiresIn', [])).toEqual({ manter: [], apagar: [] });
  });

  it('is IDEMPOTENT: re-planning what it kept deletes nothing more', () => {
    const linhas = [l('a', 1), l('b', 9), l('current', 4), l('x', 'texto'), l('y'), l('z', 2)];
    const primeiro = planoDaSubcolecao('leitorPorExpiresIn', linhas);
    const mantidas = linhas.filter((ln) => primeiro.manter.some((m) => m.id === ln.id));
    const segundo = planoDaSubcolecao('leitorPorExpiresIn', mantidas);
    expect(segundo.apagar).toEqual([]);
    expect(segundo.manter).toEqual(primeiro.manter);
  });

  it('refuses a document read twice', () => {
    expect(() => planoDaSubcolecao('leitorPorExpiresIn', [l('a', 1), l('a', 2)])).toThrow(
      LinhaDuplicadaError,
    );
  });
});

describe('planoDaSubcolecao — semLeitor', () => {
  it('deletes every document, one named current included, whatever its expires_in', () => {
    expect(
      planoDaSubcolecao('semLeitor', [l('a', 1), l('current', 9), l('z'), l('x', 'texto')]),
    ).toEqual({ manter: [], apagar: ['a', 'current', 'z', 'x'] });
  });
});

describe('leitorConfere', () => {
  const linhas = [l('a', 3000), l('b', 1000), l('current', 2000), l('sem')];
  const plano = planoDaSubcolecao('leitorPorExpiresIn', linhas);

  it('agrees when the reader picks a kept document', () => {
    expect(leitorConfere(plano, linhas, 'a')).toBe(true);
    expect(leitorConfere(plano, linhas, 'current')).toBe(true);
  });

  it('disagrees when the reader picks a document the plan deletes', () => {
    expect(leitorConfere(plano, linhas, 'b')).toBe(false);
    expect(leitorConfere(plano, linhas, 'sem')).toBe(false);
    expect(leitorConfere(plano, linhas, 'desconhecido')).toBe(false);
  });

  it('an empty answer agrees only when no document holds expires_in', () => {
    expect(leitorConfere(plano, linhas, null)).toBe(false);
    const semCampo = [l('x'), l('y')];
    expect(leitorConfere(planoDaSubcolecao('leitorPorExpiresIn', semCampo), semCampo, null)).toBe(
      true,
    );
    // A stored null IS returned by the reader's orderBy, so "nothing" is a disagreement.
    const comNulo = [l('x', null)];
    expect(leitorConfere(planoDaSubcolecao('leitorPorExpiresIn', comNulo), comNulo, null)).toBe(
      false,
    );
  });
});

describe('idsPermitidosDepois', () => {
  it('allows what the plan kept, plus current under the reader rule', () => {
    const plano = planoDaSubcolecao('leitorPorExpiresIn', [l('a', 1), l('b', 2)]);
    expect([...idsPermitidosDepois('leitorPorExpiresIn', plano)].sort()).toEqual(['b', 'current']);
  });

  it('allows nothing under semLeitor — not even current', () => {
    const plano = planoDaSubcolecao('semLeitor', [l('current'), l('a')]);
    expect(idsPermitidosDepois('semLeitor', plano).size).toBe(0);
  });
});

describe('tipoRelatorioDe / descreverRemocao', () => {
  it('reports a numeric tipo, an orphan and an unknown tipo apart', () => {
    expect(tipoRelatorioDe(true, 1)).toBe(1);
    expect(tipoRelatorioDe(false, 1)).toBe('orfa');
    for (const tipo of ['1', null, undefined, Number.NaN, { v: 1 }]) {
      expect(tipoRelatorioDe(true, tipo)).toBe('desconhecido');
    }
  });

  it('carries the subcollection and the parent tipo, nothing else', () => {
    expect(descreverRemocao({ subcolecao: 'tokenDuravel', tipo: 1 })).toEqual({
      from: { subcolecao: 'tokenDuravel', tipo: 1 },
      to: 'apagado',
    });
  });
});

describe('censoDaSubcolecao', () => {
  it('counts parents and documents, orphans apart, skipping empty parents', () => {
    expect(
      censoDaSubcolecao([
        { existe: true, contagem: 4 },
        { existe: false, contagem: 2 },
        { existe: true, contagem: 0 },
      ]),
    ).toEqual({ contas: 2, orfas: 1, documentos: 6 });
  });

  it('refuses a count that no count() can return', () => {
    for (const contagem of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => censoDaSubcolecao([{ existe: true, contagem }])).toThrow(ContagemInvalidaError);
    }
  });
});

/* ------------------------- migrate.ts — the I/O ------------------------- */

type Dados = Record<string, unknown>;

interface Consulta {
  caminho: string;
  /** `'chave'` for a key walk, else the field and direction of a field order. */
  ordem: 'chave' | { campo: string; direcao: string };
  projecao: string[] | null;
  limite: number | null;
  depoisDe: string | null;
}

interface Op {
  op: 'delete' | 'set' | 'update' | 'create';
  caminho: string;
}

interface Registro {
  listagens: string[];
  leiturasDePai: Array<{ caminhos: string[]; mascara: unknown }>;
  contagens: string[];
  contagensDeGrupo: string[];
  consultas: Consulta[];
  ops: Op[];
  commits: number;
}

interface OpcoesDoBanco {
  /** The commit "succeeds" but deletes nothing: a lost delete. */
  perdeDeletes?: boolean;
  /** Parent ids `listDocuments()` leaves out: a listing that misses a parent. */
  ocultaPais?: readonly string[];
  /** The Nth `commit()` (1-based) rejects with this error and applies nothing. */
  falhaNoCommit?: { n: number; erro: Error };
  /** Runs after the Nth commit landed: a concurrent writer. */
  aposCommit?: (n: number, docs: Map<string, Dados>) => void;
  /** Overrides the field-ordered query's answer for a collection path: a reader that disagrees. */
  leitorForcado?: Record<string, string | null>;
}

/**
 * Firestore's cross-type order for the field-ordered (reader) query: null <
 * booleans < numbers (NaN first) < timestamps < strings < maps. Enough of it to
 * model which document `orderBy('expires_in', 'desc')` returns.
 */
function rankDeTipo(v: unknown): number {
  if (v === null) return 0;
  if (typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'object' && 'seconds' in v && 'nanoseconds' in v) return 3;
  if (typeof v === 'string') return 4;
  return 5;
}

function comparaFirestore(a: unknown, b: unknown): number {
  const ra = rankDeTipo(a);
  const rb = rankDeTipo(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : -1) : 1;
    return a - b;
  }
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Just enough Admin Firestore for this script: `collection().listDocuments()`,
 * `getAll(...refs, { fieldMask })`, `ref.collection(c).count().get()`,
 * `collectionGroup(c).count().get()`, the key walk
 * (`.orderBy(documentId).select().limit().startAfter().get()`), the reader query
 * (`.orderBy('expires_in', 'desc').limit(1).select('expires_in').get()`),
 * `collection(c).doc(id)` and `batch()`. Documents live in one flat path map; a
 * parent "exists" only when its own path is in it.
 *
 * ⚠️ A token document's `data()` THROWS, and `get(campo)` throws for any field
 * outside the query's projection: the script may read `expires_in` and nothing
 * else.
 */
function bancoFalso(inicial: Record<string, Dados>, opcoes: OpcoesDoBanco = {}) {
  const docs = new Map<string, Dados>(Object.entries(inicial));
  const registro: Registro = {
    listagens: [],
    leiturasDePai: [],
    contagens: [],
    contagensDeGrupo: [],
    consultas: [],
    ops: [],
    commits: 0,
  };

  const filhos = (colecao: string): string[] =>
    [...docs.keys()]
      .filter((p) => p.startsWith(`${colecao}/`) && !p.slice(colecao.length + 1).includes('/'))
      .map((p) => p.slice(colecao.length + 1))
      .sort();

  function ref(caminho: string) {
    return {
      path: caminho,
      id: caminho.split('/').at(-1)!,
      collection: (nome: string) => colecao(`${caminho}/${nome}`),
    };
  }

  function consulta(caminho: string, estado: Omit<Consulta, 'caminho'>) {
    return {
      select: (...campos: string[]) => consulta(caminho, { ...estado, projecao: campos }),
      limit: (n: number) => consulta(caminho, { ...estado, limite: n }),
      startAfter: (snap: { ref: { path: string } }) =>
        consulta(caminho, { ...estado, depoisDe: snap.ref.path }),
      get: async () => {
        registro.consultas.push({ caminho, ...estado });
        // Microtask-only promises never yield to vitest's timer, so a key walk
        // that never ends would hang the run instead of timing out: cap it.
        if (registro.consultas.length > 1_000) throw new Error('laço de páginas sem fim');
        let ids: string[];
        if (estado.ordem === 'chave') {
          ids = filhos(caminho);
          if (estado.depoisDe !== null) {
            const depois = estado.depoisDe.split('/').at(-1)!;
            ids = ids.filter((id) => id > depois);
          }
        } else {
          const { campo, direcao } = estado.ordem;
          if (direcao !== 'desc') throw new Error(`direção inesperada: ${direcao}`);
          const forcado = opcoes.leitorForcado?.[caminho];
          if (forcado !== undefined) {
            ids = forcado === null ? [] : [forcado];
          } else {
            // A document without the field is never returned by an orderBy on it.
            ids = filhos(caminho)
              .filter((id) => campo in docs.get(`${caminho}/${id}`)!)
              .sort((a, b) => {
                const c = comparaFirestore(
                  docs.get(`${caminho}/${b}`)![campo],
                  docs.get(`${caminho}/${a}`)![campo],
                );
                return c !== 0 ? c : a < b ? 1 : a > b ? -1 : 0;
              });
          }
        }
        if (estado.limite !== null) ids = ids.slice(0, estado.limite);
        const projecao = estado.projecao ?? [];
        const lidos = ids.map((id) => ({
          id,
          ref: ref(`${caminho}/${id}`),
          data: (): never => {
            throw new Error(`${caminho}/${id}: o corpo de um documento de token foi lido`);
          },
          get: (campo: string) => {
            if (!projecao.includes(campo)) {
              throw new Error(`${caminho}/${id}: campo '${campo}' lido fora da projeção`);
            }
            return docs.get(`${caminho}/${id}`)?.[campo];
          },
        }));
        return { docs: lidos, size: lidos.length, empty: lidos.length === 0 };
      },
    };
  }

  function colecao(caminho: string) {
    return {
      path: caminho,
      doc: (id: string) => ref(`${caminho}/${id}`),
      listDocuments: async () => {
        registro.listagens.push(caminho);
        const ids = new Set(
          [...docs.keys()]
            .filter((p) => p.startsWith(`${caminho}/`))
            .map((p) => p.slice(caminho.length + 1).split('/')[0]!),
        );
        return [...ids]
          .filter((id) => !(opcoes.ocultaPais ?? []).includes(id))
          .map((id) => ref(`${caminho}/${id}`));
      },
      count: () => ({
        get: async () => {
          registro.contagens.push(caminho);
          const n = filhos(caminho).length;
          return { data: () => ({ count: n }) };
        },
      }),
      orderBy: (campo: unknown, direcao?: string) =>
        consulta(caminho, {
          ordem:
            campo instanceof FieldPath && campo.isEqual(FieldPath.documentId())
              ? 'chave'
              : { campo: String(campo), direcao: direcao ?? 'asc' },
          projecao: null,
          limite: null,
          depoisDe: null,
        }),
    };
  }

  const db = {
    collection: (nome: string) => colecao(nome),
    collectionGroup: (nome: string) => ({
      count: () => ({
        get: async () => {
          registro.contagensDeGrupo.push(nome);
          const n = [...docs.keys()].filter((p) => {
            const partes = p.split('/');
            return partes.length % 2 === 0 && partes.at(-2) === nome;
          }).length;
          return { data: () => ({ count: n }) };
        },
      }),
    }),
    getAll: async (...args: unknown[]) => {
      const ultimo = args.at(-1) as { fieldMask?: unknown; path?: unknown } | undefined;
      const temOpcoes = ultimo !== undefined && ultimo.path === undefined;
      const refs = (temOpcoes ? args.slice(0, -1) : args) as Array<ReturnType<typeof ref>>;
      const mascara = temOpcoes ? ultimo.fieldMask : undefined;
      registro.leiturasDePai.push({ caminhos: refs.map((r) => r.path), mascara });
      return refs.map((r) => {
        const dados = docs.get(r.path);
        return {
          ref: r,
          exists: dados !== undefined,
          get: (campo: string) => {
            if (!Array.isArray(mascara) || !mascara.includes(campo)) {
              throw new Error(`${r.path}: campo '${campo}' lido fora da máscara`);
            }
            return dados?.[campo];
          },
        };
      });
    },
    batch: () => {
      const pendentes: Op[] = [];
      const anota = (op: Op['op']) => (r: { path: string }) => {
        pendentes.push({ op, caminho: r.path });
      };
      return {
        delete: anota('delete'),
        set: anota('set'),
        update: anota('update'),
        create: anota('create'),
        commit: async () => {
          registro.commits += 1;
          if (opcoes.falhaNoCommit?.n === registro.commits) throw opcoes.falhaNoCommit.erro;
          for (const p of pendentes) {
            registro.ops.push(p);
            if (p.op === 'delete' && !opcoes.perdeDeletes) docs.delete(p.caminho);
          }
          opcoes.aposCommit?.(registro.commits, docs);
        },
      };
    },
  };
  return { db: db as unknown as Firestore, docs, registro };
}

interface LinhaJsonl {
  kind: string;
  path: string;
  field: string;
  from?: unknown;
  to?: unknown;
  value?: unknown;
  reason?: string;
}

function contexto(
  db: Firestore,
  modo: { apply?: boolean; reportOnly?: boolean; targets?: string[] } = {},
): { ctx: MigrationContext; linhas: LinhaJsonl[]; brutas: string[] } {
  const linhas: LinhaJsonl[] = [];
  const brutas: string[] = [];
  const stream = {
    write: (s: string) => {
      brutas.push(s);
      linhas.push(JSON.parse(s) as LinhaJsonl);
    },
  };
  const apply = modo.apply ?? false;
  const reportOnly = modo.reportOnly ?? false;
  return {
    linhas,
    brutas,
    ctx: {
      db,
      apply,
      reportOnly,
      sink: new ChangeSink(stream as unknown as WriteStream),
      // The runner's writer has no delete: the pass deletes through its own batches
      // and only reports them to it. `{} as never`: any queued write throws.
      writer: new BatchWriter({} as never, true),
      args: { projectId: 'demo-erp', apply, reportOnly, targets: modo.targets ?? [] },
    },
  };
}

const token = (expiresIn?: unknown): Dados => ({
  access_token: SENTINELA,
  refresh_token: SENTINELA,
  token_type: 'bearer',
  ...(expiresIn === undefined ? {} : { expires_in: expiresIn }),
});

/**
 * - `ml-1` (tipo 1): tokenDuravel where the newest token (`aaaa`) has the LOWEST
 *   id and `current` is older than it, a doc with no `expires_in` holding the
 *   HIGHEST id, two token6h docs, and every live/near-miss sibling;
 * - `ml-2` (tipo 1): `current` is the newest; five legacy auto-ids, so a page of
 *   2 crosses boundaries;
 * - `orfa-1`: NO parent document, two tokenDuravel docs and one token6h doc;
 * - `shopee-1` (tipo 3): actokshopee including a doc named `current`;
 * - `magalu-1` (tipo 4): three tokenMagalu docs;
 * - `amz-1` (tipo 8): tokenoaut only — W3's, never this pass's;
 * - `metodo_pgto/mp-1` (tipo 0): token6hmp, tokenDuravelmp and its live credenciais.
 */
function corpus(): Record<string, Dados> {
  const base: Record<string, Dados> = {
    'integracao/ml-1': { tipo: 1, nome: 'Conta ML' },
    'integracao/ml-1/tokenDuravel/aaaa': token(3000),
    'integracao/ml-1/tokenDuravel/current': token(2500),
    'integracao/ml-1/tokenDuravel/mmmm': token(2000),
    'integracao/ml-1/tokenDuravel/zzzz': token(1000),
    'integracao/ml-1/tokenDuravel/zzzzz-sem-campo': token(),
    'integracao/ml-1/token6h/t-1': token(10),
    'integracao/ml-1/token6h/t-2': token(20),
    'integracao/ml-2': { tipo: 1, nome: 'Conta ML 2' },
    'integracao/ml-2/tokenDuravel/current': token(9999),
    'integracao/orfa-1/tokenDuravel/o-1': token(100),
    'integracao/orfa-1/tokenDuravel/o-2': token(200),
    'integracao/orfa-1/token6h/x-1': token(1),
    'integracao/shopee-1': { tipo: 3, nome: 'Conta Shopee' },
    'integracao/shopee-1/actokshopee/a-1': token(),
    'integracao/shopee-1/actokshopee/a-2': token(),
    'integracao/shopee-1/actokshopee/current': token(),
    'integracao/magalu-1': { tipo: 4, nome: 'Conta Magalu' },
    'integracao/amz-1': { tipo: 8, nome: 'Conta Amazon' },
    'integracao/amz-1/tokenoaut/t-1': token(5),
    'metodo_pgto/mp-1': { tipo: 0, nome: 'Mercado Pago' },
    'metodo_pgto/mp-1/token6hmp/p-1': token(1),
    'metodo_pgto/mp-1/tokenDuravelmp/d-1': token(1),
    'metodo_pgto/mp-1/tokenDuravelmp/d-2': token(2),
    'metodo_pgto/mp-1/credenciais/current': { refresh_token: SENTINELA },
  };
  for (let i = 1; i <= 5; i += 1) base[`integracao/ml-2/tokenDuravel/t-${i}`] = token(i * 100);
  for (let i = 1; i <= 3; i += 1) base[`integracao/magalu-1/tokenMagalu/m-${i}`] = token(i);
  for (const vizinha of VIZINHAS) {
    base[`integracao/ml-1/${vizinha}/current`] = { refresh_token: SENTINELA, expires_in: 1 };
  }
  return base;
}

const APAGAR = [
  'integracao/magalu-1/tokenMagalu/m-1',
  'integracao/magalu-1/tokenMagalu/m-2',
  'integracao/magalu-1/tokenMagalu/m-3',
  'integracao/ml-1/token6h/t-1',
  'integracao/ml-1/token6h/t-2',
  'integracao/ml-1/tokenDuravel/mmmm',
  'integracao/ml-1/tokenDuravel/zzzz',
  'integracao/ml-1/tokenDuravel/zzzzz-sem-campo',
  'integracao/ml-2/tokenDuravel/t-1',
  'integracao/ml-2/tokenDuravel/t-2',
  'integracao/ml-2/tokenDuravel/t-3',
  'integracao/ml-2/tokenDuravel/t-4',
  'integracao/ml-2/tokenDuravel/t-5',
  'integracao/orfa-1/token6h/x-1',
  'integracao/orfa-1/tokenDuravel/o-1',
  'integracao/shopee-1/actokshopee/a-1',
  'integracao/shopee-1/actokshopee/a-2',
  'integracao/shopee-1/actokshopee/current',
  'metodo_pgto/mp-1/token6hmp/p-1',
  'metodo_pgto/mp-1/tokenDuravelmp/d-1',
  'metodo_pgto/mp-1/tokenDuravelmp/d-2',
];

const MANTER: Record<string, string> = {
  'integracao/ml-1/tokenDuravel/aaaa': 'escolhido-pelo-leitor',
  'integracao/ml-1/tokenDuravel/current': 'current',
  'integracao/ml-2/tokenDuravel/current': 'escolhido-pelo-leitor',
  'integracao/orfa-1/tokenDuravel/o-2': 'escolhido-pelo-leitor',
};

const NUNCA_TOCADOS = [
  'integracao/amz-1/tokenoaut/t-1',
  'metodo_pgto/mp-1/credenciais/current',
  ...VIZINHAS.map((v) => `integracao/ml-1/${v}/current`),
];

const executar = (ctx: MigrationContext) => executarHistoricoDeTokens(ctx, { tamanhoDaPagina: 2 });

describe(`migrate.ts — ${NOME_DA_PASSAGEM}`, () => {
  let saida: string[];

  beforeEach(() => {
    saida = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      saida.push(String(m));
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('report-only: counts per subcollection, writes nothing, walks no key and logs no row', async () => {
    const { db, registro } = bancoFalso(corpus());
    const { ctx, linhas } = contexto(db, { reportOnly: true });
    const resumo = await executar(ctx);

    expect(resumo).toEqual({ docsScanned: 25, docsChanged: 0 });
    expect(registro.ops).toEqual([]);
    expect(registro.consultas).toEqual([]);
    expect(linhas).toEqual([]);
    const censo = saida.join('\n');
    expect(censo).toMatch(
      /integracao\/\*\/tokenDuravel\s+contas\s+3 \(1 órfã\(s\)\)\s+documentos\s+13\s+grupo \(sem a listagem\)\s+13/,
    );
    expect(censo).toMatch(/integracao\/\*\/token6h\s+contas\s+2 \(1 órfã\(s\)\)\s+documentos\s+3/);
    expect(censo).toMatch(
      /integracao\/\*\/tokenMagalu\s+contas\s+1 \(0 órfã\(s\)\)\s+documentos\s+3/,
    );
    expect(censo).toMatch(
      /integracao\/\*\/actokshopee\s+contas\s+1 \(0 órfã\(s\)\)\s+documentos\s+3/,
    );
    expect(censo).toMatch(
      /metodo_pgto\/\*\/token6hmp\s+contas\s+1 \(0 órfã\(s\)\)\s+documentos\s+1/,
    );
    expect(censo).toMatch(
      /metodo_pgto\/\*\/tokenDuravelmp\s+contas\s+1 \(0 órfã\(s\)\)\s+documentos\s+2/,
    );
    expect(censo).not.toContain('DIVERGÊNCIA');
    expect(censo).not.toContain(SENTINELA);
    expect(registro.contagensDeGrupo).toEqual(SUBCOLECOES.map((s) => s.nome));
  });

  it('lists both parent collections — the orphan included — and reads only their tipo', async () => {
    const { db, registro } = bancoFalso(corpus());
    await executar(contexto(db, { reportOnly: true }).ctx);

    expect(registro.listagens).toEqual(['integracao', 'metodo_pgto']);
    const lidos = registro.leiturasDePai.flatMap((x) => x.caminhos);
    expect(lidos).toContain('integracao/orfa-1');
    expect(lidos).toContain('metodo_pgto/mp-1');
    for (const leitura of registro.leiturasDePai) expect(leitura.mascara).toEqual(['tipo']);
  });

  it('dry run: one change row per document it would delete, one skip row per kept one, no write', async () => {
    const { db, docs, registro } = bancoFalso(corpus());
    const antes = new Map(docs);
    const { ctx, linhas } = contexto(db);
    const resumo = await executar(ctx);

    expect(registro.ops).toEqual([]);
    expect(docs).toEqual(antes);
    expect(resumo).toEqual({ docsScanned: 25, docsChanged: APAGAR.length });
    expect(
      linhas
        .filter((x) => x.kind === 'change')
        .map((x) => x.path)
        .sort(),
    ).toEqual(APAGAR);
    expect(
      Object.fromEntries(linhas.filter((x) => x.kind === 'skip').map((x) => [x.path, x.reason])),
    ).toEqual(MANTER);
    expect(saida.join('\n')).toContain(`DRY-RUN: ${APAGAR.length} documento(s) seriam apagados`);
  });

  it('apply: deletes exactly the plan — the reader’s pick and current survive', async () => {
    const { db, docs, registro } = bancoFalso(corpus());
    const { ctx, linhas } = contexto(db, { apply: true });
    const resumo = await executar(ctx);

    expect(resumo).toEqual({ docsScanned: 25, docsChanged: APAGAR.length });
    expect(ctx.writer.committed).toBe(APAGAR.length);
    expect(registro.ops.map((o) => o.caminho).sort()).toEqual(APAGAR);
    expect(new Set(registro.ops.map((o) => o.op))).toEqual(new Set(['delete']));
    for (const caminho of APAGAR) expect(docs.has(caminho), caminho).toBe(false);
    for (const caminho of Object.keys(MANTER)) expect(docs.has(caminho), caminho).toBe(true);
    expect(
      linhas
        .filter((x) => x.kind === 'change')
        .map((x) => x.path)
        .sort(),
    ).toEqual(APAGAR);
    expect(saida.join('\n')).toContain(`APAGADOS: ${APAGAR.length} documento(s)`);
  });

  it('near-miss: the newest token with the LOWEST id is the one that survives, end to end', async () => {
    const { db, docs } = bancoFalso(corpus());
    await executar(contexto(db, { apply: true }).ctx);

    expect(docs.has('integracao/ml-1/tokenDuravel/aaaa')).toBe(true);
    expect(docs.has('integracao/ml-1/tokenDuravel/zzzz')).toBe(false);
    expect(docs.has('integracao/ml-1/tokenDuravel/zzzzz-sem-campo')).toBe(false);
  });

  it('near-miss: live stores, near-miss names, tokenoaut and the parents are never touched', async () => {
    const { db, docs, registro } = bancoFalso(corpus());
    const antes = new Map(docs);
    await executar(contexto(db, { apply: true }).ctx);

    for (const caminho of NUNCA_TOCADOS) expect(docs.get(caminho)).toEqual(antes.get(caminho));
    for (const pai of ['integracao/ml-1', 'integracao/shopee-1', 'metodo_pgto/mp-1']) {
      expect(docs.get(pai)).toEqual(antes.get(pai));
    }
    const nomes = new Set(SUBCOLECOES.map((s) => s.nome));
    const tocados = [
      ...registro.ops.map((o) => o.caminho),
      ...registro.consultas.map((c) => c.caminho),
    ];
    for (const caminho of tocados) expect(nomes.has(caminho.split('/')[2]!), caminho).toBe(true);
  });

  it.each([
    ['dry run', { apply: false }],
    ['apply', { apply: true }],
  ])('reads expires_in on tokenDuravel and NO field anywhere else (%s)', async (_modo, modo) => {
    const { db, registro } = bancoFalso(corpus());
    // The fake throws on data() and on any field outside the projection.
    await executar(contexto(db, modo).ctx);

    const chaves = registro.consultas.filter((c) => c.ordem === 'chave');
    expect(chaves.length).toBeGreaterThan(0);
    for (const c of chaves) {
      expect(c.limite, c.caminho).toBe(2);
      if (c.caminho.split('/')[2] === 'tokenDuravel') {
        expect([[CAMPO_DO_LEITOR], []], c.caminho).toContainEqual(c.projecao);
      } else {
        expect(c.projecao, c.caminho).toEqual([]);
      }
    }
    const leitor = registro.consultas.filter((c) => c.ordem !== 'chave');
    expect(leitor.length).toBeGreaterThan(0);
    for (const c of leitor) {
      expect(c.ordem).toEqual({ campo: CAMPO_DO_LEITOR, direcao: 'desc' });
      expect(c.limite).toBe(1);
      expect(c.projecao).toEqual([CAMPO_DO_LEITOR]);
      expect(c.caminho.split('/')[2]).toBe('tokenDuravel');
    }
  });

  it('the decision walk projects expires_in; the post-apply walk projects nothing', async () => {
    const { db, registro } = bancoFalso(corpus());
    await executar(contexto(db, { apply: true }).ctx);

    const ml2 = registro.consultas.filter(
      (c) => c.caminho === 'integracao/ml-2/tokenDuravel' && c.ordem === 'chave',
    );
    // Decision: six names in pages of 2 by cursor; then the check over what is left.
    expect(ml2.map((c) => [c.depoisDe, c.projecao])).toEqual([
      [null, [CAMPO_DO_LEITOR]],
      ['integracao/ml-2/tokenDuravel/t-1', [CAMPO_DO_LEITOR]],
      ['integracao/ml-2/tokenDuravel/t-3', [CAMPO_DO_LEITOR]],
      ['integracao/ml-2/tokenDuravel/t-5', [CAMPO_DO_LEITOR]],
      [null, []],
    ]);
  });

  it('a JSONL row carries the path, the subcollection and the parent tipo — never a value', async () => {
    const { db } = bancoFalso(corpus());
    const { ctx, linhas, brutas } = contexto(db, { apply: true });
    await executar(ctx);

    expect(brutas.join('')).not.toContain(SENTINELA);
    for (const linha of linhas) {
      expect(linha.field).toBe(ROTULO_DO_REGISTRO);
      const descricao = (linha.kind === 'change' ? linha.from : linha.value) as object;
      expect(Object.keys(descricao).sort()).toEqual(['subcolecao', 'tipo']);
    }
    const tipo = (p: string) =>
      (linhas.find((x) => x.path === p)?.from as { tipo: unknown } | undefined)?.tipo;
    expect(tipo('integracao/ml-1/tokenDuravel/zzzz')).toBe(1);
    expect(tipo('integracao/orfa-1/tokenDuravel/o-1')).toBe('orfa');
    expect(tipo('metodo_pgto/mp-1/token6hmp/p-1')).toBe(0);
  });

  it('is IDEMPOTENT: a second apply deletes nothing and keeps the same documents', async () => {
    const { db, registro } = bancoFalso(corpus());
    await executar(contexto(db, { apply: true }).ctx);
    const opsDaPrimeira = registro.ops.length;

    const segunda = contexto(db, { apply: true });
    expect(await executar(segunda.ctx)).toEqual({ docsScanned: 4, docsChanged: 0 });
    expect(registro.ops).toHaveLength(opsDaPrimeira);
    expect(segunda.linhas.filter((x) => x.kind === 'change')).toEqual([]);
    expect(Object.fromEntries(segunda.linhas.map((x) => [x.path, x.reason]))).toEqual(MANTER);
  });

  it('keeps a string expires_in the reader would pick, and reports it', async () => {
    const inicial = { ...corpus(), 'integracao/ml-1/tokenDuravel/texto': token('9999999') };
    const { db, docs } = bancoFalso(inicial);
    await executar(contexto(db, { apply: true }).ctx);

    // Firestore orders strings above numbers, so the reader picks `texto`: the
    // plan kept it, so the cross-check agrees and the run completes.
    expect(docs.has('integracao/ml-1/tokenDuravel/texto')).toBe(true);
    expect(docs.has('integracao/ml-1/tokenDuravel/aaaa')).toBe(true);
    expect(saida.join('\n')).toContain('1 mantido(s) com expires_in não numérico');
  });

  describe('the live reader disagrees with the plan', () => {
    it.each([
      ['dry run', { apply: false }],
      ['apply', { apply: true }],
    ])('aborts before any row or delete (%s)', async (_modo, modo) => {
      const { db, docs } = bancoFalso(corpus(), {
        leitorForcado: { 'integracao/ml-1/tokenDuravel': 'zzzz' },
      });
      const antes = new Map(docs);
      const { ctx, linhas } = contexto(db, modo);
      const erro = await executar(ctx).catch((e: unknown) => e);

      expect(erro).toBeInstanceOf(LeitorDivergenteError);
      expect((erro as LeitorDivergenteError).divergencias).toEqual([
        { caminho: 'integracao/ml-1/tokenDuravel', leitor: 'zzzz' },
      ]);
      expect((erro as Error).message).not.toContain(SENTINELA);
      expect(linhas).toEqual([]);
      expect(docs).toEqual(antes);
    });

    it('an empty answer over documents that hold expires_in is a disagreement too', async () => {
      const { db } = bancoFalso(corpus(), {
        leitorForcado: { 'integracao/orfa-1/tokenDuravel': null },
      });
      await expect(executar(contexto(db, { apply: true }).ctx)).rejects.toThrow(
        LeitorDivergenteError,
      );
    });
  });

  it('a JSONL change row is written only after its batch commits', async () => {
    const falha = Object.assign(new Error('10 ABORTED: commit recusado'), { code: 10 });
    // Pages of 2, tokenDuravel first, parents in path order: commit 1 = ml-1
    // (mmmm, zzzz), commit 2 = ml-1 (zzzzz-sem-campo) fails.
    const { db, docs } = bancoFalso(corpus(), { falhaNoCommit: { n: 2, erro: falha } });
    const { ctx, linhas } = contexto(db, { apply: true });

    await expect(executar(ctx)).rejects.toBe(falha);
    expect(linhas.filter((x) => x.kind === 'change').map((x) => x.path)).toEqual([
      'integracao/ml-1/tokenDuravel/mmmm',
      'integracao/ml-1/tokenDuravel/zzzz',
    ]);
    expect(docs.has('integracao/ml-1/tokenDuravel/zzzzz-sem-campo')).toBe(true);
  });

  it('a delete that does not land fails the final check, naming each subcollection left over', async () => {
    const { db } = bancoFalso(corpus(), { perdeDeletes: true });
    const erro = await executar(contexto(db, { apply: true }).ctx).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(TokenRemanescenteError);
    expect((erro as TokenRemanescenteError).remanescentes).toEqual([
      { caminho: 'integracao/ml-1/tokenDuravel', inesperados: 3 },
      { caminho: 'integracao/ml-2/tokenDuravel', inesperados: 5 },
      { caminho: 'integracao/orfa-1/tokenDuravel', inesperados: 1 },
      { caminho: 'integracao/ml-1/token6h', inesperados: 2 },
      { caminho: 'integracao/orfa-1/token6h', inesperados: 1 },
      { caminho: 'integracao/magalu-1/tokenMagalu', inesperados: 3 },
      { caminho: 'integracao/shopee-1/actokshopee', inesperados: 3 },
      { caminho: 'metodo_pgto/mp-1/token6hmp', inesperados: 1 },
      { caminho: 'metodo_pgto/mp-1/tokenDuravelmp', inesperados: 2 },
    ]);
  });

  it('a legacy-shaped document written during the run fails the final check', async () => {
    const { db } = bancoFalso(corpus(), {
      aposCommit: (n, docs) => {
        if (n === 1) docs.set('integracao/ml-1/tokenDuravel/novo', token(1));
      },
    });
    const erro = await executar(contexto(db, { apply: true }).ctx).catch((e: unknown) => e);

    expect(erro).toBeInstanceOf(TokenRemanescenteError);
    expect((erro as TokenRemanescenteError).remanescentes).toEqual([
      { caminho: 'integracao/ml-1/tokenDuravel', inesperados: 1 },
    ]);
    expect((erro as Error).message).not.toContain(SENTINELA);
  });

  it('a refresh that writes current during the run is allowed — it is the live credential', async () => {
    const { db, docs } = bancoFalso(corpus(), {
      aposCommit: (n, d) => {
        if (n === 1) d.set('integracao/orfa-1/tokenDuravel/current', token(99_999));
      },
    });
    await executar(contexto(db, { apply: true }).ctx);

    expect(docs.has('integracao/orfa-1/tokenDuravel/current')).toBe(true);
    expect(docs.has('integracao/orfa-1/tokenDuravel/o-2')).toBe(true);
  });

  it('a conta connected during the run is not mistaken for an unreachable one', async () => {
    // A brand-new parent, and an existing parent that had no tokenDuravel at
    // all: neither was walked, both now hold a `current` the group counts.
    const { db, docs } = bancoFalso(corpus(), {
      aposCommit: (n, d) => {
        if (n !== 1) return;
        d.set('integracao/ml-novo', { tipo: 1, nome: 'Conta nova' });
        d.set('integracao/ml-novo/tokenDuravel/current', token(99_999));
        d.set('integracao/magalu-1/tokenDuravel/current', token(99_999));
      },
    });
    await executar(contexto(db, { apply: true }).ctx);

    expect(docs.has('integracao/ml-novo/tokenDuravel/current')).toBe(true);
    expect(docs.has('integracao/magalu-1/tokenDuravel/current')).toBe(true);
  });

  describe('a parent the listing does not return', () => {
    it('report-only flags the divergence between the group and the listed parents', async () => {
      const { db } = bancoFalso(corpus(), { ocultaPais: ['magalu-1'] });
      await executar(contexto(db, { reportOnly: true }).ctx);

      const censo = saida.join('\n');
      expect(censo).toMatch(
        /tokenMagalu\s+contas\s+0 .*documentos\s+0\s+grupo \(sem a listagem\)\s+3/,
      );
      expect(censo).toContain('DIVERGÊNCIA em tokenMagalu');
    });

    it('apply fails after deleting what it can reach, the unreached documents untouched', async () => {
      const { db, docs } = bancoFalso(corpus(), { ocultaPais: ['magalu-1'] });
      const { ctx, linhas } = contexto(db, { apply: true });
      const erro = await executar(ctx).catch((e: unknown) => e);

      expect(erro).toBeInstanceOf(TokenForaDaListagemError);
      expect((erro as TokenForaDaListagemError).porSubcolecao).toEqual([
        { subcolecao: 'tokenMagalu', esperado: 0, grupo: 3 },
      ]);
      for (let i = 1; i <= 3; i += 1) {
        expect(docs.has(`integracao/magalu-1/tokenMagalu/m-${i}`)).toBe(true);
      }
      expect(
        linhas
          .filter((x) => x.kind === 'change')
          .map((x) => x.path)
          .sort(),
      ).toEqual(APAGAR.filter((p) => !p.includes('/tokenMagalu/')));
    });
  });

  describe('--target', () => {
    it('limits the run to the named subcollection and its parent collection', async () => {
      const { db, registro, docs } = bancoFalso(corpus());
      await executar(contexto(db, { apply: true, targets: ['tokenDuravel'] }).ctx);

      // Listed to decide, and again for the final group check: never metodo_pgto.
      expect(registro.listagens).toEqual(['integracao', 'integracao']);
      expect(registro.ops.map((o) => o.caminho).sort()).toEqual(
        APAGAR.filter((p) => p.split('/')[2] === 'tokenDuravel'),
      );
      expect(docs.has('integracao/ml-1/token6h/t-1')).toBe(true);
      expect(docs.has('metodo_pgto/mp-1/token6hmp/p-1')).toBe(true);
    });

    it('refuses tokenoaut before reading anything', async () => {
      const { db, registro } = bancoFalso(corpus());
      await expect(
        executar(contexto(db, { apply: true, targets: ['tokenoaut'] }).ctx),
      ).rejects.toThrow(SubcolecaoDesconhecidaError);
      expect(registro.listagens).toEqual([]);
    });
  });
});
