import type { Firestore } from 'firebase-admin/firestore';
import { isAlreadyExists } from '@delfrance/data/admin/grpcErrors';
import { AMBIENTE_NFE, type NFeConfig } from '@delfrance/schemas';

import {
  isMainModule,
  runMigration,
  type MigrationContext,
  type MigrationSummary,
} from '../runner';
import {
  COLECAO_DEFAULT,
  COLECAO_LEGADA,
  conferir,
  CONFERENCIA,
  DOC_ID,
  JANELA_ABAIXO,
  LIMITE_NOTAS,
  NOME,
  planejar,
  resumo,
  VEREDITO,
  type DocLido,
  type ResultadoDaConferencia,
  type Veredito,
} from './transform';

/**
 * Copy each filial's legacy NF-e numbering, stored under `filiais/{id}/nfe`, to
 * `filiais/{id}/nfeconfig/default`, the only document the NF-e services read. Runbook:
 * `tools/migrations/nfe-config-default.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:nfe-config-default \
 *     --project <project-id>            # dry-run: the report, no write
 *   pnpm --filter @delfrance/migrations migrate:nfe-config-default \
 *     --project <project-id> --apply
 *
 * ---- ⚠️ WHEN. After the cutover night has finished (the import, AND the
 * `nfe-totais` pass, which fills the `filialId` the cross-check queries by), and
 * before the first invoice. It is NOT a step of `src/cutover/plano.ts`: a person
 * runs it and compares the printed numbers with the last legacy invoice.
 *
 * ---- Rule 7: tier 1, the native kind. `create()` fails when the document is
 * already there, so a `default` written between the read and the write wins and
 * becomes a logged `criado-por-outro`. Nothing here ever updates or deletes.
 */

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** The filial's invoices from just below the counter upwards (see `conferir`). */
async function lerNotas(db: Firestore, filialId: string, config: NFeConfig) {
  // Served by the existing `nfev4 (filialId, numeracao)` collection-group index.
  const snap = await db
    .collectionGroup('nfev4')
    .where('filialId', '==', filialId)
    .where('numeracao', '>', config.numeracao_atual - JANELA_ABAIXO)
    .orderBy('numeracao', 'asc')
    .select('numeracao', 'serie')
    .limit(LIMITE_NOTAS)
    .get();
  return snap.docs.map((d) => ({
    numeracao: d.get('numeracao') as unknown,
    serie: d.get('serie') as unknown,
  }));
}

/** The cross-check as one line a person can act on. */
function descreverConferencia(config: NFeConfig, { resultado, maior }: ResultadoDaConferencia) {
  const { serie, numeracao_atual: atual } = config;
  switch (resultado) {
    case CONFERENCIA.confere:
      return `OK: the highest imported invoice of série ${serie} is ${maior}, the counter itself`;
    case CONFERENCIA.semNotaAcima:
      return `OK: no imported invoice of série ${serie} above the counter (highest: ${maior}, ${atual - maior!} below)`;
    case CONFERENCIA.atrasado:
      return `⚠️ COUNTER BEHIND: invoice ${maior} of série ${serie} is already above ${atual}`;
    case CONFERENCIA.naoVerificado:
      return `⚠️ NOT VERIFIED: the imported invoices cannot confirm série ${serie} at ${atual}. Check it by hand`;
  }
}

/** Create `default`; losing to another writer is a verdict, any other fault throws. */
async function criar(
  ctx: MigrationContext,
  path: string,
  conteudo: Record<string, unknown>,
): Promise<boolean> {
  try {
    await ctx.db.doc(path).create(conteudo);
  } catch (err) {
    if (isAlreadyExists(err)) return false;
    throw err;
  }
  ctx.writer.registrarCommitExterno();
  return true;
}

/** Every document of one of the filial's two numbering subcollections. */
async function lerColecao(db: Firestore, filialId: string, colecao: string): Promise<DocLido[]> {
  const snap = await db.collection(`filiais/${filialId}/${colecao}`).get();
  return snap.docs.map((d) => ({ colecao, id: d.id, dados: d.data() as Record<string, unknown> }));
}

/** Verdicts that leave nothing for a person to resolve. */
const RESOLVIDOS: ReadonlySet<Veredito> = new Set([VEREDITO.copiar, VEREDITO.jaIgual]);

export async function migrar(ctx: MigrationContext): Promise<MigrationSummary> {
  // The whole collection in one read: filiais are a handful, and with no
  // `orderBy(documentId)` this needs no key-walk row and no `__name__` index.
  const filiais = (await ctx.db.collection('filiais').select('razaoSocial', 'cnpj').get()).docs;

  const contagem = new Map<Veredito, number>();
  const pendentes: string[] = [];
  let docsScanned = 0;
  let docsChanged = 0;

  // One filial at a time: a handful of documents, and a report in reading order.
  for (const filial of filiais) {
    const path = `filiais/${filial.id}/${COLECAO_DEFAULT}/${DOC_ID}`;
    // Both places: `default` (written here or by the app) and the legacy auto-id docs.
    const docs: DocLido[] = [
      ...(await lerColecao(ctx.db, filial.id, COLECAO_DEFAULT)),
      ...(await lerColecao(ctx.db, filial.id, COLECAO_LEGADA)),
    ];
    docsScanned += docs.length;

    log(`\n[${NOME}] ${String(filial.get('razaoSocial') ?? '-')}`);
    log(`    filial    ${filial.id}  CNPJ ${String(filial.get('cnpj') ?? '-')}`);
    for (const d of docs) log(`    stored    ${d.colecao}/${d.id}: ${resumo(d.dados)}`);

    const plano = planejar(docs);
    let veredito: Veredito = plano.veredito;
    let conferencia: ResultadoDaConferencia | null = null;
    if (plano.emVigor !== null) {
      const notas = await lerNotas(ctx.db, filial.id, plano.emVigor);
      docsScanned += notas.length;
      conferencia = conferir(plano.emVigor, notas);
      log(`    invoices  ${descreverConferencia(plano.emVigor, conferencia)}`);
      if (plano.emVigor.ambiente !== AMBIENTE_NFE.producao) {
        log(`    ⚠️ ${COLECAO_DEFAULT}/${DOC_ID} is set to homologação`);
      }
      // The copy is refused; a `default` already in place is only reported.
      if (plano.acao === 'copiar' && conferencia.resultado === CONFERENCIA.atrasado) {
        veredito = VEREDITO.contadorAtrasado;
      }
    }

    if (plano.acao === 'copiar' && veredito === VEREDITO.copiar) {
      if (plano.naoCopiados.length > 0) {
        log(`    left out  ${plano.naoCopiados.join(', ')} (not part of the model)`);
      }
      if (ctx.apply && !(await criar(ctx, path, plano.conteudo))) {
        veredito = VEREDITO.criadoPorOutro;
      } else {
        for (const [campo, valor] of Object.entries(plano.conteudo)) {
          ctx.sink.change(path, campo, null, valor);
        }
        docsChanged += 1;
        log(
          `    ${ctx.apply ? 'CREATED ' : 'TO CREATE'} ${path}; next invoice: ` +
            `série ${plano.emVigor.serie}, number ${plano.emVigor.numeracao_atual + 1}`,
        );
      }
    }

    contagem.set(veredito, (contagem.get(veredito) ?? 0) + 1);
    if (veredito !== VEREDITO.copiar) {
      ctx.sink.skip(
        path,
        '(document)',
        { armazenados: docs.map((d) => `${d.colecao}/${d.id}: ${resumo(d.dados)}`), conferencia },
        veredito,
      );
      const detalhe = plano.acao === 'nada' ? `: ${plano.detalhe}` : '';
      log(`    ${RESOLVIDOS.has(veredito) ? 'unchanged' : 'NOT TOUCHED'} ${veredito}${detalhe}`);
    }
    const aConferir =
      conferencia !== null &&
      (conferencia.resultado === CONFERENCIA.naoVerificado ||
        conferencia.resultado === CONFERENCIA.atrasado);
    if (!RESOLVIDOS.has(veredito) || aConferir) {
      pendentes.push(`${filial.id} (${veredito}${aConferir ? `, ${conferencia!.resultado}` : ''})`);
    }
  }

  log(
    `\n[${NOME}] ${filiais.length} filiais: ` +
      [...contagem.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, n]) => `${k}=${n}`)
        .join(' '),
  );
  if (pendentes.length > 0) {
    log(`[${NOME}] ⚠️ for a person to look at:\n    ${pendentes.join('\n    ')}`);
  }
  log(
    `[${NOME}] Compare every série and number above with the LAST invoice in the legacy app: ` +
      'an invoice issued there after the export is in no report here.',
  );
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) await runMigration(NOME, migrar);
