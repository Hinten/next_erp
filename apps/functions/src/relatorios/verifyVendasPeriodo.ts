/** Read-only staging probe. No order content, account names or amounts in the output. */
import { Firestore } from '@google-cloud/firestore';
import { janelasVendas, vendasPeriodoConsultaSchema } from '@delfrance/schemas';
import { buildVendasPeriodoPipeline } from './consultarVendasPeriodo';

const [projectId, inicio, fim] = process.argv.slice(2);
if (
  !projectId ||
  projectId !== process.env.FIREBASE_PROJECT_ID ||
  process.env.FIRESTORE_EMULATOR_HOST
) {
  throw new Error('Supply the configured staging FIREBASE_PROJECT_ID and two ISO dates.');
}
const ranges = janelasVendas(vendasPeriodoConsultaSchema.parse({ inicio, fim }), Date.now());
if (!ranges?.anterior) throw new Error('Choose two comparable periods.');
const db = new Firestore({ projectId, databaseId: 'default' });
try {
  for (const range of [ranges.atual, ranges.anterior]) {
    const start = performance.now();
    const result = await buildVendasPeriodoPipeline(db, range).execute({
      explainOptions: { mode: 'analyze', outputFormat: 'text' },
    });
    const plan = result.explainStats?.text;
    process.stdout.write(
      JSON.stringify({
        inicio: range.inicio,
        groups: result.results.length,
        elapsedMs: performance.now() - start,
        groupJsonBytes: Buffer.byteLength(JSON.stringify(result.results.map((row) => row.data()))),
      }) + '\n',
    );
    if (!plan) throw new Error('No plan returned. Select dates containing orders.');
    process.stdout.write(plan + '\n');
    if (/TableScan/.test(plan)) throw new Error('Full table scan on pedidos.');
  }
} finally {
  await db.terminate();
}
