import {
  FieldPath,
  type DocumentReference,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase-admin/firestore';
import {
  idsPaisParaResolver,
  projetarMedidas,
  type CampoDimensoesKit,
  type ProdutoMedidas,
} from '@delfrance/schemas';
import {
  emPiscinaOrdenada,
  isMainModule,
  runMigration,
  type MigrationContext,
  type MigrationSummary,
} from '../runner';
import { isNotFound } from '../2026-08-produto-ultima-modificacao/transform';
import {
  CAMPOS_DO_COMPONENTE,
  CAMPOS_DO_KIT,
  LEITURA_KIT,
  AVISO,
  VEREDITO,
  idsDeComponentesALer,
  lerKit,
  linhaDeBloqueio,
  linhasDeAviso,
  linhasDoVeredito,
  ordenarKits,
  planejarTodos,
  type KitLido,
  type LinhaLog,
  type Veredito,
} from './transform';

/**
 * Backfill every kit's stored weight and box (#1192, folded into the #1208
 * runbook). Idempotent, dry-run by default.
 * Runbook: `tools/migrations/kit-dimensoes.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <id>          # dry-run
 *   pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <id> --apply  # write
 *
 * A Firestore import fires no triggers, so `recalcularDimensoesKit` never runs
 * over the imported corpus — and legacy computed kit weight on READ, exporting
 * the stored field unset. `pesoPedido` reads the stored weight, so every such
 * kit quotes freight at 1 kg / 10×10×11 cm until this runs.
 *
 * ---- Reads. A declared KEY WALK over `produtos` (`produtos (__name__ ASC)`,
 * listed in `key-walks.json`), projected to {@link CAMPOS_DO_KIT}, filtered to
 * kits in code. No index can enumerate kits instead: `componentesKitKeys
 * CONTAINS` (#1152) needs the component ids up front, there is no `ehKit`
 * index, and a one-time script adds none (`tools/migrations/README.md`). The
 * kits are held in memory (a few thousand small projected rows), then every
 * component they list is read ONCE for the whole run — `getAll` with the
 * trigger's field mask, two waves (components, then the parents
 * `idsPaisParaResolver` names). ADR 0014: ~2 000 kits share the same two
 * components, so a per-kit read would re-read the same blank shirt thousands
 * of times on Enterprise's data-scanned bill.
 *
 * ---- Writes: root `CLAUDE.md` rule 7 **tier 1**. The patch is derived from the
 * walk's read, so each write carries `lastUpdateTime` = that snapshot's
 * `updateTime`; a kit written by someone else in between (an operator, or the
 * `recalcularDimensoesKit` task — this runs after `functions:storage`) fails
 * the precondition and is logged as `changed-since-read`, a deleted one as
 * `deleted`. Neither aborts the pass; a re-run converges both. Bounded pool of
 * {@link WRITE_CONCURRENCY}; rows logged in input order after the pool settles.
 */

const PAGE_SIZE = 300;
/** `getAll` refs per call. */
const READ_BATCH = 300;
/** Guarded writes in flight — the README's ramp-up-safe default. */
const WRITE_CONCURRENCY = 16;

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** Page by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(coll: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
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

interface KitNoBanco {
  kit: KitLido;
  ref: DocumentReference;
  updateTime: Timestamp;
}

function registrar(ctx: MigrationContext, path: string, linhas: readonly LinhaLog[]): void {
  for (const l of linhas) {
    if (l.kind === 'change') ctx.sink.change(path, l.field, l.from, l.to);
    else ctx.sink.skip(path, l.field, l.value, l.reason);
  }
}

/** Read `ids` once each into `mapa` (missing produto → `null`), with the trigger's mask. */
async function carregarMedidas(
  db: Firestore,
  ids: readonly string[],
  mapa: Record<string, ProdutoMedidas | null>,
): Promise<number> {
  const faltantes = [...new Set(ids)].filter((id) => !(id in mapa));
  for (let i = 0; i < faltantes.length; i += READ_BATCH) {
    const refs = faltantes.slice(i, i + READ_BATCH).map((id) => db.collection('produtos').doc(id));
    const snaps = await db.getAll(...refs, { fieldMask: [...CAMPOS_DO_COMPONENTE] });
    for (const snap of snaps) mapa[snap.id] = snap.exists ? projetarMedidas(snap.data()) : null;
  }
  return faltantes.length;
}

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const tag = '[kit-dimensoes]';

  // ---- Phase 1: the walk. Every kit, in key order.
  let docsScanned = 0;
  const kits: KitNoBanco[] = [];
  const contagem = { semComponentes: 0, invalidos: 0 };
  const walk = ctx.db.collection('produtos').select(...CAMPOS_DO_KIT);
  for await (const docs of pagesByDocId(walk)) {
    for (const doc of docs) {
      docsScanned += 1;
      const lido = lerKit(doc.id, doc.data() as Record<string, unknown>);
      if (lido.tipo === LEITURA_KIT.naoKit) continue;
      if (lido.tipo === LEITURA_KIT.semComponentes) {
        contagem.semComponentes += 1;
        ctx.sink.skip(doc.ref.path, 'componentesKit', null, AVISO.semComponentes);
        continue;
      }
      if (lido.tipo === LEITURA_KIT.invalido) {
        contagem.invalidos += 1;
        ctx.sink.skip(doc.ref.path, 'componentesKit', lido.motivo, AVISO.invalido);
        continue;
      }
      kits.push({ kit: lido.kit, ref: doc.ref, updateTime: doc.updateTime });
    }
  }
  log(`${tag} ${docsScanned} produtos walked, ${kits.length} kits with components`);

  // ---- Phase 2: read the components once, order, plan.
  const porId = new Map(kits.map((k) => [k.kit.id, k]));
  const mapa: Record<string, ProdutoMedidas | null> = Object.fromEntries(
    kits.map((k) => [k.kit.id, k.kit.medidas]),
  );
  const componentes = idsDeComponentesALer(kits.map((k) => k.kit));
  let leituras = await carregarMedidas(ctx.db, componentes, mapa);
  // Wave 2 over EVERY component, nested kits included (they are in `mapa` from
  // the walk), so a parent either kind leans on is in the map.
  const todos = kits.flatMap((k) => Object.keys(k.kit.componentes));
  leituras += await carregarMedidas(ctx.db, idsPaisParaResolver(todos, mapa), mapa);
  log(`${tag} ${componentes.length} distinct components, ${leituras} component/parent reads`);

  // The order needs BOTH waves: a kit depends on a kit of the set that it lists
  // and on one a component falls back to as its parent (`dependenciasDoKit`).
  const { ordem, bloqueados } = ordenarKits(
    kits.map((k) => k.kit),
    mapa,
  );
  for (const kit of bloqueados) registrar(ctx, porId.get(kit.id)!.ref.path, [linhaDeBloqueio(kit)]);

  const planos = planejarTodos(ordem, mapa);
  const pendentes: Array<KitNoBanco & { patch: Partial<Record<CampoDimensoesKit, number>> }> = [];
  for (const { kit, plano } of planos) {
    const alvo = porId.get(kit.id)!;
    registrar(ctx, alvo.ref.path, linhasDeAviso(kit, plano));
    if (plano.acao === 'calcular' && Object.keys(plano.patch).length > 0) {
      pendentes.push({ ...alvo, patch: plano.patch });
    }
  }

  // ---- Phase 3: guarded writes.
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(
    pendentes,
    WRITE_CONCURRENCY,
    (item): Promise<Veredito> =>
      ctx.writer.updateGuarded(item.ref, item.patch, item.updateTime).then(
        (gravou) => (gravou ? VEREDITO.gravado : VEREDITO.alteradoDesdeLeitura),
        (err: unknown) => {
          // Rule 6: a numeric gRPC code check, everything else rethrown.
          if (isNotFound(err)) return VEREDITO.apagado;
          throw err;
        },
      ),
  );

  // Log in INPUT order once every started write settled, THEN rethrow — so the
  // JSONL holds exactly the writes that landed before a fault.
  let docsChanged = 0;
  let perdidos = 0;
  pendentes.forEach((item, i) => {
    const r = resultados[i];
    if (r?.status !== 'fulfilled') return;
    registrar(ctx, item.ref.path, linhasDoVeredito(item.kit, item.patch, r.value));
    if (r.value === VEREDITO.gravado) docsChanged += 1;
    else perdidos += 1;
  });
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;

  const jaCorretos = planos.length - pendentes.length;
  log(
    `${tag} ${docsChanged} kit(s) ${ctx.apply ? 'written' : 'would be written'}, ` +
      `${jaCorretos} already correct or refused, ${perdidos} changed/deleted since read, ` +
      `${bloqueados.length} on a kit cycle, ${contagem.semComponentes} kit(s) without ` +
      `components, ${contagem.invalidos} unreadable componentesKit — skips are in the log`,
  );
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('kit-dimensoes', run).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
