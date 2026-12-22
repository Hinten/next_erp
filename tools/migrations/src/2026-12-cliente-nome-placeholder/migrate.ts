import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { ORIGEM_CONVERSA, idFromRef } from '@delfrance/schemas';
import { escritasDe, isMainModule, runMigration, type MigrationContext } from '../runner';
import {
  CLIENTE_FIELDS,
  CONVERSA_FIELDS,
  categoriaNome,
  planNomeCliente,
  planNomeConversa,
  type PlanoNome,
} from './transform';

const PAGE_SIZE = 300;

interface Escrita {
  ref: QueryDocumentSnapshot['ref'];
  data: Record<string, unknown>;
  lastUpdateTime: QueryDocumentSnapshot['updateTime'];
  plano: PlanoNome;
}

/** Each write is preconditioned on the read: a concurrent edit is skipped and logged, never overwritten. */
async function gravar(ctx: MigrationContext, writes: Escrita[]): Promise<number> {
  const { resultados, primeiraFalha } = await ctx.writer.updateGuardedMany(writes, escritasDe(ctx));
  let alterados = 0;
  resultados.forEach((result, index) => {
    if (result?.status !== 'fulfilled') return;
    const { ref, plano } = writes[index]!;
    if (result.value) {
      ctx.sink.change(ref.path, `nome:${plano.categoria}`, plano.antes, plano.patch.nome);
      alterados += 1;
    } else {
      ctx.sink.skip(ref.path, 'nome', plano.antes, 'documento alterado depois da leitura');
    }
  });
  if (primeiraFalha) throw primeiraFalha.reason;
  return alterados;
}

async function caminhar(
  ctx: MigrationContext,
  collection: 'clientes' | 'chat',
  fields: readonly string[],
  planejar: (docs: QueryDocumentSnapshot[]) => Promise<Escrita[]>,
) {
  const query = ctx.db
    .collection(collection)
    .select(...fields)
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  let scanned = 0;
  let changed = 0;
  while (true) {
    const snapshot = await (cursor ? query.startAfter(cursor) : query).get();
    scanned += snapshot.size;
    changed += await gravar(ctx, await planejar(snapshot.docs));
    if (snapshot.size < PAGE_SIZE) break;
    cursor = snapshot.docs.at(-1);
  }
  return { scanned, changed };
}

export async function run(ctx: MigrationContext) {
  // Clientes first: a conversa falls back to its own phone when its cliente's
  // name is a placeholder, so the result does not depend on this order.
  const clientes = await caminhar(ctx, 'clientes', CLIENTE_FIELDS, async (docs) =>
    docs.flatMap((doc) => {
      const plano = planNomeCliente(doc.data());
      return plano
        ? [{ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime, plano }]
        : [];
    }),
  );
  const conversas = await caminhar(ctx, 'chat', CONVERSA_FIELDS, async (docs) => {
    // Only placeholder-named WhatsApp conversas need their cliente's name.
    const candidatas = docs.filter(
      (doc) =>
        doc.get('origem') === ORIGEM_CONVERSA.whatsapp && categoriaNome(doc.get('nome')) != null,
    );
    const clienteIds = [
      ...new Set(
        candidatas.flatMap((doc) => {
          const id = idFromRef(String(doc.get('clienteOuterRef') ?? ''));
          return id ? [id] : [];
        }),
      ),
    ];
    const lidos = clienteIds.length
      ? await ctx.db.getAll(...clienteIds.map((id) => ctx.db.collection('clientes').doc(id)), {
          fieldMask: ['nome'],
        })
      : [];
    const nomes = new Map(lidos.map((snap) => [snap.id, snap.get('nome') as unknown]));
    return candidatas.flatMap((doc) => {
      const id = idFromRef(String(doc.get('clienteOuterRef') ?? ''));
      const plano = planNomeConversa(doc.data(), id ? nomes.get(id) : null);
      return plano
        ? [{ ref: doc.ref, data: plano.patch, lastUpdateTime: doc.updateTime, plano }]
        : [];
    });
  });
  // eslint-disable-next-line no-console -- operator-facing per-collection split
  console.log(
    `clientes: ${clientes.changed}/${clientes.scanned} · conversas: ${conversas.changed}/${conversas.scanned}`,
  );
  return {
    docsScanned: clientes.scanned + conversas.scanned,
    docsChanged: clientes.changed + conversas.changed,
  };
}

if (isMainModule(import.meta.url)) {
  runMigration('cliente-nome-placeholder', run, process.argv.slice(2), {
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
