import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { dataCivilNoFuso } from '@delfrance/core/datetime';
import { FUSO_FISCAL } from '@delfrance/schemas';

import {
  isMainModule,
  MigrationArgError,
  parseArgs,
  runMigration,
  type MigrationContext,
  type MigrationSummary,
} from '../runner';
import {
  isNotFound,
  WRITE_VERDICT,
  type WriteVerdict,
} from '../2026-08-produto-ultima-modificacao/transform';
import {
  CAMPO,
  CAMPOS_LIDOS,
  lerMapa,
  modeloDoMapa,
  NOME,
  patchDe,
  planInicioAtividade,
  raizesSemFilial,
  VEREDITO,
  type FilialDoCenso,
  type Mapa,
  type Veredito,
} from './transform';

/**
 * Give every filial the company's start-of-activity date (`inicioAtividade`,
 * #1562), from an operator file keyed by CNPJ root. Runbook:
 * `tools/migrations/filial-inicio-atividade.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade \
 *     --project <project-id> --report-only          # census + fill-in template in out/
 *   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade \
 *     --project <project-id> --mapa <file.json>     # dry-run: logs each filial it would touch
 *   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade \
 *     --project <project-id> --mapa <file.json> --apply
 *
 * ---- ⚠️ WHEN. Only inside the migration window (root `CLAUDE.md` rule 8 /
 * ADR 0013), AFTER the filiais import and BEFORE `NFE_APURACAO_SIMPLES_ENABLED`
 * is flipped. Earlier is wrong twice over: the import overwrites every filial
 * document, so a date written before it is gone; and the legacy app is still
 * the source of truth for the filial register until it is switched off.
 *
 * ---- Rule 7: tier 1. The decision ("no date stored") is derived from the
 * document read, so every write carries that snapshot's `updateTime` as a
 * `lastUpdateTime` precondition: an operator saving the filial form in between
 * makes the write a logged `changed-since-read`, never a lost update.
 */

/** The `out/` reason for a file row whose root matches no filial. */
const RAIZ_SEM_FILIAL = 'raiz-sem-filial';

/** Everything but this script's own flags goes to the shared `parseArgs`. */
export interface ArgsDaMigracao {
  /** Path to the operator file; `null` only under `--report-only`. */
  readonly mapa: string | null;
  readonly resto: readonly string[];
}

/**
 * Parse this script's flags. Pure: it runs BEFORE any credential or handle.
 *
 *  - `--mapa <path>` / `--mapa=<path>` is taken out — REQUIRED for a dry-run
 *    or `--apply`, REFUSED with `--report-only` (the dry-run is what previews
 *    a file; the report is what produces one);
 *  - `--target` is refused: there is nothing to select;
 *  - everything else goes to the shared `parseArgs`, which keeps `--project`
 *    required and refuses an unknown flag.
 */
export function parseArgsDaMigracao(argv: readonly string[]): ArgsDaMigracao {
  const resto: string[] = [];
  let mapa: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--target' || arg.startsWith('--target=')) {
      throw new MigrationArgError('--target is not supported: the script walks every filial.');
    }
    if (arg === '--mapa') {
      const valor = argv[i + 1];
      if (valor === undefined || valor.startsWith('--')) {
        throw new MigrationArgError('--mapa requires a path.');
      }
      mapa = valor;
      i += 1;
    } else if (arg.startsWith('--mapa=')) {
      mapa = arg.slice('--mapa='.length);
      if (mapa === '') throw new MigrationArgError('--mapa requires a path.');
    } else {
      resto.push(arg);
    }
  }

  const { reportOnly } = parseArgs(resto);
  if (reportOnly && mapa !== null) {
    throw new MigrationArgError(
      '--mapa is not read by --report-only; run a dry-run (no --apply) to preview a file.',
    );
  }
  if (!reportOnly && mapa === null) {
    throw new MigrationArgError(
      '--mapa <file.json> is required (run --report-only first to get a template).',
    );
  }
  return { mapa, resto };
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** Write the fill-in template under `out/` (gitignored) and return its path. */
export function gravarModeloEmOut(conteudo: unknown): string {
  const outDir = resolve(process.cwd(), 'out');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const caminho = resolve(outDir, `${stamp}-${NOME}.modelo.json`);
  writeFileSync(caminho, `${JSON.stringify(conteudo, null, 2)}\n`, 'utf8');
  return caminho;
}

/** The census: every filial by root, and the template for the accountant. */
async function runReport(
  docs: readonly QueryDocumentSnapshot[],
  gravarModelo: (conteudo: unknown) => string,
): Promise<MigrationSummary> {
  const filiais: FilialDoCenso[] = docs.map((doc) => {
    const d = doc.data() as Record<string, unknown>;
    return {
      id: doc.id,
      razaoSocial: typeof d.razaoSocial === 'string' ? d.razaoSocial : null,
      cnpj: typeof d.cnpj === 'string' ? d.cnpj : null,
      inicioAtividade: d[CAMPO] ?? null,
    };
  });
  const { modelo, semRaiz } = modeloDoMapa(filiais);

  for (const linha of modelo) {
    log(`[${NOME}] raiz ${linha.raiz}:`);
    for (const f of linha.filiais) {
      log(
        `    ${f.id}  ${f.cnpj ?? '-'}  ${f.razaoSocial ?? '-'}  ` +
          `inicioAtividade=${JSON.stringify(f.inicioAtividadeAtual)}`,
      );
    }
  }
  for (const f of semRaiz) {
    log(
      `[${NOME}] SEM RAIZ (CNPJ ilegível — corrija no cadastro): ${f.id} cnpj=${JSON.stringify(f.cnpj)}`,
    );
  }
  const caminho = gravarModelo(modelo);
  log(`[${NOME}] ${modelo.length} raízes, ${semRaiz.length} filiais sem raiz → modelo: ${caminho}`);
  log(`[${NOME}] somente leitura: nenhum documento foi alterado.`);
  return { docsScanned: docs.length, docsChanged: 0 };
}

/** Write one filial, turning a lost race or a deleted doc into a verdict. */
function gravar(
  ctx: MigrationContext,
  doc: QueryDocumentSnapshot,
  para: string,
): Promise<WriteVerdict> {
  return ctx.writer.updateGuarded(doc.ref, patchDe(para), doc.updateTime).then(
    (landed) => (landed ? WRITE_VERDICT.landed : WRITE_VERDICT.changedSinceRead),
    (err: unknown) => {
      // Rule 6: a numeric gRPC code check, everything else rethrown.
      if (isNotFound(err)) return WRITE_VERDICT.deleted;
      throw err;
    },
  );
}

/**
 * Build the migration body. `mapa` is `null` only under `--report-only`;
 * `gravarModelo` is injected so tests do not write into `out/`.
 */
export function criarMigracao(opcoes: {
  readonly mapa: Mapa | null;
  readonly gravarModelo?: (conteudo: unknown) => string;
}): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return async (ctx) => {
    // The whole collection in one read: filiais are a handful, and with no
    // `orderBy(documentId)` this needs no key-walk row and no `__name__` index.
    // ⚠️ Projected to exactly what the plan reads — see `CAMPOS_LIDOS`.
    const snap = await ctx.db
      .collection('filiais')
      .select(...CAMPOS_LIDOS)
      .get();
    const docs = snap.docs;

    if (ctx.reportOnly) return runReport(docs, opcoes.gravarModelo ?? gravarModeloEmOut);

    const mapa = opcoes.mapa;
    if (mapa === null) throw new MigrationArgError('--mapa is required outside --report-only.');

    // Every verdict the run reached, plan and write alike, for the summary line.
    const contagem = new Map<string, number>();
    const contar = (k: Veredito | WriteVerdict | typeof RAIZ_SEM_FILIAL) =>
      contagem.set(k, (contagem.get(k) ?? 0) + 1);
    const raizesVistas = new Set<string>();
    let docsChanged = 0;

    // Sequential, one RPC at a time: a handful of documents, and an `out/` log
    // in read order with each row written only once its write has settled.
    for (const doc of docs) {
      const plano = planInicioAtividade(doc.data(), mapa);
      if (plano.raiz !== null) raizesVistas.add(plano.raiz);

      if (plano.acao === 'pular') {
        contar(plano.veredito);
        // `ja-igual` is the idempotent majority on a re-run; logging each one
        // would bury the rows that need a human. The summary counts them.
        if (plano.veredito !== VEREDITO.jaIgual) {
          ctx.sink.skip(doc.ref.path, CAMPO, plano.valor, plano.veredito);
        }
        continue;
      }

      const veredito = await gravar(ctx, doc, plano.para);
      contar(veredito);
      if (veredito === WRITE_VERDICT.landed) {
        ctx.sink.change(doc.ref.path, CAMPO, null, plano.para);
        docsChanged += 1;
      } else {
        ctx.sink.skip(doc.ref.path, CAMPO, plano.para, veredito);
      }
    }

    for (const raiz of raizesSemFilial(mapa, raizesVistas)) {
      contar(RAIZ_SEM_FILIAL);
      ctx.sink.skip(
        `mapa:${raiz}`,
        CAMPO,
        mapa.get(raiz)?.inicioAtividade ?? null,
        RAIZ_SEM_FILIAL,
      );
      log(
        `[${NOME}] ⚠️ a raiz ${raiz} do mapa não corresponde a NENHUMA filial — erro de digitação?`,
      );
    }

    log(
      `[${NOME}] ${[...contagem.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, n]) => `${k}=${n}`)
        .join(' ')}`,
    );
    return { docsScanned: docs.length, docsChanged };
  };
}

if (isMainModule(import.meta.url)) {
  const { mapa, resto } = parseArgsDaMigracao(process.argv.slice(2));
  const lido =
    mapa === null
      ? null
      : lerMapa(
          JSON.parse(readFileSync(resolve(mapa), 'utf8')) as unknown,
          dataCivilNoFuso(Date.now(), FUSO_FISCAL),
        );
  await runMigration(NOME, criarMigracao({ mapa: lido }), resto, { reportOnly: true });
}
