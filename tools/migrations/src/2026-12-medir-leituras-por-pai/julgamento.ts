import { MigrationArgError } from '../runner';

/**
 * The pure half of the `medir:leituras-por-pai` probe (`medir.ts`): the plan
 * verdict and the CLI flags. No Firestore here, so all of it is reachable from
 * `vitest` (`julgamento.test.ts`, against plans captured on the Enterprise copy).
 *
 * The question (runbook: `medir-leituras-por-pai.README.md`): does a runtime read
 * of ONE parent's subcollection — `pedidos/{id}/pagamentos`, the read every NF-e
 * emission makes — stay inside that parent, or does it scan the whole collection
 * group? On 2026-12-03 the `medir:pedidos` probe (#2304) caught the second on
 * `migracacao-teste`: the unordered `pedidos/{id}/pagamentos` read rode
 * `**\/pagamentos (__key__ ASC)` — a COLLECTION_GROUP key index declared only for
 * the migration key walks (`key-walks.json`) — with no range, cut the parent in a
 * residual `parent($key) == ref(…)` Filter, and read 189,378 index rows (65 MiB,
 * 16,738 read units) to return 1 (`__planos__/pagamentos-grupo-inteiro.txt`);
 * `orderML` read 50,471 for 1 the same way (`__planos__/orderML-grupo-inteiro.txt`).
 * A classic query is always ordered by `__name__`, so the key index is the one
 * index that delivers its order — and it is not bounded by parent.
 */

/* -------------------------------------------------------------------------- */
/*                                The verdict                                 */
/* -------------------------------------------------------------------------- */

/**
 * The slice of `apps/mercado-livre/lib/firebase/explainPlan.mjs` the verdict
 * reads — typed here (the module is plain JS) and passed in, so the tests run
 * the same readers on the captured plans as the probe does on live ones.
 */
export interface LeitorDePlano {
  parseAccessNodes(plan: string): ReadonlyArray<{
    type: string;
    identifier: string | null;
    source: string | null;
    partition: string | null;
    faixas: readonly unknown[];
  }>;
  indicesUsados(nos: ReadonlyArray<{ identifier: string | null }>): string[];
  contadoresDoCabecalho(plan: string): Record<string, number>;
  filtrosResiduaisSobre(
    plan: string,
    predicateRe: RegExp,
  ): ReadonlyArray<{ contadores: Record<string, number> }>;
}

/**
 * The residual Filter that cuts ONE parent out of a group-wide scan:
 * `parent($key_6) == ref(projects/…/documents/pedidos/<id>)`.
 */
export const FILTRO_DO_PAI_RE = /\bparent\(\$\w+\)\s*==\s*ref\(/;

/** The COLLECTION_GROUP index on `sub`, as the dialect prints it: `**\/<sub> (…`. */
export function indiceDeGrupoRe(sub: string): RegExp {
  const nome = sub.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(`^\\*\\*\\/${nome} \\(`);
}

/** Where every TableScan of the plan reads from (`source: /pedidos/…/pagamentos`). */
export function fontesDeTableScan(plano: string): string[] {
  const linhas = plano.split('\n');
  const fontes: string[] = [];
  for (let i = 0; i < linhas.length; i += 1) {
    if (!/•\s+TableScan\b/.test(linhas[i] ?? '')) continue;
    for (let j = i + 1; j < linhas.length; j += 1) {
      const l = linhas[j] ?? '';
      if (/•\s+\w/.test(l)) break;
      const m = l.match(/\bsource:\s*(\S+)/);
      if (m?.[1] !== undefined) {
        fontes.push(m[1]);
        break;
      }
    }
  }
  return fontes;
}

/**
 * - `varre-o-grupo`: THE diagnosed shape — an access node rides a
 *   COLLECTION_GROUP index on the subcollection with NO range, and a residual
 *   Filter keeps one parent. Judged on the SHAPE, whatever the counts say: on a
 *   group that happens to hold one parent the counts look contained, and the
 *   same plan reads every parent once there are more.
 * - `varre-alem`: no such shape, but a parent Filter discarded rows, or the
 *   plan read more rows (index or entity) than it returned + 1 with an access
 *   NOT bounded to the parent's partition.
 * - `contida`: read at most what it returned + 1.
 * - `contida-com-sobra`: read more than it returned + 1, but every access node
 *   is bounded to THIS parent (`escopoDoNo`: a partition or a TableScan source
 *   naming it). That is work inside the parent — an `orderBy(x desc).limit(1)`
 *   sorting one parent's ten NF-es — not a scan beyond it, so it passes and is
 *   reported apart.
 * - `nao-provada`: no counters to judge by, or every access is bounded, but to
 *   a scope that does not name the parent (read the plan).
 */
export type Veredicto =
  | 'contida'
  | 'contida-com-sobra'
  | 'varre-o-grupo'
  | 'varre-alem'
  | 'nao-provada';

export interface Julgamento {
  veredicto: Veredicto;
  detalhe: string;
  /** Every index an access node rides, in plan order (`indicesUsados`). */
  indices: string[];
  /** Every non-root `partition:` an access node prints. */
  particoes: string[];
  /** Every TableScan's `source:`. */
  fontes: string[];
  retornadas: number | null;
  linhasDeIndice: number | null;
  linhasDeEntidade: number | null;
  /** Rows the residual parent Filter threw away (`post-filtered rows`), summed. */
  descartadasPeloPai: number;
  bytesLidos: number | null;
  unidadesDeLeitura: number | null;
}

/**
 * Whether a `partition:` value names the parent document `pai`
 * (`pedidos/<id>`): `/pedidos/<id>`, `…/documents/pedidos/<id>/nfev4` and
 * `path=/pedidos/<id>]` do; `/pedidos/<id>0` and `/` do not.
 */
export function nomeiaOPaiRe(pai: string): RegExp {
  const caminho = pai.replace(/^\/+|\/+$/g, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return new RegExp(`(?:^|/)${caminho}(?:[/\\]\\s,)]|$)`);
}

/**
 * Judges the plan of one read of `sub` under ONE parent.
 *
 * @param plano The `text` explain of the read (its pipeline proxy, or the
 *   pipeline itself).
 * @param sub The subcollection id (`pagamentos`).
 * @param pai The parent document's path (`pedidos/<id>`) — what a bounded
 *   access node's `partition:` must name for its excess rows to count as work
 *   inside the parent.
 */
export function julgarLeituraPorPai(
  plano: string,
  sub: string,
  pai: string,
  m: LeitorDePlano,
): Julgamento {
  const nos = m.parseAccessNodes(plano);
  const c = m.contadoresDoCabecalho(plano);
  const retornadas = c['results returned'] ?? null;
  const linhasDeIndice = c['index row scanned'] ?? null;
  const linhasDeEntidade = c['entity row scanned'] ?? null;
  const filtrosDoPai = m.filtrosResiduaisSobre(plano, FILTRO_DO_PAI_RE);
  const descartadasPeloPai = filtrosDoPai.reduce(
    (s, f) => s + (f.contadores['post-filtered rows'] ?? 0),
    0,
  );
  const base = {
    indices: m.indicesUsados(nos),
    particoes: nos.flatMap((n) =>
      n.partition !== null && n.partition !== '/' ? [n.partition] : [],
    ),
    fontes: fontesDeTableScan(plano),
    retornadas,
    linhasDeIndice,
    linhasDeEntidade,
    descartadasPeloPai,
    bytesLidos: c['data bytes read'] ?? null,
    unidadesDeLeitura: c['read units'] ?? null,
  };

  const grupoRe = indiceDeGrupoRe(sub);
  const grupoSemFaixa = nos.filter(
    (n) => n.identifier !== null && grupoRe.test(n.identifier) && n.faixas.length === 0,
  );
  if (grupoSemFaixa.length > 0 && filtrosDoPai.length > 0) {
    return {
      ...base,
      veredicto: 'varre-o-grupo',
      detalhe:
        `rides ${grupoSemFaixa[0]?.identifier?.replace(/@\[.*$/, '').trim() ?? '?'} with no range ` +
        `and keeps the parent in a residual Filter (${descartadasPeloPai} rows discarded` +
        // A `limit` read stops at the parent's first row. The probe's parent
        // sorts FIRST in the group (`paisComDocumentos` seeks from `<pai>/!`),
        // so this run read little; a parent later in the group reads every row
        // before it (#2304: `orderML` read 50,471 rows for 1).
        (descartadasPeloPai === 0
          ? ' only because this parent sorts first in the group; a later parent scans every row before it)'
          : ')'),
    };
  }
  if (retornadas === null || (linhasDeIndice === null && linhasDeEntidade === null)) {
    return { ...base, veredicto: 'nao-provada', detalhe: 'the plan prints no read counters' };
  }
  const lidas = Math.max(linhasDeIndice ?? 0, linhasDeEntidade ?? 0);
  if (descartadasPeloPai > 0) {
    return {
      ...base,
      veredicto: 'varre-alem',
      detalhe: `read ${lidas} rows to return ${retornadas}, ${descartadasPeloPai} discarded by a parent Filter`,
    };
  }
  if (lidas <= retornadas + 1) {
    return {
      ...base,
      veredicto: 'contida',
      detalhe: `read ${lidas} rows for ${retornadas} returned`,
    };
  }
  // More rows than it returned. Inside the parent (a sort or filter over its
  // own documents) or beyond it? Only a bounded access node says which.
  const escopos = nos.map(escopoDoNo);
  if (escopos.length > 0 && escopos.every((e) => e !== null)) {
    const paiRe = nomeiaOPaiRe(pai);
    if (escopos.every((e) => e !== null && paiRe.test(e))) {
      return {
        ...base,
        veredicto: 'contida-com-sobra',
        detalhe:
          `read ${lidas} rows to return ${retornadas}, all inside ${pai} ` +
          '(a sort or filter over its own documents, not a scan beyond it)',
      };
    }
    return {
      ...base,
      veredicto: 'nao-provada',
      detalhe:
        `read ${lidas} rows to return ${retornadas}, bounded to ` +
        `${escopos.join(', ')}, which do not name ${pai}`,
    };
  }
  return {
    ...base,
    veredicto: 'varre-alem',
    detalhe: `read ${lidas} rows to return ${retornadas}, and no access is bounded to ${pai}`,
  };
}

/**
 * What one access node is bounded to, or null when it is not (or does not
 * say). Two shapes print a bound, both measured on `migracacao-teste`
 * (2026-12-04, `__planos__/*-do-pai.txt`):
 *  - an index scan of ONE parent prints `partition: /pedidos/<id>`;
 *  - a `TableScan` of one parent's subcollection prints
 *    `source: /pedidos/<id>/nfev4` and NO `partition:` line.
 * A group index prints neither, a group `TableScan` prints `source: **\/<sub>`,
 * and a root collection prints `partition: /` — all unbounded here.
 */
export function escopoDoNo(n: { partition: string | null; source: string | null }): string | null {
  if (n.partition !== null && n.partition !== '/') return n.partition;
  if (n.source !== null && !n.source.startsWith('**')) return n.source;
  return null;
}

/** How the probe prints a verdict. */
export const ROTULO: Readonly<Record<Veredicto, string>> = {
  contida: 'PASS',
  'contida-com-sobra': 'PASS*',
  'varre-o-grupo': 'FAIL',
  'varre-alem': 'FAIL',
  'nao-provada': 'UNPROVEN',
};

/* -------------------------------------------------------------------------- */
/*                                 The gate                                   */
/* -------------------------------------------------------------------------- */

/** One TARGET read, as the gate counts it (controls never gate). */
export interface ResultadoDoAlvo {
  /** No document of the subcollection anywhere: nothing to scan, nothing to judge. */
  vazio: boolean;
  /** The classic read's verdict; null when the explain was refused or printed no plan. */
  veredicto: Veredicto | null;
}

/**
 * The probe's exit code, which is what makes the same command the gate after a
 * fix:
 * - `1`: a target read scans beyond its parent;
 * - `2`: none does, but the run is INCOMPLETE — a target that has documents
 *   yielded no verdict (refused explain, no plan, no counters), or no target
 *   was measured at all. Proving nothing is not a pass;
 * - `0`: every measured target read stayed inside its parent (`contida` or
 *   `contida-com-sobra`).
 *
 * An EMPTY target does not block: with no document anywhere, the read has no
 * other parent to scan.
 */
export function codigoDeSaida(resultados: readonly ResultadoDoAlvo[]): 0 | 1 | 2 {
  const medidos = resultados.filter((r) => !r.vazio);
  const v = (r: ResultadoDoAlvo): Veredicto => r.veredicto ?? 'nao-provada';
  if (medidos.some((r) => v(r) === 'varre-o-grupo' || v(r) === 'varre-alem')) return 1;
  if (medidos.length === 0 || medidos.some((r) => v(r) === 'nao-provada')) return 2;
  return 0;
}

/* -------------------------------------------------------------------------- */
/*                                   CLI                                      */
/* -------------------------------------------------------------------------- */

export const REPETICOES_PADRAO = 3;

export interface OpcoesDaSonda {
  /** Target project, REQUIRED and matched against the service account (`migrationDb`). */
  projectId: string;
  serviceAccountPath: string | null;
  /** Classic `get()`s timed per read, sequentially. */
  repeticoes: number;
  /** Probe only these subcollection ids (`--only pagamentos,orderML`); null = all. */
  apenas: ReadonlySet<string> | null;
  /** Also print every plan on stdout (they are always written to `out/`). */
  imprimirPlanos: boolean;
}

const FLAGS_COM_VALOR = new Set(['project', 'service-account', 'reps', 'only']);
const FLAGS_BOOLEANAS = new Set(['plans']);
const FLAGS_CONHECIDAS = [...FLAGS_COM_VALOR, ...FLAGS_BOOLEANAS].map((f) => `--${f}`).join(', ');

/**
 * Parses the probe's flags. Anything unknown is an error, and so are `--apply`
 * and `--report-only`: the probe never writes, and accepting either would let
 * an operator believe it did something it cannot.
 *
 * @param conhecidas The subcollection ids the probe knows — `--only` must name
 *   some of them, so a typo cannot silently probe nothing.
 */
export function lerArgs(argv: readonly string[], conhecidas: readonly string[]): OpcoesDaSonda {
  const valores = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (token === '--apply' || token === '--report-only') {
      throw new MigrationArgError(`${token}: this probe only reads; it has no write mode.`);
    }
    if (!token.startsWith('--')) {
      throw new MigrationArgError(
        `unexpected argument "${token}"; known flags: ${FLAGS_CONHECIDAS}`,
      );
    }
    const nome = token.slice(2);
    if (!FLAGS_COM_VALOR.has(nome) && !FLAGS_BOOLEANAS.has(nome)) {
      const dica = nome.includes('=') ? ' (write `--flag value`, not `--flag=value`)' : '';
      throw new MigrationArgError(
        `unknown flag "${token}"${dica}; known flags: ${FLAGS_CONHECIDAS}`,
      );
    }
    if (valores.has(nome)) throw new MigrationArgError(`${token} given more than once.`);
    if (FLAGS_BOOLEANAS.has(nome)) {
      valores.set(nome, true);
      continue;
    }
    const valor = argv[i + 1];
    if (valor === undefined || valor.trim() === '' || valor.startsWith('--')) {
      throw new MigrationArgError(`${token} requires a value.`);
    }
    valores.set(nome, valor);
    i += 1;
  }

  const projectId = valores.get('project');
  if (typeof projectId !== 'string') {
    throw new MigrationArgError(
      '--project <id> is required (never inferred from the environment).',
    );
  }
  const sa = valores.get('service-account');
  const reps = valores.get('reps');
  let repeticoes = REPETICOES_PADRAO;
  if (typeof reps === 'string') {
    const n = Number(reps);
    if (!Number.isInteger(n) || n < 0) {
      throw new MigrationArgError(`--reps must be a non-negative integer, got "${reps}".`);
    }
    repeticoes = n;
  }
  let apenas: Set<string> | null = null;
  const only = valores.get('only');
  if (typeof only === 'string') {
    apenas = new Set();
    for (const parte of only.split(',').map((s) => s.trim())) {
      if (!conhecidas.includes(parte)) {
        throw new MigrationArgError(
          `--only: unknown subcollection "${parte}"; known: ${conhecidas.join(', ')}`,
        );
      }
      apenas.add(parte);
    }
  }
  return {
    projectId,
    serviceAccountPath: typeof sa === 'string' ? sa : null,
    repeticoes,
    apenas,
    imprimirPlanos: valores.get('plans') === true,
  };
}
