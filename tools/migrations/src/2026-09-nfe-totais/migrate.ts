import {
  FieldPath,
  type Query,
  type QueryDocumentSnapshot,
  type DocumentData,
} from 'firebase-admin/firestore';

import { extrairTotaisNFe } from '@delfrance/integrations-nfe/http-provider';

import {
  isNotFound,
  WRITE_VERDICT,
  type WriteVerdict,
} from '../2026-08-produto-ultima-modificacao/transform';
import { Andamento, caminharEscrevendo, type Resultado } from '../caminhada';
import {
  escritasDe,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { Resumo } from './resumo';
import { indexarFiliais, planejarNota, type FilialLida, type PlanoNota } from './transform';

/**
 * Backfill: dar a toda NF-e autorizada o bloco `totais` que a emissão passou a
 * gravar (#1491) e o `filialId` que o modelo legado nunca teve — numa caminhada
 * só, porque estes são os documentos mais pesados do corpus. Idempotente,
 * dry-run por padrão.
 * Runbook: `tools/migrations/nfe-totais.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:nfe-totais --project <id>
 *   pnpm --filter @delfrance/migrations migrate:nfe-totais --project <id> --report-only
 *   pnpm --filter @delfrance/migrations migrate:nfe-totais --project <id> --apply [--escritas 96]
 *
 * ⚠️ **Isto LIGA a feature; não arruma nada.** A apuração mensal conta como
 * `notasIlegiveis` toda nota aprovada da janela sem `totais.receitaBruta` e se
 * recusa a publicar uma alíquota enquanto houver uma. Antes desta passada, TODA
 * nota anterior à fatia 1 está nessa conta — ou seja, nenhuma alíquota é
 * promovida em lugar nenhum.
 *
 * ⚠️ **Varredura completa do grupo, sem filtro de estado.** Firestore não sabe
 * filtrar "campo ausente" (uma chave que não existe não está em índice nenhum),
 * então não há query que devolva só as notas sem bloco. Um `where('estado', ...)`
 * cortaria as rejeitadas — que não têm XML e são baratas — ao custo de um índice
 * composto novo, e deixaria de fora as canceladas, que CONSERVAM o
 * `xml_nfe_proc` e o bloco. A regra aqui é a mesma da emissão, e é a única que
 * mantém "tem `xml_nfe_proc` e não tem `totais`" com um significado só: toda
 * nota que carrega o XML autorizado recebe o bloco, qualquer que seja o estado.
 * Quem decide o que é receita é a apuração (que soma só `aprovada`), não este
 * script.
 *
 * ⚠️ **Rule 7: tier 1.** `totais` alone was tier 0 — both writers compute the
 * same function of the same immutable bytes. `filialId` is not: it also depends
 * on the `filiais` register and on "the note has none", both read before the
 * write, while the emitter stamps the filial of the pedido's integração. So each
 * write is a field-scoped `update` carrying its snapshot's `lastUpdateTime`; a
 * note changed since the read is a logged skip, and a re-run re-reads it.
 */

/**
 * These are the largest rows of the corpus (a whole NF-e XML each), and up to
 * four pages are in memory at once: `PAGINAS_ABERTAS` plus the one read ahead.
 * At ≈30 KB a note, 300 keeps that near 40 MB while tripling what each read
 * round trip carries; the reads are what this pass waits for.
 */
const PAGE_SIZE = 300;

/**
 * Só o que a decisão lê. `xml_assinado`, `xml_epec_proc` e `infNFe` também são
 * XMLs inteiros e não interessam a esta passada.
 *
 * ⚠️ No Enterprise isto NÃO reduz a conta — a cobrança é por dado varrido e o
 * documento é lido de qualquer jeito; o que economiza é rede e memória. E é
 * seguro só porque o write é um `update` de campos: gravar um documento lido pela
 * metade com `set` apagaria tudo que a projeção deixou de fora.
 *
 * ⚠️ `estado` e `data_emissao` não entram na DECISÃO — entram na MEDIÇÃO do
 * `Resumo`, que aqui é de graça.
 */
export const CAMPOS = [
  'xml_nfe_proc',
  'totais',
  'chave',
  'filialId',
  'estado',
  'data_emissao',
] as const;

/** Pagina por chave de documento — cursor estável, memória limitada. */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot<DocumentData>[]> {
  let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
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

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** A handful of documents, read once. No key walk, so no `__name__` index. */
async function lerFiliais(ctx: MigrationContext): Promise<FilialLida[]> {
  const snap = await ctx.db.collection('filiais').select('cnpj', 'razaoSocial').get();
  return snap.docs.map((doc) => ({
    id: doc.id,
    cnpj: doc.get('cnpj') as unknown,
    razaoSocial: doc.get('razaoSocial') as unknown,
  }));
}

/** Uma nota que esta passada grava ou que um humano precisa ver. */
interface Linha {
  readonly doc: QueryDocumentSnapshot<DocumentData>;
  readonly dados: DocumentData;
  readonly plano: PlanoNota;
}

type Escrita = Linha & { readonly patch: NonNullable<PlanoNota['patch']> };

/** The skips a human has to look at. The silent ones are only counted. */
function logarPulos(ctx: MigrationContext, { doc, dados, plano }: Linha): void {
  const { totais, filial } = plano;
  if (totais.motivo === 'ilegivel') {
    ctx.sink.skip(doc.ref.path, 'totais', null, 'xml_nfe_proc presente mas ilegível');
  }
  if (filial.acao === 'pular' && filial.detalhe !== null) {
    ctx.sink.skip(
      doc.ref.path,
      'filialId',
      dados.filialId ?? null,
      `${filial.motivo}: ${filial.detalhe}`,
    );
  }
}

/**
 * ⚠️ `from` é o valor ANTERIOR, e aqui ele é a única coisa que registra o bloco
 * que foi sobrescrito: um `divergente` saiu de um parser mais velho e NÃO é
 * reproduzível a partir do XML. O motivo vai no rótulo do campo.
 */
function logarEscrita(ctx: MigrationContext, { doc, dados, plano, patch }: Escrita): void {
  if (patch.totais !== undefined) {
    const campo = `totais (${plano.totais.motivo})`;
    ctx.sink.change(doc.ref.path, campo, dados.totais ?? null, patch.totais);
  }
  if (patch.filialId !== undefined) {
    ctx.sink.change(doc.ref.path, 'filialId', dados.filialId ?? null, patch.filialId);
  }
}

/** The migration body. Exported for `migrate.test.ts`. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const filiais = await lerFiliais(ctx);
  const indice = indexarFiliais(filiais);
  if (indice.porCnpj.size === 0) {
    // Before the long walk: every note would come out `cnpj-sem-filial`.
    throw new Error(
      '[nfe-totais] nenhuma filial com CNPJ legível em `filiais` — importe-as antes.',
    );
  }
  const resumo = new Resumo(filiais, indice);
  const planejar = (doc: QueryDocumentSnapshot<DocumentData>): Linha => {
    const dados = doc.data();
    const plano = planejarNota(dados, indice, extrairTotaisNFe);
    resumo.somar(dados, plano);
    return { doc, dados, plano };
  };
  const paginas = pagesByDocId(ctx.db.collectionGroup('nfev4').select(...CAMPOS));

  // `--report-only`: classifica e conta, sem escrever e sem log por documento.
  if (ctx.reportOnly) {
    for await (const docs of paginas) docs.forEach(planejar);
    log(resumo.linhas().join('\n'));
    return { docsScanned: resumo.notas, docsChanged: 0 };
  }

  const andamento = new Andamento({ rotulo: 'nfe-totais' });
  let ilegiveis = 0;

  const planejarPagina = (docs: QueryDocumentSnapshot<DocumentData>[]) => {
    const linhas = docs.map(planejar);
    andamento.lidos += linhas.length;
    const escritas = linhas.flatMap((linha): Escrita[] =>
      linha.plano.patch === null ? [] : [{ ...linha, patch: linha.plano.patch }],
    );
    return {
      escritas,
      emitir: (resultados: ReadonlyArray<Resultado<WriteVerdict>>) => {
        for (const linha of linhas) {
          if (linha.plano.totais.motivo === 'ilegivel') ilegiveis += 1;
          logarPulos(ctx, linha);
        }
        escritas.forEach((escrita, i) => {
          const r = resultados[i];
          // Never started, or a fault `caminharEscrevendo` rethrows after this.
          if (r?.status !== 'fulfilled') return;
          if (r.value === WRITE_VERDICT.landed) {
            logarEscrita(ctx, escrita);
            andamento.escritos += 1;
          } else {
            const campos = Object.keys(escrita.patch).join('+');
            ctx.sink.skip(escrita.doc.ref.path, campos, null, r.value);
            andamento.conflitos += 1;
          }
        });
      },
    };
  };

  const escrever = ({ doc, patch }: Escrita): Promise<WriteVerdict> =>
    ctx.writer.updateGuarded(doc.ref, { ...patch }, doc.updateTime).then(
      (gravou) => (gravou ? WRITE_VERDICT.landed : WRITE_VERDICT.changedSinceRead),
      (err: unknown) => {
        // Rule 6: a numeric gRPC code check, everything else rethrown.
        if (isNotFound(err)) return WRITE_VERDICT.deleted;
        throw err;
      },
    );

  await caminharEscrevendo(paginas, planejarPagina, escrever, {
    escritas: escritasDe(ctx),
    andamento,
    medirEscritas: ctx.apply,
  });

  log(resumo.linhas().join('\n'));
  if (andamento.conflitos > 0) {
    log(
      `[nfe-totais] ⚠️ ${andamento.conflitos} nota(s) mudaram depois da leitura e NÃO foram ` +
        'gravadas. Rode de novo.',
    );
  }
  if (ilegiveis > 0) {
    // ⚠️ Uma só já BLOQUEIA a publicação da alíquota: o número tem de ser lido.
    log(
      `[nfe-totais] ⚠️ ${ilegiveis} nota(s) com XML autorizado e ILEGÍVEL — enquanto ` +
        'existirem na janela, a apuração mensal não publica alíquota. Estão nomeadas no JSONL.',
    );
  }
  return { docsScanned: andamento.lidos, docsChanged: andamento.escritos };
}

if (isMainModule(import.meta.url)) {
  runMigration('nfe-totais', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
