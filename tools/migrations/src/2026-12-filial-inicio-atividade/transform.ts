/**
 * Pure transform for the filial start-of-activity backfill (#1562). No
 * Firestore here — see `migrate.ts` for the IO and
 * `tools/migrations/filial-inicio-atividade.README.md` for the runbook.
 *
 * The VALUE does not come from the documents: the legacy corpus never recorded
 * when a company started trading (no filial, empresa or config doc in `.old`
 * carries it, and the legacy app never called a CNPJ API). It comes from an
 * OPERATOR FILE — the matriz's data de abertura on the cartão CNPJ, confirmed
 * by the accountant — keyed by CNPJ ROOT, because RBT12 belongs to the legal
 * entity: every filial of one root gets the same date.
 */
import { raizCnpj } from '@delfrance/core/documents';
import { dataCivilSchema } from '@delfrance/schemas';

/** The script's name: the `out/` file prefix and the `migrate:` script suffix. */
export const NOME = 'filial-inicio-atividade';

/** The one field this script writes. */
export const CAMPO = 'inicioAtividade';

/**
 * Every field the plan reads, and therefore the walk's projection.
 *
 * ⚠️ `inicioAtividade` MUST be here: a projection without it would read every
 * filial as "absent" and WRITE over a date an operator had already corrected
 * in the form. `transform.test.ts` pins that the plan reads nothing else.
 */
export const CAMPOS_LIDOS = ['cnpj', 'razaoSocial', CAMPO] as const;

/** One row of the operator file, after validation. */
export interface EntradaDoMapa {
  /** The 8-character CNPJ root — the company. */
  readonly raiz: string;
  /** `YYYY-MM-DD`, or `null` = "not known yet" (the root is left alone). */
  readonly inicioAtividade: string | null;
  /** Where the date came from — the audit trail of a fiscal input. */
  readonly fonte: string;
}

/** The validated operator file, by root. */
export type Mapa = ReadonlyMap<string, EntradaDoMapa>;

/**
 * The operator file is wrong. Carries EVERY problem found, not the first, so a
 * file with three typos costs one round trip to the accountant instead of
 * three.
 */
export class MapaInvalidoError extends Error {
  constructor(readonly problemas: readonly string[]) {
    super(`mapa inválido:\n  - ${problemas.join('\n  - ')}`);
    this.name = 'MapaInvalidoError';
  }
}

const RAIZ = /^[0-9A-Z]{8}$/;

/**
 * Keys a row may carry. `filiais` is the informational list the `--report-only`
 * template ships with, so a filled-in template reads back as-is. Anything else
 * is refused: a misspelt `inicioAtividad` would otherwise be a row with no
 * date, silently skipped.
 */
const CHAVES = new Set(['raiz', 'inicioAtividade', 'fonte', 'filiais']);

/**
 * Validate the operator file.
 *
 * An ARRAY of rows, not an object keyed by root: `JSON.parse` keeps the LAST
 * of two equal keys without a word, so an object would let a duplicate root
 * overwrite the first date silently. As an array, the duplicate is visible and
 * refused.
 *
 * Per row:
 * - `raiz`: exactly 8 characters `[0-9A-Z]` — the root, never a full CNPJ. A
 *   full CNPJ invites the BRANCH's own opening date, which is not the company's;
 * - `inicioAtividade`: present (a missing key is a typo, not "unknown"), either
 *   `null` or a real `YYYY-MM-DD` no later than `hoje`;
 * - `fonte`: a non-empty string whenever a date is given.
 *
 * `hoje` is a parameter, not a clock read — the module stays pure.
 */
export function lerMapa(json: unknown, hoje: string): Mapa {
  const problemas: string[] = [];
  if (!Array.isArray(json)) {
    throw new MapaInvalidoError([
      'o arquivo deve ser um ARRAY de { raiz, inicioAtividade, fonte }',
    ]);
  }
  const mapa = new Map<string, EntradaDoMapa>();
  json.forEach((linha: unknown, i) => {
    const onde = `linha ${i + 1}`;
    if (typeof linha !== 'object' || linha === null || Array.isArray(linha)) {
      problemas.push(`${onde}: não é um objeto`);
      return;
    }
    const row = linha as Record<string, unknown>;
    for (const k of Object.keys(row)) {
      if (!CHAVES.has(k)) problemas.push(`${onde}: chave desconhecida "${k}"`);
    }

    const { raiz, fonte } = row;
    if (typeof raiz !== 'string' || !RAIZ.test(raiz)) {
      problemas.push(
        `${onde}: raiz deve ter 8 caracteres [0-9A-Z] (recebido ${JSON.stringify(raiz)})`,
      );
      return;
    }
    const aqui = `${onde} (raiz ${raiz})`;
    if (mapa.has(raiz)) {
      problemas.push(`${aqui}: raiz repetida`);
      return;
    }

    if (!Object.hasOwn(row, 'inicioAtividade')) {
      problemas.push(`${aqui}: falta inicioAtividade (use null para "ainda não sei")`);
      return;
    }
    const data = row.inicioAtividade;
    if (data === null) {
      mapa.set(raiz, {
        raiz,
        inicioAtividade: null,
        fonte: typeof fonte === 'string' ? fonte : '',
      });
      return;
    }
    if (typeof data !== 'string' || !dataCivilSchema.safeParse(data).success) {
      problemas.push(
        `${aqui}: inicioAtividade não é uma data YYYY-MM-DD real (${JSON.stringify(data)})`,
      );
      return;
    }
    // Lexicographic order IS chronological order for a canonical YYYY-MM-DD.
    if (data > hoje) {
      problemas.push(`${aqui}: inicioAtividade ${data} está no futuro (hoje é ${hoje})`);
      return;
    }
    if (typeof fonte !== 'string' || fonte.trim() === '') {
      problemas.push(`${aqui}: fonte é obrigatória quando há data (ex.: "cartão CNPJ da matriz")`);
      return;
    }
    mapa.set(raiz, { raiz, inicioAtividade: data, fonte: fonte.trim() });
  });

  if (problemas.length > 0) throw new MapaInvalidoError(problemas);
  return mapa;
}

/** What the plan decided for one filial. Every value reaches the `out/` log. */
export const VEREDITO = {
  /** CNPJ unreadable — no root, so no company to look the date up for. */
  semRaiz: 'sem-raiz',
  /** The root is not in the file, or the file says `null` for it. */
  semData: 'sem-data',
  /** No date stored and the file has one → **write**. */
  ausente: 'ausente',
  /** Already the file's date — the idempotence. */
  jaIgual: 'ja-igual',
  /**
   * A DIFFERENT date is stored. Never overwritten: someone set it, and the
   * filial form is where a correction goes. Reported so the operator can
   * reconcile the file and the register.
   */
  divergente: 'divergente',
} as const satisfies Record<string, string>;

export type Veredito = (typeof VEREDITO)[keyof typeof VEREDITO];

export type PlanoDaFilial =
  | {
      readonly acao: 'gravar';
      readonly veredito: typeof VEREDITO.ausente;
      readonly raiz: string;
      readonly para: string;
    }
  | {
      readonly acao: 'pular';
      readonly veredito: Exclude<Veredito, typeof VEREDITO.ausente>;
      readonly raiz: string | null;
      /** The value that stays: the stored one, or the file's when it matched. */
      readonly valor: unknown;
    };

/**
 * Decide one filial from its (projected) document and the validated file.
 *
 * ⚠️ "Absent" is a MISSING key or `null` — both read as `null` through
 * `filialSchema`'s `.nullable().default(null)`, and both mean nobody informed
 * it. Any other stored value, a non-string included, is somebody's data and is
 * `divergente`, never overwritten.
 */
export function planInicioAtividade(data: unknown, mapa: Mapa): PlanoDaFilial {
  const doc =
    typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  const raiz = raizCnpj(typeof doc.cnpj === 'string' ? doc.cnpj : null);
  if (raiz === null) {
    return { acao: 'pular', veredito: VEREDITO.semRaiz, raiz: null, valor: doc.cnpj ?? null };
  }

  const atual = doc[CAMPO] ?? null;
  const entrada = mapa.get(raiz);
  if (entrada === undefined || entrada.inicioAtividade === null) {
    return { acao: 'pular', veredito: VEREDITO.semData, raiz, valor: atual };
  }
  if (atual === null) {
    return { acao: 'gravar', veredito: VEREDITO.ausente, raiz, para: entrada.inicioAtividade };
  }
  if (atual === entrada.inicioAtividade) {
    return { acao: 'pular', veredito: VEREDITO.jaIgual, raiz, valor: atual };
  }
  return { acao: 'pular', veredito: VEREDITO.divergente, raiz, valor: atual };
}

/** The patch for a `gravar` plan — one field, nothing else. */
export function patchDe(para: string): Record<string, unknown> {
  return { [CAMPO]: para };
}

/**
 * Roots the file gives a date for that NO filial carries — almost always a
 * typo in the root, which would otherwise leave the intended company without
 * its date and say nothing.
 */
export function raizesSemFilial(mapa: Mapa, raizesVistas: ReadonlySet<string>): string[] {
  return [...mapa.values()]
    .filter((e) => e.inicioAtividade !== null && !raizesVistas.has(e.raiz))
    .map((e) => e.raiz)
    .sort();
}

/** One filial as the `--report-only` census and template list it. */
export interface FilialDoCenso {
  readonly id: string;
  readonly razaoSocial: string | null;
  readonly cnpj: string | null;
  readonly inicioAtividade: unknown;
}

/**
 * The fill-in template `--report-only` writes for the accountant: one row per
 * root, `inicioAtividade: null` and an empty `fonte`, with the root's filiais
 * listed for context. `lerMapa` reads a filled-in copy back unchanged.
 *
 * Filiais without a readable CNPJ cannot be keyed by root, so they are
 * returned apart — the operator fixes their CNPJ in the form first.
 */
export function modeloDoMapa(filiais: readonly FilialDoCenso[]): {
  readonly modelo: ReadonlyArray<{
    readonly raiz: string;
    readonly inicioAtividade: null;
    readonly fonte: string;
    readonly filiais: ReadonlyArray<{
      readonly id: string;
      readonly razaoSocial: string | null;
      readonly cnpj: string | null;
      readonly inicioAtividadeAtual: unknown;
    }>;
  }>;
  readonly semRaiz: readonly FilialDoCenso[];
} {
  const porRaiz = new Map<string, FilialDoCenso[]>();
  const semRaiz: FilialDoCenso[] = [];
  for (const f of filiais) {
    const raiz = raizCnpj(f.cnpj);
    if (raiz === null) {
      semRaiz.push(f);
      continue;
    }
    porRaiz.set(raiz, [...(porRaiz.get(raiz) ?? []), f]);
  }
  const modelo = [...porRaiz.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([raiz, lista]) => ({
      raiz,
      inicioAtividade: null,
      fonte: '',
      filiais: lista.map((f) => ({
        id: f.id,
        razaoSocial: f.razaoSocial,
        cnpj: f.cnpj,
        inicioAtividadeAtual: f.inicioAtividade ?? null,
      })),
    }));
  return { modelo, semRaiz };
}
