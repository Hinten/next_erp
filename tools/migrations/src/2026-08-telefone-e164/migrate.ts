import {
  FieldPath,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { Andamento, caminharEscrevendo, type PaginaPlanejada } from '../caminhada';
import {
  escritasDe,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
  type UpdateGuardado,
} from '../runner';
import {
  buildUpdate,
  CAMPOS_DE_CONTEXTO,
  planTelefoneParaAlvo,
  readNested,
  SKIP_REASON,
  type TelefoneAlvo,
} from './transform';

/**
 * Backfill: every stored telefone → the E.164 wire format
 * (`5511999998888`, digits only, no `+`). Idempotent, dry-run by default.
 * Runbook + the target ordering: `tools/migrations/telefone-e164.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:telefone-e164 \
 *     --project <staging-id>                      # dry-run, clientes only
 *   pnpm --filter @delfrance/migrations migrate:telefone-e164 \
 *     --project <staging-id> --apply              # write [--escritas 96]
 *   pnpm --filter @delfrance/migrations migrate:telefone-e164 \
 *     --project <id> --target clientes,cheque     # pick targets explicitly
 *
 * ⚠️ Targets are OPT-IN and the default is `clientes` alone. The endereço
 * family (`endereco`, `filial`, `intFrete`) is safe to normalize because the
 * Melhor Envio boundary converts stored E.164 BR phones back to the provider's
 * documented local shape (#868). Production execution still belongs only to
 * the coordinated migration window in #1208.
 *
 * Every decision lives in `transform.ts` (`planTelefoneParaAlvo`); this file
 * only reads, writes and logs.
 */

const PAGE_SIZE = 300;

/** A collection + the (possibly nested) field within it that holds a phone. */
export interface TelefoneTarget {
  readonly name: TelefoneAlvo;
  /** Collection group, so subcollections are reached without walking parents. */
  readonly collectionGroup: string;
  readonly field: readonly string[];
  /**
   * The projection each page is read with: the phone field plus every field
   * `planTelefoneParaAlvo` reads for this target (`CAMPOS_DE_CONTEXTO`). The
   * snapshot still carries the document's `updateTime`, so the tier-1 guard is
   * unaffected. ⚠️ Dropping `tipo` / `telefoneGerenciado` from `clientes` would
   * kill the international branch SILENTLY — `migrate.test.ts` pins it.
   */
  readonly select: readonly string[];
  readonly note: string;
}

export const TARGETS: readonly TelefoneTarget[] = [
  {
    name: 'clientes',
    collectionGroup: 'clientes',
    field: ['telefone'],
    select: ['telefone', ...CAMPOS_DE_CONTEXTO.clientes],
    note: 'the dedup key and the WhatsApp wa_id join — the only field with the isValidTelefone refine',
  },
  {
    name: 'endereco',
    collectionGroup: 'enderecos',
    field: ['telefone'],
    select: ['telefone', ...CAMPOS_DE_CONTEXTO.endereco],
    note: 'feeds ME to.phone through the local-phone provider boundary',
  },
  {
    name: 'filial',
    collectionGroup: 'filiais',
    field: ['sede', 'telefone'],
    select: ['sede.telefone', ...CAMPOS_DE_CONTEXTO.filial],
    note: 'feeds ME from.phone through the local-phone provider boundary',
  },
  {
    name: 'intFrete',
    collectionGroup: 'int_frete',
    field: ['enderecoDeOrigem', 'telefone'],
    select: ['enderecoDeOrigem.telefone', ...CAMPOS_DE_CONTEXTO.intFrete],
    note: 'freight-origin phone; ME receives the documented local shape',
  },
  {
    name: 'cheque',
    collectionGroup: 'pagamentos',
    field: ['cheque', 'telefone'],
    select: ['cheque.telefone', ...CAMPOS_DE_CONTEXTO.cheque],
    note: 'inert — never displayed, queried or transmitted',
  },
];

const DEFAULT_TARGETS = ['clientes'] as const;

export class UnknownTargetError extends Error {
  constructor(name: string) {
    super(`Unknown --target "${name}". Known targets: ${TARGETS.map((t) => t.name).join(', ')}.`);
    this.name = 'UnknownTargetError';
  }
}

/**
 * Resolve `--target a,b` (parsed by the shared runner) to the target set.
 * Empty selection means the safe default — `clientes` alone.
 *
 * De-duplicated, order preserved. Each target is a full collection-group scan
 * riding its declared key index (#1895), so a page reads its own rows — but a
 * full run still reads every document once, billed by data scanned — repeating
 * one because `--target clientes,clientes` was typed would silently double that
 * bill for no work.
 */
export function resolveTargets(names: readonly string[]): TelefoneTarget[] {
  const selected = names.length > 0 ? [...new Set(names)] : DEFAULT_TARGETS;
  return selected.map((name) => {
    const target = TARGETS.find((t) => t.name === name);
    if (!target) throw new UnknownTargetError(name);
    return target;
  });
}

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(
  coll: CollectionReference | Query,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = coll.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** One page's verdicts, in DOCUMENT order, before anything is logged. */
type Entrada =
  | {
      readonly kind: 'skip';
      readonly path: string;
      readonly value: unknown;
      readonly reason: string;
    }
  | {
      readonly kind: 'write';
      readonly path: string;
      readonly stored: unknown;
      readonly from: string;
      readonly to: string;
      /** Index into the page's `UpdateGuardado[]`, and so into the pool's results. */
      readonly indice: number;
    };

/**
 * Plan one page; its `emitir` logs it. The writes go out through the walk's
 * shared pool (`--escritas` in flight across ALL pages, each one its own tier-1
 * `lastUpdateTime` precondition, so running them concurrently across DISTINCT
 * documents keeps every per-document verdict); `emitir` runs only once the
 * page's writes settled, walking the page in document order — so the log
 * carries the same lines, in the same order, as a one-write-at-a-time run. A
 * write that never started (an earlier one failed) or that rejected is never
 * logged as a change; `caminharEscrevendo` rethrows the first failure once
 * every planned page is logged.
 */
function planejarPagina(
  ctx: MigrationContext,
  target: TelefoneTarget,
  docs: readonly QueryDocumentSnapshot[],
  andamento: Andamento,
): PaginaPlanejada<UpdateGuardado, boolean> {
  const field = target.field.join('.');
  const entradas: Entrada[] = [];
  const itens: UpdateGuardado[] = [];
  for (const doc of docs) {
    andamento.lidos += 1;
    const data = doc.data() as Record<string, unknown>;
    const stored = readNested(data, target.field);
    const plan = planTelefoneParaAlvo(target.name, data, stored);
    if (plan.action === 'skip') {
      // An absent field is the overwhelming majority on a collection group
      // (every doc without a phone at all) — not worth a log line each.
      if (plan.reason !== SKIP_REASON.empty) {
        entradas.push({ kind: 'skip', path: doc.ref.path, value: plan.value, reason: plan.reason });
      }
      continue;
    }
    entradas.push({
      kind: 'write',
      path: doc.ref.path,
      stored,
      from: plan.from,
      to: plan.to,
      indice: itens.length,
    });
    itens.push({
      ref: doc.ref,
      data: { ...buildUpdate(target.field, plan.to), ...plan.extra },
      lastUpdateTime: doc.updateTime,
    });
  }

  return {
    escritas: itens,
    emitir: (resultados) => {
      for (const entrada of entradas) {
        if (entrada.kind === 'skip') {
          ctx.sink.skip(entrada.path, field, entrada.value, entrada.reason);
          continue;
        }
        const resultado = resultados[entrada.indice];
        // Never started, or failed: nothing landed, so nothing is logged for it.
        if (resultado === undefined || resultado.status === 'rejected') continue;
        if (!resultado.value) {
          ctx.sink.skip(
            entrada.path,
            field,
            entrada.stored,
            'documento alterado depois da leitura',
          );
          andamento.conflitos += 1;
          continue;
        }
        ctx.sink.change(entrada.path, field, entrada.from, entrada.to);
        andamento.escritos += 1;
      }
    },
  };
}

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const targets = resolveTargets(ctx.args.targets);
  log(`[telefone-e164] targets: ${targets.map((t) => t.name).join(', ')}`);

  let docsScanned = 0;
  let docsChanged = 0;

  for (const target of targets) {
    log(`[telefone-e164] ${target.name} (${target.collectionGroup}) — ${target.note}`);
    // A collection group reaches `clientes/{id}/enderecos` and
    // `pedidos/{id}/pagamentos` without walking their parents. Each walk rides
    // its DECLARED collection-group key index `<group>(__name__ ASC)` (#1895,
    // `key-walks.json`), so a page reads its own rows — without it every page
    // table-scanned the whole group (#1895: all 6,342 `enderecos` docs, on every
    // page of 300). A full run still reads every document once, billed by data
    // scanned — acceptable for a one-shot migration, and the reason this is a
    // manual run rather than anything scheduled. The `select` trims what comes
    // back over the wire; it does not change the index used, and whether it
    // lowers billed read units on Enterprise is unmeasured.
    const grupo = ctx.db.collectionGroup(target.collectionGroup).select(...target.select);
    const andamento = new Andamento({ rotulo: `telefone-e164 ${target.name}` });
    await caminharEscrevendo(
      pagesByDocId(grupo),
      (docs) => planejarPagina(ctx, target, docs, andamento),
      (item: UpdateGuardado) => ctx.writer.updateGuarded(item.ref, item.data, item.lastUpdateTime),
      { escritas: escritasDe(ctx), andamento, medirEscritas: ctx.apply },
    );
    docsScanned += andamento.lidos;
    docsChanged += andamento.escritos;
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('telefone-e164', run, process.argv.slice(2), { escritas: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
