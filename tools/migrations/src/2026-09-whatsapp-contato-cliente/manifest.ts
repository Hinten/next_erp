import {
  PLAN_VERSION,
  WhatsappMigrationError,
  type MigrationConflict,
  type PlannedWrite,
  type Raw,
  type SourceFingerprint,
  type WhatsappMigrationPlan,
} from './transform';
import { REGRA, type AppliedRule, type Regra } from './regras';

/**
 * The manifest as JSON Lines (finding #36): one header, then one record per
 * line. No single JS string ever holds the whole plan — neither when it is
 * written (a line per record, streamed) nor when it is read back (readline) —
 * so V8's 536,870,888-character string ceiling no longer bounds the corpus.
 * The in-memory plan still does; measure peak RSS in the rehearsal.
 *
 * Pure: `migrate.ts` owns the file streams.
 */
export const MANIFEST_FORMAT = 'whatsapp-contato-cliente/manifest-jsonl';

type Line =
  | {
      kind: 'header';
      format: string;
      version: number;
      projectId: string;
      fingerprint: string;
    }
  | ({ kind: 'source' } & SourceFingerprint)
  | ({ kind: 'write' } & PlannedWrite)
  | { kind: 'delete'; path: string }
  | ({ kind: 'conflict' } & MigrationConflict)
  | ({ kind: 'pending' } & MigrationConflict)
  | ({ kind: 'rule' } & AppliedRule)
  | { kind: 'path'; from: string; to: string };

/** Every manifest line, header first. `fingerprint` is the plan's streamed hash. */
export function* manifestLines(
  plan: WhatsappMigrationPlan,
  fingerprint: string,
): Generator<string> {
  const line = (record: Line): string => JSON.stringify(record);
  yield line({
    kind: 'header',
    format: MANIFEST_FORMAT,
    version: plan.version,
    projectId: plan.projectId,
    fingerprint,
  });
  for (const s of plan.sources)
    yield line({ kind: 'source', path: s.path, fingerprint: s.fingerprint });
  for (const w of plan.writes)
    yield line({ kind: 'write', path: w.path, before: w.before, after: w.after });
  for (const path of plan.deletes) yield line({ kind: 'delete', path });
  for (const c of plan.conflicts) yield line({ kind: 'conflict', path: c.path, reason: c.reason });
  for (const c of plan.pending) yield line({ kind: 'pending', path: c.path, reason: c.reason });
  for (const { rule, path, detail } of plan.rules) yield line({ kind: 'rule', rule, path, detail });
  for (const [from, to] of Object.entries(plan.paths)) yield line({ kind: 'path', from, to });
}

const isString = (v: unknown): v is string => typeof v === 'string';
const isRegra = (v: unknown): v is Regra => (Object.values(REGRA) as unknown[]).includes(v);
const isRaw = (v: unknown): v is Raw => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Rebuilds the plan line by line; `finish()` refuses a manifest with no header. */
export class ManifestReader {
  private header: Extract<Line, { kind: 'header' }> | null = null;
  private readonly sources: SourceFingerprint[] = [];
  private readonly writes: PlannedWrite[] = [];
  private readonly deletes: string[] = [];
  private readonly conflicts: MigrationConflict[] = [];
  private readonly pending: MigrationConflict[] = [];
  private readonly rules: AppliedRule[] = [];
  private readonly paths: Record<string, string> = {};
  private lineNumber = 0;

  add(text: string): void {
    this.lineNumber += 1;
    if (text.trim() === '') return;
    const record = this.parse(text);
    const bad = (): never => {
      throw new WhatsappMigrationError(`Registro inválido na linha ${this.lineNumber}`);
    };
    if (this.header === null) {
      if (
        record.kind !== 'header' ||
        record.format !== MANIFEST_FORMAT ||
        record.version !== PLAN_VERSION ||
        !isString(record.projectId) ||
        !isString(record.fingerprint)
      )
        throw new WhatsappMigrationError(
          'Manifesto de outra versão/formato; gerar novamente a partir das decisões',
        );
      this.header = {
        kind: 'header',
        format: record.format,
        version: record.version,
        projectId: record.projectId,
        fingerprint: record.fingerprint,
      };
      return;
    }
    switch (record.kind) {
      case 'source':
        if (!isString(record.path) || !isString(record.fingerprint)) bad();
        this.sources.push({
          path: record.path as string,
          fingerprint: record.fingerprint as string,
        });
        return;
      case 'write':
        if (
          !isString(record.path) ||
          !(record.before === null || isString(record.before)) ||
          !isRaw(record.after)
        )
          bad();
        this.writes.push({
          path: record.path as string,
          before: record.before as string | null,
          after: record.after as Raw,
        });
        return;
      case 'delete':
        if (!isString(record.path)) bad();
        this.deletes.push(record.path as string);
        return;
      case 'conflict':
      case 'pending':
        if (!isString(record.path) || !isString(record.reason)) bad();
        (record.kind === 'conflict' ? this.conflicts : this.pending).push({
          path: record.path as string,
          reason: record.reason as string,
        });
        return;
      case 'rule':
        if (!isRegra(record.rule) || !isString(record.path) || !isString(record.detail)) bad();
        this.rules.push({
          rule: record.rule as Regra,
          path: record.path as string,
          detail: record.detail as string,
        });
        return;
      case 'path':
        if (
          !isString(record.from) ||
          !isString(record.to) ||
          Object.hasOwn(this.paths, record.from)
        )
          bad();
        this.paths[record.from as string] = record.to as string;
        return;
      default:
        bad();
    }
  }

  finish(): { fingerprint: string; plan: WhatsappMigrationPlan } {
    if (this.header === null) throw new WhatsappMigrationError('Manifesto vazio ou sem cabeçalho');
    return {
      fingerprint: this.header.fingerprint,
      plan: {
        version: PLAN_VERSION,
        projectId: this.header.projectId,
        sources: this.sources,
        writes: this.writes,
        deletes: this.deletes,
        conflicts: this.conflicts,
        pending: this.pending,
        paths: this.paths,
        rules: this.rules,
      },
    };
  }

  private parse(text: string): Raw & { kind?: unknown } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      // A v1 manifest was one indented JSON document: its first line is `{`.
      if (err instanceof SyntaxError)
        throw new WhatsappMigrationError(
          `Linha ${this.lineNumber} do manifesto não é JSON; formato antigo? Gerar novamente`,
        );
      throw err;
    }
    if (!isRaw(parsed))
      throw new WhatsappMigrationError(`Linha ${this.lineNumber} não é um objeto`);
    return parsed;
  }
}
