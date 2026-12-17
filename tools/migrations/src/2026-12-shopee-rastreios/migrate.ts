import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { escritasDe, isMainModule, runMigration, type MigrationContext } from '../runner';
import { planRastreios } from './transform';

const PAGE_SIZE = 300;

export async function run(ctx: MigrationContext) {
  const query = ctx.db
    .collection('pedidos')
    .select(
      'freteInicial.externalOptionIntegracao',
      'freteInicial.pacotes',
      'freteInicial.rastreiosPacotes',
    )
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  let docsScanned = 0;
  let docsChanged = 0;

  while (true) {
    const snapshot = await (cursor ? query.startAfter(cursor) : query).get();
    docsScanned += snapshot.size;
    const writes = snapshot.docs.flatMap((doc) => {
      const data = planRastreios(doc.data().freteInicial);
      if (data) return [{ ref: doc.ref, data, lastUpdateTime: doc.updateTime }];
      return [];
    });
    const { resultados, primeiraFalha } = await ctx.writer.updateGuardedMany(
      writes,
      escritasDe(ctx),
    );
    resultados.forEach((result, index) => {
      if (result?.status !== 'fulfilled') return;
      const path = writes[index]!.ref.path;
      if (result.value) {
        ctx.sink.change(path, 'freteInicial.rastreiosPacotes', 'desatualizada', 'atualizada');
        docsChanged += 1;
      } else {
        ctx.sink.skip(
          path,
          'freteInicial.rastreiosPacotes',
          null,
          'documento alterado depois da leitura',
        );
      }
    });
    if (primeiraFalha) throw primeiraFalha.reason;
    if (snapshot.size < PAGE_SIZE) break;
    cursor = snapshot.docs.at(-1);
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('shopee-rastreios', run, process.argv.slice(2), {
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
