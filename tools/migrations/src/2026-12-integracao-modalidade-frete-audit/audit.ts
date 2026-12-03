import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  classificarValor,
  ehAchado,
  montarLinhaDaConta,
  resumir,
  type ClasseDoValor,
  type ContaLida,
  type EfeitoNaImportacao,
  type LinhaDaConta,
} from './predicate';

/**
 * AUDIT (read-only, #1091 — folded into #1208, Phase 4): list every
 * `integracao` whose `modalidadeFreteImportacao` is anything other than absent,
 * `null`, `'1'` or `'2'`, with what that value does in the conta's order import.
 * The why is in `predicate.ts`; the runbook is
 * `integracao-modalidade-frete.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:integracao-modalidade-frete --project <id>
 *
 * ## No `--apply`, by construction
 *
 * A listed conta is decided by a human: a seller who genuinely ships CIF keeps
 * it; a legacy mis-set is cleared to `null` on that one doc. The flag is
 * REJECTED rather than ignored; there is no write path in this file.
 *
 * ## One key walk, projected away from the credentials
 *
 * `integracao` is small, but it is walked the standard way — `orderBy(documentId())`
 * on the declared `integracao(__name__ ASC)` key index (#1895, `key-walks.json`) —
 * and PROJECTED to the four fields the audit reads. The projection is also a
 * safety property: an `integracao` doc can carry tokens and seller secrets, and
 * none of them crosses the wire or reaches the JSONL.
 */

const PAGE_SIZE = 300;

/** The runner's log name — the JSONL lands at `out/<stamp>-integracao-modalidade-frete-dryrun.jsonl`. */
export const NOME_DA_AUDITORIA = 'integracao-modalidade-frete';

/**
 * The ONLY `integracao` fields the walk fetches. ⚠️ A closed list: a field the
 * predicate reads that is missing here arrives `undefined` — drop
 * `modalidadeFreteImportacao` and every conta reads `sem-valor`, a clean zero.
 * `audit.test.ts` drives the walk through a fake that really projects.
 */
export const CAMPOS_DA_CONTA = [
  'modalidadeFreteImportacao',
  'tipo',
  'nome',
  'ativo',
] as const satisfies readonly Exclude<keyof ContaLida, 'id' | 'temCampo'>[];

async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function lerConta(doc: QueryDocumentSnapshot): ContaLida {
  const data = doc.data() as Record<string, unknown>;
  return {
    id: doc.id,
    // `hasOwn`, not `!= null`: under a projection an ABSENT field is missing
    // from `data()`, while a stored `null` is present — both read `sem-valor`,
    // but the row must not pretend they are the same thing.
    temCampo: Object.hasOwn(data, 'modalidadeFreteImportacao'),
    modalidadeFreteImportacao: data.modalidadeFreteImportacao,
    tipo: data.tipo,
    nome: data.nome,
    ativo: data.ativo,
  };
}

const DESCRICAO_DO_EFEITO: Record<EfeitoNaImportacao, string> = {
  'frete-na-nota':
    "'0' em Mercado Livre/Shopee/Amazon — o frete pago ao marketplace entra no vNF e no vFrete",
  'modalidade-nao-padrao':
    "'3'/'4'/'9' em Mercado Livre/Shopee/Amazon — o modFrete semeado descreve mal o envio",
  'li-sem-efeito':
    "'0' na Loja Integrada — sem efeito: o LI já importa CIF quando há frete, e CIF é o padrão dele",
  'li-so-pedido-sem-frete': "'3'/'4'/'9' na Loja Integrada — decide só os pedidos SEM frete",
  'sem-importador': 'tipo sem importador de pedidos — inerte hoje',
  'schema-recusa': 'valor fora do enum — o integracaoSchema recusa; revisar à mão',
};

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is a read-only AUDIT (#1091), not a migration: it has no --apply path. Each listed ' +
        'conta is decided by a human — keep a genuine CIF seller, clear a legacy mis-set to null ' +
        'on that one doc. Read the JSONL under out/.',
    );
  }

  const classes: ClasseDoValor[] = [];
  const linhas: LinhaDaConta[] = [];
  for await (const docs of pagesByDocId(
    ctx.db.collection('integracao').select(...CAMPOS_DA_CONTA),
  )) {
    for (const doc of docs) {
      const conta = lerConta(doc);
      const { classe } = classificarValor(conta.temCampo, conta.modalidadeFreteImportacao);
      classes.push(classe);
      if (!ehAchado(classe)) continue;
      const linha = montarLinhaDaConta(conta, classe);
      linhas.push(linha);
      // `field` is the EFFECT, so the file greps by what matters (`frete-na-nota`);
      // `from` is null because this script can never write.
      ctx.sink.change(`integracao/${conta.id}`, linha.efeito, null, linha);
    }
  }

  const r = resumir(classes, linhas);
  log(
    `[${NOME_DA_AUDITORIA}] ${r.total} conta(s): sem valor (null/ausente)=${r.semValor}, ` +
      `'1'/'2' (seguras)=${r.segura}, listadas=${linhas.length}`,
  );
  for (const efeito of Object.keys(DESCRICAO_DO_EFEITO) as EfeitoNaImportacao[]) {
    const n = r.porEfeito[efeito] ?? 0;
    if (n === 0 && efeito !== 'frete-na-nota') continue;
    log(`[${NOME_DA_AUDITORIA}]   ${efeito}: ${n} — ${DESCRICAO_DO_EFEITO[efeito]}`);
  }
  for (const l of linhas.filter((x) => x.efeito === 'frete-na-nota')) {
    log(
      `[${NOME_DA_AUDITORIA}]   ⚠️ integracao/${l.integracaoId} (${l.tipoRotulo ?? l.tipo}` +
        `${l.nome ? `, ${l.nome}` : ''}, ativo=${String(l.ativo)}) -> '${String(l.valorArmazenado)}'`,
    );
  }
  log(
    `[${NOME_DA_AUDITORIA}] esperado: nenhuma linha frete-na-nota. Registre o resultado no #1208.`,
  );
  log(`[${NOME_DA_AUDITORIA}] somente leitura: nenhum documento foi alterado.`);
  return { docsScanned: r.total, docsChanged: linhas.length };
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

if (isMainModule(import.meta.url)) {
  await runMigration(NOME_DA_AUDITORIA, run, process.argv.slice(2), { reportOnly: true });
}

export { run };
