import { idRefSchema, outerRefLooseSchema, outerRefSchema } from '@delfrance/schemas';

/**
 * Zod introspection for `outer-ref-formato` — kept apart from `transform.ts`,
 * which never looks at a schema.
 *
 * Two jobs:
 *  1. {@link camposBloqueados} — the write GATE. A field whose CURRENT schema
 *     rejects the canonical form is counted by the report but never written:
 *     writing `documents/arquivos/<id>` into a field still typed `idRefSchema`
 *     would store a value its own schema refuses, and — worse — the produto
 *     media readers compare the raw bare string today, so the arquivo orphan
 *     sweep would delete still-referenced files. The gate opens on its own when
 *     the schema flips to `outerRefSchema` (the "PR B" of this plan), which by
 *     construction lands only after those readers compare by id.
 *  2. {@link folhasDeRef} — every ref leaf of a schema, for `campos.test.ts`.
 *
 * Reads Zod 4's `_zod.def` internals through the narrow structural
 * types below, so this package needs no `zod` dependency of its own.
 */

/** The one method this pass calls on a schema. */
export interface Esquema {
  safeParse(valor: unknown): { success: boolean };
}

interface DefZod {
  type: string;
  innerType?: unknown;
  in?: unknown;
  out?: unknown;
  shape?: Record<string, unknown>;
  element?: unknown;
  options?: readonly unknown[];
  left?: unknown;
  right?: unknown;
  valueType?: unknown;
  getter?: () => unknown;
  checks?: readonly { _zod: { def: { format?: string; pattern?: unknown } } }[];
}

interface NoZod {
  _zod: { def: DefZod };
}

function ehNoZod(v: unknown): v is NoZod {
  return typeof v === 'object' && v !== null && '_zod' in v;
}

/** Wrappers whose `innerType` is the value's real shape. */
const INVOLUCROS = new Set([
  'optional',
  'nullable',
  'default',
  'prefault',
  'catch',
  'readonly',
  'nonoptional',
]);

/** One concrete shape a schema can take, with the schema nodes on its branch. */
interface Alternativa {
  no: NoZod;
  ancestrais: ReadonlySet<unknown>;
}

/**
 * The concrete shapes behind a schema: every wrapper, `.pipe()`, union and
 * `z.lazy()` resolved.
 *
 * ⚠️ Cycle-safe by ANCESTRY, not depth. A self-recursive `z.lazy` (the Shopee
 * taxonomy DTO inside the Shopee link schemas) builds a NEW object on every
 * `getter()` call, so a depth cap alone fans out exponentially before it bites
 * — it hung the first test run. The lazy schema itself is one constant, so a
 * branch that meets it again among its own ancestors stops there.
 */
function alternativas(esquema: unknown, ancestrais: ReadonlySet<unknown>): Alternativa[] {
  if (!ehNoZod(esquema) || ancestrais.has(esquema)) return [];
  const aqui = new Set(ancestrais).add(esquema);
  const de = (filho: unknown): Alternativa[] => alternativas(filho, aqui);
  const def = esquema._zod.def;
  if (INVOLUCROS.has(def.type)) return de(def.innerType);
  if (def.type === 'pipe') return [...de(def.in), ...de(def.out)];
  if (def.type === 'lazy' && def.getter) return de(def.getter());
  if (def.type === 'union') return (def.options ?? []).flatMap(de);
  if (def.type === 'intersection') return [...de(def.left), ...de(def.right)];
  return [{ no: esquema, ancestrais: aqui }];
}

function padroes(no: NoZod): string[] {
  return (no._zod.def.checks ?? []).flatMap(({ _zod: { def } }) =>
    def.format === 'regex' && def.pattern instanceof RegExp ? [def.pattern.source] : [],
  );
}

function fonteDoPadrao(esquema: unknown): string {
  const [padrao] = ehNoZod(esquema) ? padroes(esquema) : [];
  if (padrao === undefined) throw new Error('esquema.ts: ref schema without a regex pattern');
  return padrao;
}

const PADRAO_CANONICO = fonteDoPadrao(outerRefSchema);
const PADRAO_BARE = fonteDoPadrao(idRefSchema);

/** Which ref schema a leaf is. */
export type TipoDeFolha = 'outerRefSchema' | 'idRefSchema' | 'outerRefLooseSchema';

function tipoDeFolha(no: NoZod): TipoDeFolha | null {
  if (no === (outerRefLooseSchema as unknown)) return 'outerRefLooseSchema';
  if (no._zod.def.type !== 'string') return null;
  const p = padroes(no);
  // By PATTERN, not identity: `outerRefSchema.describe(...)` is a clone.
  if (p.includes(PADRAO_CANONICO)) return 'outerRefSchema';
  if (p.includes(PADRAO_BARE)) return 'idRefSchema';
  return null;
}

/**
 * Every leaf of `esquema` typed with one of the three ref schemas, as a path in
 * the `campos.ts` grammar (`a.b`, `a[]`, `a[].b`; a record value is `a{}`).
 * Plain `z.string()` ref fields (`userCliente`, …) are invisible here by
 * definition — the table lists those by hand.
 */
export function folhasDeRef(esquema: unknown): Array<{ caminho: string; tipo: TipoDeFolha }> {
  const out = new Map<string, TipoDeFolha>();
  const visitar = (no: unknown, caminho: string, ancestrais: ReadonlySet<unknown>): void => {
    for (const { no: alt, ancestrais: ramo } of alternativas(no, ancestrais)) {
      const tipo = tipoDeFolha(alt);
      if (tipo) {
        out.set(caminho, tipo);
        continue;
      }
      const def = alt._zod.def;
      if (def.type === 'object') {
        for (const [chave, filho] of Object.entries(def.shape ?? {})) {
          visitar(filho, caminho ? `${caminho}.${chave}` : chave, ramo);
        }
      } else if (def.type === 'array') {
        visitar(def.element, `${caminho}[]`, ramo);
      } else if (def.type === 'record') {
        visitar(def.valueType, `${caminho}{}`, ramo);
      }
    }
  };
  visitar(esquema, '', new Set());
  return [...out].map(([caminho, tipo]) => ({ caminho, tipo }));
}

/**
 * The schema of the value at `caminho` (`campos.ts` grammar), or `null` when the
 * path does not exist in `esquema`. For `a[]` / `a[].b` it is the schema of ONE
 * element's value — what a single ref is checked against.
 */
export function folhaDoCaminho(esquema: unknown, caminho: string): Esquema | null {
  const passos: Array<{ chave: string; lista: boolean }> = caminho.split('.').map((p) => {
    const lista = p.endsWith('[]');
    return { chave: lista ? p.slice(0, -2) : p, lista };
  });

  let atuais: unknown[] = [esquema];
  for (const { chave, lista } of passos) {
    const proximos: unknown[] = [];
    for (const no of atuais) {
      for (const { no: alt } of alternativas(no, new Set())) {
        if (alt._zod.def.type !== 'object') continue;
        const filho = alt._zod.def.shape?.[chave];
        if (filho === undefined) continue;
        if (!lista) {
          proximos.push(filho);
          continue;
        }
        for (const { no: arr } of alternativas(filho, new Set())) {
          if (arr._zod.def.type === 'array') proximos.push(arr._zod.def.element);
        }
      }
    }
    if (proximos.length === 0) return null;
    atuais = proximos;
  }
  const [folha] = atuais;
  return ehNoZod(folha) ? (folha as unknown as Esquema) : null;
}

/** A sample of the canonical form, for {@link camposBloqueados}. */
export function amostraCanonica(idDe: string | undefined): string {
  return idDe === undefined ? 'documents/colecao/ID1' : 'ID1';
}

/**
 * The fields of `alvo` this pass must NOT write yet, keyed by path: those whose
 * schema leaf rejects the canonical form in ANY schema of the target that
 * declares the path. See the module header for why.
 *
 * A path no schema declares is not blocked here — `campos.test.ts` fails on it.
 */
export function camposBloqueados(alvo: {
  readonly esquemas: readonly Esquema[];
  readonly campos: ReadonlyArray<{ readonly caminho: string; readonly idDe?: string }>;
}): Set<string> {
  const bloqueados = new Set<string>();
  for (const campo of alvo.campos) {
    const folhas = alvo.esquemas
      .map((e) => folhaDoCaminho(e, campo.caminho))
      .filter((f): f is Esquema => f !== null);
    const amostra = amostraCanonica(campo.idDe);
    if (folhas.some((f) => !f.safeParse(amostra).success)) bloqueados.add(campo.caminho);
  }
  return bloqueados;
}
