import { INTEGRACAO_TIPO, INTEGRACAO_TIPO_LABELS } from '@delfrance/schemas';

/**
 * Pure decision for the `integracao.nome` census (#1957 step 2). No Firestore
 * here: `audit.ts` does the I/O, and `tools/migrations/integracao-nome-audit.README.md`
 * is the runbook.
 *
 * ## Why only `ausente` hides a conta
 *
 * The channel enumerations (`listarContasLojaIntegrada`, `listarContasAmazon`) and
 * the web list (`integracaoMeta.defaultQuery`) all order by `nome`, and a
 * classic Firestore `orderBy` drops every document that LACKS the field. It
 * keeps a document whose `nome` is `null`, `''` or of another type, because
 * the field is there. So `ausente` is the bucket that makes a conta invisible.
 * The other three stay visible but fail `integracaoSchema.nome`
 * (`z.string().min(1).max(255)`), so the web form will not save the conta, and
 * the `int_frete` sync counts the name as missing.
 *
 * ## Where the rule stops
 *
 * - Presence is tested with `Object.hasOwn`, not truthiness: `nome: ''` is
 *   `vazio`, never `ausente`.
 * - `vazio` is exactly `''`. There is no trim, because the schema's `min(1)`
 *   does not trim either, so `' '` is `ok`.
 * - Only `null` is `nulo`. Any other non-string value, `undefined` included,
 *   is `nao-texto`.
 *
 * The module reads `tipo` and `nome` and no other field. The audit's walk is
 * projected to the same two (`CAMPOS_LIDOS`), so the legacy `token_id`
 * credential on these documents never reaches this process.
 */

export const CAMPO_NOME = 'nome';

/** The projection of the walk: the only fields this census reads. */
export const CAMPOS_LIDOS = ['tipo', CAMPO_NOME] as const;

export const BUCKETS_NOME = ['ok', 'ausente', 'nulo', 'vazio', 'nao-texto'] as const;
export type BucketNome = (typeof BUCKETS_NOME)[number];

export interface ClassificacaoNome {
  readonly bucket: BucketNome;
  /** The document's `tipo` when it is a finite number, else `null`. */
  readonly tipo: number | null;
}

/** Classify one `integracao` document's `nome`. Total: any input gets a bucket. */
export function classificarNome(data: unknown): ClassificacaoNome {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { bucket: 'ausente', tipo: null };
  }
  const doc = data as Record<string, unknown>;
  const tipo = typeof doc.tipo === 'number' && Number.isFinite(doc.tipo) ? doc.tipo : null;

  if (!Object.hasOwn(doc, CAMPO_NOME)) return { bucket: 'ausente', tipo };
  const nome = doc[CAMPO_NOME];
  if (nome === null) return { bucket: 'nulo', tipo };
  if (typeof nome !== 'string') return { bucket: 'nao-texto', tipo };
  if (nome === '') return { bucket: 'vazio', tipo };
  return { bucket: 'ok', tipo };
}

/**
 * The JSONL reason for a document that is not `ok`, or `null` when there is
 * nothing to report. `nome-ausente` hides the conta; `nome-invalido` does not.
 */
export function motivoDoBucket(bucket: BucketNome): 'nome-ausente' | 'nome-invalido' | null {
  if (bucket === 'ok') return null;
  return bucket === 'ausente' ? 'nome-ausente' : 'nome-invalido';
}

export type ChaveTipo = number | 'desconhecido';
export type ContagemPorBucket = Record<BucketNome, number>;

function contagemVazia(): ContagemPorBucket {
  return { ok: 0, ausente: 0, nulo: 0, vazio: 0, 'nao-texto': 0 };
}

/** Count the classified documents per `tipo` (`'desconhecido'` when it is not a number) and bucket. */
export function contarPorTipo(
  resultados: Iterable<ClassificacaoNome>,
): Map<ChaveTipo, ContagemPorBucket> {
  const contagem = new Map<ChaveTipo, ContagemPorBucket>();
  for (const { bucket, tipo } of resultados) {
    const chave: ChaveTipo = tipo ?? 'desconhecido';
    const linha = contagem.get(chave) ?? contagemVazia();
    linha[bucket] += 1;
    contagem.set(chave, linha);
  }
  return contagem;
}

/** How many documents of this `tipo` lack the `nome` field: the ones an `orderBy('nome')` drops. */
export function semCampoNome(
  contagem: ReadonlyMap<ChaveTipo, ContagemPorBucket>,
  tipo: number,
): number {
  return contagem.get(tipo)?.ausente ?? 0;
}

function rotuloDoTipo(chave: ChaveTipo): string {
  if (chave === 'desconhecido') return 'desconhecido';
  const rotulo = (INTEGRACAO_TIPO_LABELS as Record<number, string | undefined>)[chave];
  return rotulo === undefined ? String(chave) : `${chave} ${rotulo}`;
}

/**
 * The `--report-only` output: a table of tipo × bucket, then the two gate lines.
 * The #1957 gate is the Loja Integrada `ausente` count; Amazon has the same
 * exposure and gets its own line.
 */
export function linhasDoRelatorio(
  contagem: ReadonlyMap<ChaveTipo, ContagemPorBucket>,
  docsScanned: number,
): string[] {
  const linhas = [
    `[integracao-nome-audit] REPORT — ${docsScanned} doc(s) integracao`,
    `  ${'tipo'.padEnd(22)}${BUCKETS_NOME.map((b) => b.padStart(11)).join('')}`,
  ];
  const chaves = [...contagem.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === 'desconhecido') return 1;
    if (b === 'desconhecido') return -1;
    return a - b;
  });
  for (const chave of chaves) {
    const linha = contagem.get(chave) ?? contagemVazia();
    linhas.push(
      `  ${rotuloDoTipo(chave).padEnd(22)}${BUCKETS_NOME.map((b) => String(linha[b]).padStart(11)).join('')}`,
    );
  }
  const li = INTEGRACAO_TIPO.lojaIntegrada;
  const amazon = INTEGRACAO_TIPO.amazon;
  linhas.push(
    `GATE #1957 — tipo ${li} (Loja Integrada) sem campo nome: ${semCampoNome(contagem, li)} (deve ser 0)`,
    `tipo ${amazon} (Amazon) sem campo nome: ${semCampoNome(contagem, amazon)} (deve ser 0)`,
  );
  return linhas;
}
