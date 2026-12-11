import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { escritasDe, isMainModule, runMigration, type MigrationContext } from '../runner';
import { CLIENTE_BUSCA_FIELDS, planClienteBusca } from './transform';

const PAGE_SIZE = 300;

export async function run(ctx: MigrationContext) {
  const query = ctx.db
    .collection('clientes')
    .select(...CLIENTE_BUSCA_FIELDS)
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  let docsScanned = 0;
  let docsChanged = 0;

  while (true) {
    const snapshot = await (cursor ? query.startAfter(cursor) : query).get();
    docsScanned += snapshot.size;
    const writes = snapshot.docs.flatMap((doc) => {
      const data = planClienteBusca(doc.data());
      if (data) return [{ ref: doc.ref, data, lastUpdateTime: doc.updateTime }];
      ctx.sink.skip(doc.ref.path, 'buscaCliente', null, 'termos atualizados');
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
        ctx.sink.change(path, 'buscaCliente', 'desatualizada', 'atualizada');
        docsChanged += 1;
      } else {
        ctx.sink.skip(path, 'buscaCliente', null, 'documento alterado depois da leitura');
      }
    });
    if (primeiraFalha) throw primeiraFalha.reason;
    if (snapshot.size < PAGE_SIZE) break;
    cursor = snapshot.docs.at(-1);
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('cliente-busca', run, process.argv.slice(2), {
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
