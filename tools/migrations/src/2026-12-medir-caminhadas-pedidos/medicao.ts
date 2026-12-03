import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { MigrationArgError } from '../runner';
import { candidatoAuditoria } from '../2026-08-ml-pedido-pago-audit/predicate';

/**
 * The pure half of the `medir:pedidos` probe (`medir.ts`): key ranges, the
 * census of the `pago` set, the plan verdicts and the timing arithmetic. No
 * Firestore here, so all of it is reachable from `vitest`.
 *
 * The probe exists to answer, with numbers, which of the proposed speed-ups for
 * the whole-`pedidos` walks are real (see `medir-caminhadas-pedidos.README.md`):
 * where a walk's time goes, whether a `where('estado','==','pago')` read can
 * replace ml-pedido-pago's key walk, and whether disjoint key ranges walk in
 * parallel at the same cost. It only ever READS.
 */

/* -------------------------------------------------------------------------- */
/*                                   CLI                                      */
/* -------------------------------------------------------------------------- */

/** The probe's sections, in the order `medir.ts` runs them. */
export const SECOES = ['ranges', 'pago', 'walk'] as const;
export type Secao = (typeof SECOES)[number];

export const DOCS_PADRAO = 30_000;
export const CANDIDATOS_PADRAO = 200;

export interface OpcoesMedicao {
  /** Target project, REQUIRED and matched against the service account (`migrationDb`). */
  projectId: string;
  serviceAccountPath: string | null;
  /** Cap on the documents each walk variant of section `walk` reads. */
  docs: number;
  /** ML-at-`pago` candidates section `pago` times: half sequential, half pooled. */
  candidatos: number;
  secoes: ReadonlySet<Secao>;
  /** Also print every plan on stdout (they are always written to `out/`). */
  imprimirPlanos: boolean;
}

const FLAGS_COM_VALOR = new Set(['project', 'service-account', 'docs', 'candidates', 'sections']);
const FLAGS_BOOLEANAS = new Set(['plans']);
const FLAGS_CONHECIDAS = [...FLAGS_COM_VALOR, ...FLAGS_BOOLEANAS].map((f) => `--${f}`).join(', ');

function inteiroPositivo(bruto: string, flag: string): number {
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < 1) {
    throw new MigrationArgError(`--${flag} must be a positive integer, got "${bruto}".`);
  }
  return n;
}

/**
 * Parses the probe's flags. Anything unknown is an error, and so are
 * `--apply` / `--report-only`: the probe never writes, and accepting either
 * would let an operator believe it did something it cannot.
 */
export function lerArgsMedicao(argv: readonly string[]): OpcoesMedicao {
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
  const docs = valores.get('docs');
  const candidatos = valores.get('candidates');
  const secoesBrutas = valores.get('sections');

  let secoes: Set<Secao> = new Set(SECOES);
  if (typeof secoesBrutas === 'string') {
    secoes = new Set();
    for (const parte of secoesBrutas.split(',').map((s) => s.trim())) {
      const secao = SECOES.find((s) => s === parte);
      if (secao === undefined) {
        throw new MigrationArgError(
          `--sections: unknown section "${parte}"; known: ${SECOES.join(', ')}`,
        );
      }
      secoes.add(secao);
    }
  }

  return {
    projectId,
    serviceAccountPath: typeof sa === 'string' ? sa : null,
    docs: typeof docs === 'string' ? inteiroPositivo(docs, 'docs') : DOCS_PADRAO,
    candidatos:
      typeof candidatos === 'string'
        ? inteiroPositivo(candidatos, 'candidates')
        : CANDIDATOS_PADRAO,
    secoes,
    imprimirPlanos: valores.get('plans') === true,
  };
}

/* -------------------------------------------------------------------------- */
/*                               Key ranges                                   */
/* -------------------------------------------------------------------------- */

/**
 * A half-open range of document ids, `[de, ate)`. `de: null` starts at the
 * first key, `ate: null` runs to the last, so a list built by
 * {@link faixasEntre} with open ends covers EVERY possible id, whatever its
 * format: correctness never depends on the ids being hex.
 *
 * ⚠️ Compared with JS `<`, which orders UTF-16 code units; Firestore orders
 * document ids by their UTF-8 bytes. The two agree on ASCII, which every
 * pedido id is (legacy: 64 lowercase hex; web: 20 base62).
 */
export interface FaixaDeChave {
  readonly de: string | null;
  readonly ate: string | null;
}

/**
 * The contiguous ranges `[de, b1), [b1, b2), …, [bn, ate)`. Refuses
 * boundaries that are empty, contain `/` (a document id cannot), or are not
 * strictly increasing inside `(de, ate)`: an out-of-order boundary would make
 * two ranges overlap (a document walked twice) or leave a gap (one walked
 * never).
 */
export function faixasEntre(
  de: string | null,
  ate: string | null,
  internas: readonly string[],
): FaixaDeChave[] {
  const pontos: Array<string | null> = [de, ...internas, ate];
  for (const b of internas) {
    if (b === '' || b.includes('/')) {
      throw new RangeError(`faixasEntre: "${b}" is not a document id.`);
    }
  }
  for (let i = 1; i < pontos.length; i += 1) {
    const a = pontos[i - 1] ?? null;
    const b = pontos[i] ?? null;
    if (a !== null && b !== null && !(a < b)) {
      throw new RangeError(`faixasEntre: boundaries must increase strictly; "${a}" ≥ "${b}".`);
    }
  }
  const out: FaixaDeChave[] = [];
  for (let i = 1; i < pontos.length; i += 1) {
    out.push({ de: pontos[i - 1] ?? null, ate: pontos[i] ?? null });
  }
  return out;
}

/** `'1'` … `'f'`: fifteen boundaries, sixteen ranges by the id's first hex digit. */
export const FRONTEIRAS_HEX = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
] as const;

/** The sixteen ranges a parallel walk of `pedidos` would split the key space into. */
export function faixasHex(): FaixaDeChave[] {
  return faixasEntre(null, null, FRONTEIRAS_HEX);
}

export function contemChave(faixa: FaixaDeChave, id: string): boolean {
  return (faixa.de === null || id >= faixa.de) && (faixa.ate === null || id < faixa.ate);
}

export function rotuloFaixa(faixa: FaixaDeChave): string {
  return `[${faixa.de === null ? '−∞' : `"${faixa.de}"`}, ${faixa.ate === null ? '+∞' : `"${faixa.ate}"`})`;
}

/**
 * Section `walk` gives every variant its OWN slice of the key space, so no
 * variant reads rows an earlier one already pulled into a server cache: four
 * sequential slices of three hex digits each (≈ 3/16 of the collection,
 * ≈ 32k pedidos on the 2026-12-03 copy, which covers the default
 * `--docs 30000`), and a fifth slice for the parallel variant.
 */
export const FATIAS_SEQUENCIAIS: readonly FaixaDeChave[] = faixasEntre(null, 'c', ['3', '6', '9']);

/** The parallel variant's slice, `["c", "f")`, cut into 16 ranges of three second digits each. */
export const FATIA_PARALELA: FaixaDeChave = { de: 'c', ate: 'f' };
export const FRONTEIRAS_DA_FATIA_PARALELA = [
  'c3',
  'c6',
  'c9',
  'cc',
  'cf',
  'd2',
  'd5',
  'd8',
  'db',
  'de',
  'e1',
  'e4',
  'e7',
  'ea',
  'ed',
] as const;

export function faixasDaFatiaParalela(): FaixaDeChave[] {
  return faixasEntre(FATIA_PARALELA.de, FATIA_PARALELA.ate, FRONTEIRAS_DA_FATIA_PARALELA);
}

/* -------------------------------------------------------------------------- */
/*                             Census of `pago`                               */
/* -------------------------------------------------------------------------- */

export type FormatoId = 'hex64' | 'base62x20' | 'outro';

/** Legacy ids are sha256 hex (`Pedido.generateUid`, `modelAutoId`); web ids are Firestore auto-ids. */
export function classificarId(id: string): FormatoId {
  if (/^[0-9a-f]{64}$/.test(id)) return 'hex64';
  if (/^[0-9A-Za-z]{20}$/.test(id)) return 'base62x20';
  return 'outro';
}

/**
 * How a pedido spells its ML conta ref. `canonica` and `nua` are the two
 * spellings `detectarPedidoMl` calls `grafiaExata`; an equality query has to
 * name each one separately, so "grafia tolerada = 0" alone does not prove that
 * a canonical-only query is complete.
 */
export type GrafiaRef = 'canonica' | 'nua' | 'tolerada';

export function classificarGrafia(ref: unknown, contaId: string): GrafiaRef {
  if (ref === `documents/integracao/${contaId}`) return 'canonica';
  if (ref === `integracao/${contaId}`) return 'nua';
  return 'tolerada';
}

/** The ref value an equality query must name for a spelling. */
export function refDaGrafia(contaId: string, grafia: 'canonica' | 'nua'): string {
  return grafia === 'canonica' ? `documents/integracao/${contaId}` : `integracao/${contaId}`;
}

/**
 * The stored type of `ehSaida`, as a PROJECTED read sees it: a field the
 * document lacks reads `undefined`. An equality on `true` or `false` matches
 * neither `ausente`, `nulo` nor `outro`.
 */
export type TipoEhSaida = 'true' | 'false' | 'ausente' | 'nulo' | 'outro';

export function tipoEhSaida(valor: unknown): TipoEhSaida {
  if (valor === true) return 'true';
  if (valor === false) return 'false';
  if (valor === undefined) return 'ausente';
  if (valor === null) return 'nulo';
  return 'outro';
}

/** One (conta, ehSaida, spelling) equality bucket: `<conta>|<true|false>|<canonica|nua>`. */
export function chaveDeBalde(
  contaId: string,
  ehSaida: boolean,
  grafia: 'canonica' | 'nua',
): string {
  return `${contaId}|${String(ehSaida)}|${grafia}`;
}

/** Every bucket the per-conta equality proposal would have to query. */
export function baldesDaProposta(idsMl: Iterable<string>): string[] {
  const out: string[] = [];
  for (const conta of [...idsMl].sort()) {
    for (const ehSaida of [true, false]) {
      for (const grafia of ['canonica', 'nua'] as const)
        out.push(chaveDeBalde(conta, ehSaida, grafia));
    }
  }
  return out;
}

export interface CensoPago {
  /** Rows the `estado == 'pago'` read returned. */
  total: number;
  /**
   * Returned rows the audit's own in-memory first test (`estado !== pago`)
   * would REJECT. Must be 0: it is the proof that the query and the test agree.
   */
  foraDoPago: number;
  formatosId: Record<FormatoId, number>;
  /** ML-at-`pago` candidates (`candidatoAuditoria` ≠ null), in input order. */
  candidatos: string[];
  ehSaida: Record<TipoEhSaida, number>;
  grafia: Record<GrafiaRef, number>;
  porConta: Map<string, number>;
  /** Candidates per equality bucket ({@link chaveDeBalde}); the rest are unreachable. */
  baldes: Map<string, number>;
  /** Candidates NO bucket reaches: `ehSaida` not boolean, or a tolerated spelling. */
  inalcancaveis: number;
  /** Candidates a CANONICAL-spelling-only query misses: the above plus every bare spelling. */
  inalcancaveisSoCanonica: number;
}

export interface LinhaDoPago {
  id: string;
  dados: Record<string, unknown>;
}

/**
 * Census of the rows `where('estado','==','pago')` returned: which of them the
 * audit would take as candidates (through `candidatoAuditoria` itself, so the
 * probe and the audit share ONE definition), and how many of those an
 * `(ehSaida, integracaoPedidoOuterRef, estado)` equality per conta could reach.
 */
export function censoDoPago(linhas: Iterable<LinhaDoPago>, idsMl: ReadonlySet<string>): CensoPago {
  const censo: CensoPago = {
    total: 0,
    foraDoPago: 0,
    formatosId: { hex64: 0, base62x20: 0, outro: 0 },
    candidatos: [],
    ehSaida: { true: 0, false: 0, ausente: 0, nulo: 0, outro: 0 },
    grafia: { canonica: 0, nua: 0, tolerada: 0 },
    porConta: new Map(),
    baldes: new Map(),
    inalcancaveis: 0,
    inalcancaveisSoCanonica: 0,
  };
  for (const { id, dados } of linhas) {
    censo.total += 1;
    censo.formatosId[classificarId(id)] += 1;
    if (dados.estado !== ESTADO_PEDIDO.pago) censo.foraDoPago += 1;
    const deteccao = candidatoAuditoria(dados, idsMl);
    if (deteccao === null) continue;
    censo.candidatos.push(id);
    const tipo = tipoEhSaida(dados.ehSaida);
    const grafia = classificarGrafia(dados.integracaoPedidoOuterRef, deteccao.contaId);
    censo.ehSaida[tipo] += 1;
    censo.grafia[grafia] += 1;
    censo.porConta.set(deteccao.contaId, (censo.porConta.get(deteccao.contaId) ?? 0) + 1);
    const booleano = tipo === 'true' || tipo === 'false';
    if (!booleano || grafia === 'tolerada') {
      censo.inalcancaveis += 1;
      censo.inalcancaveisSoCanonica += 1;
      continue;
    }
    if (grafia === 'nua') censo.inalcancaveisSoCanonica += 1;
    const chave = chaveDeBalde(deteccao.contaId, tipo === 'true', grafia);
    censo.baldes.set(chave, (censo.baldes.get(chave) ?? 0) + 1);
  }
  return censo;
}

export interface DiferencaDeBalde {
  balde: string;
  esperado: number;
  contado: number;
}

/**
 * Buckets where Firestore's `count()` disagrees with the census. Over the union
 * of both key sets, so a bucket only one side has is a difference too.
 */
export function compararBaldes(
  esperado: ReadonlyMap<string, number>,
  contado: ReadonlyMap<string, number>,
): DiferencaDeBalde[] {
  const chaves = [...new Set([...esperado.keys(), ...contado.keys()])].sort();
  return chaves
    .map((balde) => ({
      balde,
      esperado: esperado.get(balde) ?? 0,
      contado: contado.get(balde) ?? 0,
    }))
    .filter((d) => d.esperado !== d.contado);
}

/* -------------------------------------------------------------------------- */
/*                               Plan verdicts                                */
/* -------------------------------------------------------------------------- */

/** Enterprise's per-query memory cap (Firestore quotas page). A sort past it fails the query. */
export const LIMITE_DE_MEMORIA_DA_CONSULTA = 128 * 1024 * 1024;

/**
 * What `medir.ts` extracts from one Enterprise plan with the shared readers in
 * `apps/mercado-livre/lib/firebase/explainPlan.mjs`. Every count is `null` when
 * the plan does not print it.
 */
export interface ResumoDoPlano {
  /** `indicesUsados`: every index an access node rides, in plan order. */
  indices: readonly string[];
  /** Identifier-less scans over the ROOT partition (`scansSemIdentificador().cheios`): full scans. */
  scansCheios: number;
  /** Identifier-less scans over ONE partition, e.g. a single parent's subcollection. */
  scansPorParticao: number;
  resultados: number | null;
  linhasDeIndice: number | null;
  linhasDeEntidade: number | null;
  bytesLidos: number | null;
  unidadesDeLeitura: number | null;
  picoDeMemoria: number | null;
}

export interface VeredictoDeConsulta {
  /** Reasons the plan FAILS what the proposal depends on. Empty = PASS. */
  motivos: string[];
  /** Worth reading, but not a failure. */
  avisos: string[];
}

/**
 * An equality query that must be served by one index and read nothing beyond
 * its own result: rides `indiceEsperado`, no full scan, at most one index row
 * per returned row (+1 for the end-of-range probe).
 */
export function julgarConsultaIndexada(
  r: ResumoDoPlano,
  indiceEsperado: RegExp,
  rotuloIndice: string,
): VeredictoDeConsulta {
  const motivos: string[] = [];
  const avisos: string[] = [];
  if (!r.indices.some((i) => indiceEsperado.test(i))) {
    motivos.push(
      `does not ride ${rotuloIndice}; rides ${r.indices.length === 0 ? 'no index' : r.indices.join(' | ')}`,
    );
  }
  if (r.scansCheios > 0)
    motivos.push(`${r.scansCheios} identifier-less scan(s) of the root partition (a full scan)`);
  if (r.resultados === null || r.linhasDeIndice === null) {
    motivos.push('the plan prints no `results returned` / `index row scanned` header: unproven');
  } else if (r.linhasDeIndice > r.resultados + 1) {
    motivos.push(
      `read ${r.linhasDeIndice} index rows to return ${r.resultados}: the read is not confined to its result`,
    );
  }
  return { motivos, avisos };
}

/**
 * The `estado == 'pago'` read, UNPAGED: {@link julgarConsultaIndexada} plus the
 * memory its one sort by key needs. No estado index ends in `__name__` on
 * Enterprise, so key order costs a sort over the whole `pago` set; above half
 * of the 128 MiB cap, Step 2 should read it by key range instead.
 *
 * The proxy sorts FULL documents (it cannot carry the `select`), so its peak is
 * an upper bound on the projected read's.
 */
export function julgarConsultaDoPago(
  r: ResumoDoPlano,
  indiceEsperado: RegExp,
): VeredictoDeConsulta {
  const v = julgarConsultaIndexada(r, indiceEsperado, 'an estado-led index');
  if (r.picoDeMemoria === null) {
    v.avisos.push('the plan prints no `request peak memory usage`: the 128 MiB margin is unknown');
  } else if (r.picoDeMemoria > LIMITE_DE_MEMORIA_DA_CONSULTA / 2) {
    v.avisos.push(
      `peak memory ${formatarBytes(r.picoDeMemoria)} is over half the 128 MiB per-query cap: ` +
        'read the pago set by key range rather than in one query',
    );
  }
  return v;
}

export type VeredictoPorPai = 'contida' | 'varre-alem' | 'nao-provada';

/**
 * One pedido's subcollection read (`pedidos/<id>/pagamentos`, …). `contida`
 * when it scans nothing beyond the parent's own rows; `varre-alem` when it
 * full-scans or reads more rows than it returns: then every candidate read
 * costs a scan, and a pool of 16 multiplies it.
 */
export function julgarLeituraPorPai(r: ResumoDoPlano): {
  veredicto: VeredictoPorPai;
  detalhe: string;
} {
  if (r.scansCheios > 0) {
    return { veredicto: 'varre-alem', detalhe: 'an identifier-less scan of the root partition' };
  }
  if (r.resultados === null || (r.linhasDeIndice === null && r.linhasDeEntidade === null)) {
    return { veredicto: 'nao-provada', detalhe: 'the plan prints no read counters' };
  }
  const lidas = Math.max(r.linhasDeIndice ?? 0, r.linhasDeEntidade ?? 0);
  if (lidas > r.resultados + 1) {
    return { veredicto: 'varre-alem', detalhe: `read ${lidas} rows to return ${r.resultados}` };
  }
  return { veredicto: 'contida', detalhe: `read ${lidas} rows for ${r.resultados} returned` };
}

/* -------------------------------------------------------------------------- */
/*                                  Timing                                    */
/* -------------------------------------------------------------------------- */

/** Nearest-rank percentile, `p` in (0, 100]; `null` for no samples. */
export function percentil(valores: readonly number[], p: number): number | null {
  if (!(p > 0 && p <= 100)) throw new RangeError(`percentil: p must be in (0, 100], got ${p}.`);
  if (valores.length === 0) return null;
  const ordenados = [...valores].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * ordenados.length);
  return ordenados[rank - 1] ?? null;
}

export interface MedidaDeCaminhada {
  variante: string;
  docs: number;
  paginas: number;
  ms: number;
  msPorPagina: number[];
  bytes: number;
}

export interface ResumoDeCaminhada {
  docsPorSegundo: number;
  p50: number | null;
  p95: number | null;
  /** The whole collection at this rate, in ms. */
  estimativaMs: number | null;
}

/**
 * A walk variant's own time: wall clock minus the probe's sizing CPU, which is
 * subtracted ONLY for a sequential walk, where no read is in flight while it
 * runs. Under concurrency one worker's sizing overlaps other workers' reads, so
 * subtracting it removes real read latency: reads of 100 and 200 ms, each
 * followed by 40 ms of sizing, end at ≈ 240 ms, and subtracting 80 reports
 * 160 ms, under the 200 ms the reads alone need (Codex review, #2304). A
 * concurrent variant therefore sizes after its timer stops, and reporting CPU
 * for one is refused rather than silently flattering the parallel numbers.
 */
export function tempoDaCaminhada(paredeMs: number, cpuMs: number, concorrencia: number): number {
  if (concorrencia > 1 && cpuMs > 0) {
    throw new RangeError(
      `tempoDaCaminhada: ${cpuMs} ms of sizing inside a ${concorrencia}-worker walk overlaps ` +
        'its reads and cannot be subtracted; size after the timer stops.',
    );
  }
  return paredeMs - cpuMs;
}

export function resumirCaminhada(
  m: MedidaDeCaminhada,
  totalDaColecao: number | null,
): ResumoDeCaminhada {
  const docsPorSegundo = m.ms > 0 ? (m.docs * 1000) / m.ms : 0;
  return {
    docsPorSegundo,
    p50: percentil(m.msPorPagina, 50),
    p95: percentil(m.msPorPagina, 95),
    estimativaMs:
      totalDaColecao !== null && m.docs > 0 ? Math.round((m.ms * totalDaColecao) / m.docs) : null,
  };
}

/* -------------------------------------------------------------------------- */
/*                                   Size                                     */
/* -------------------------------------------------------------------------- */

function bytesUtf8(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

/**
 * A value's size by Firestore's documented storage-size rules — string = UTF-8
 * bytes + 1, number / Timestamp 8, boolean / null 1, GeoPoint 16, reference =
 * its path, map = Σ (key + 1 + value), array = Σ value — enough to compare what
 * a projection saves. Recognises the SDK types by shape, so it stays pure.
 */
export function tamanhoAproximado(valor: unknown, vistos: WeakSet<object> = new WeakSet()): number {
  if (valor === undefined) return 0;
  if (valor === null) return 1;
  if (typeof valor === 'string') return bytesUtf8(valor) + 1;
  if (typeof valor === 'number' || typeof valor === 'bigint') return 8;
  if (typeof valor === 'boolean') return 1;
  if (typeof valor !== 'object') return 0;
  if (vistos.has(valor)) return 0;
  vistos.add(valor);
  if (valor instanceof Uint8Array) return valor.byteLength;
  if (Array.isArray(valor)) {
    return valor.reduce<number>((soma, v) => soma + tamanhoAproximado(v, vistos), 0);
  }
  const obj = valor as Record<string, unknown>;
  if (typeof obj.toMillis === 'function' && typeof obj.seconds === 'number') return 8;
  if (typeof obj.latitude === 'number' && typeof obj.longitude === 'number') return 16;
  if (typeof obj.path === 'string' && 'firestore' in obj) return bytesUtf8(obj.path) + 1;
  let soma = 0;
  for (const [k, v] of Object.entries(obj)) soma += bytesUtf8(k) + 1 + tamanhoAproximado(v, vistos);
  return soma;
}

/** Document size by the same rules: name (Σ segment + 1, + 16) + fields + 32. */
export function tamanhoDoDocumento(caminho: string, dados: Record<string, unknown>): number {
  const nome = caminho.split('/').reduce((soma, seg) => soma + bytesUtf8(seg) + 1, 0) + 16;
  return nome + tamanhoAproximado(dados) + 32;
}

export function formatarBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function formatarMs(ms: number | null): string {
  if (ms === null) return '-';
  if (ms < 10_000) return `${Math.round(ms)} ms`;
  if (ms < 120_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}

/** Left-aligned columns, two spaces apart. */
export function formatarTabela(linhas: readonly (readonly string[])[]): string {
  const larguras: number[] = [];
  for (const l of linhas) {
    l.forEach((c, i) => {
      larguras[i] = Math.max(larguras[i] ?? 0, c.length);
    });
  }
  return linhas
    .map((l) => l.map((c, i) => (i === l.length - 1 ? c : c.padEnd(larguras[i] ?? 0))).join('  '))
    .join('\n');
}
