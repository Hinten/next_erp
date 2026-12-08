/* eslint-disable no-console -- a CLI probe: stdout is what the operator pastes back */
import { FieldPath, v1, type Firestore } from 'firebase-admin/firestore';
import { migrationCredentials, migrationDb } from '../admin';
import { duracao } from '../caminhada';
import { isMainModule, MigrationArgError } from '../runner';
import { formatarMs, formatarTabela } from '../2026-12-medir-caminhadas-pedidos/medicao';
import {
  CHAMADAS_POR_CANAL_ABERTO,
  espacados,
  lerArgsCenso,
  medirDegrau,
  montarAmostra,
  motivoDeParada,
  rodarSonda,
  type Amostra,
  type Chamada,
  type Degrau,
  type Medida,
} from './sondaCenso';
import { poolAll } from './walk';

/**
 * `medir:censo-whatsapp`: a READ-ONLY probe of the subcollection census (one
 * `listCollections` per moved document). It answers whether more calls in
 * flight, more gRPC channels or a cheaper request shape make it faster. Every
 * call takes a different `mensagem` document, so no step reads what another one
 * warmed up. Runbook: `whatsapp-contato-cliente.README.md`.
 */

/** Documents the census visited on `migracacao-teste`, 2026-12-08. */
const DOCUMENTOS_DO_CENSO = 213_324;
const PAGINA = 1000;
const PAGINAS_DA_AMOSTRA = 64;
const PRAZO_POR_CHAMADA_MS = 30_000;
const ATRASO_DA_LEITURA_MS = 60_000;

type ClienteBruto = InstanceType<typeof v1.FirestoreClient>;

/** gRPC errors carry a numeric `code` and a string `details`. */
function codigoGrpc(err: unknown): { code: number; message: string } | null {
  if (!(err instanceof Error) || !('code' in err) || typeof err.code !== 'number') return null;
  return { code: err.code, message: err.message };
}

/**
 * Key-only pages of the `mensagem` group, starting at chats evenly spaced over
 * the collection. Each page is a bounded seek on the group's key index.
 */
export async function colherAmostra(db: Firestore): Promise<Amostra> {
  const chats: string[] = [];
  for (;;) {
    let q = db.collection('chat').select().orderBy(FieldPath.documentId()).limit(PAGINA);
    const ultimo = chats.at(-1);
    if (ultimo !== undefined) q = q.startAfter(ultimo);
    const pagina = await q.get();
    for (const d of pagina.docs) chats.push(d.id);
    if (pagina.size < PAGINA) break;
  }
  const paginas = await poolAll(espacados(chats, PAGINAS_DA_AMOSTRA), 8, async (id) => {
    const pagina = await db
      .collectionGroup('mensagem')
      .where(FieldPath.documentId(), '>=', db.doc(`chat/${id}/mensagem/!`))
      .orderBy(FieldPath.documentId())
      .limit(PAGINA)
      .select()
      .get();
    return pagina.docs.map((d) => d.ref.path).filter((p) => p.startsWith('chat/'));
  });
  return montarAmostra(paginas);
}

/** The call for one step. `clientes` is used round-robin, one channel each. */
export function chamadaDe(
  degrau: Degrau,
  db: Firestore,
  clientes: readonly ClienteBruto[],
  raiz: string,
): Chamada {
  if (degrau.forma === 'sdk')
    return async (caminho) => (await db.doc(caminho).listCollections()).length > 0;
  return async (caminho, indice) => {
    const cliente = clientes[indice % degrau.canais]!;
    const passado = Date.now() - ATRASO_DA_LEITURA_MS;
    const [ids] = await cliente.listCollectionIds(
      {
        parent: `${raiz}/${caminho}`,
        ...(degrau.forma === 'pagina-1' ? { pageSize: 1 } : {}),
        ...(degrau.forma === 'leitura-passada'
          ? { readTime: { seconds: Math.floor(passado / 1000), nanos: 0 } }
          : {}),
      },
      // No retry: gax would hide RESOURCE_EXHAUSTED behind up to 10 min of backoff.
      { autoPaginate: false, retry: null, timeout: PRAZO_POR_CHAMADA_MS },
    );
    return ids.length > 0;
  };
}

const rotulo = (d: Degrau): string =>
  `${d.forma} · ${d.largura} in flight · ${d.canais} channel(s) · ${d.ordem}`;

function linha(m: Medida, cpu: number): string[] {
  const erros = [...m.erros].map(([c, n]) => `${c}×${n}`).join(' ');
  return [
    rotulo(m.degrau),
    m.porSegundo.toFixed(1),
    formatarMs(m.p50),
    formatarMs(m.p95),
    formatarMs(m.primeiraMs),
    String(m.naJanela),
    String(m.chamadas),
    erros === '' ? '-' : erros,
    String(m.comFilhos),
    `${(cpu * 100).toFixed(0)}%`,
    m.porSegundo > 0 ? duracao((DOCUMENTOS_DO_CENSO / m.porSegundo) * 1000) : '-',
  ];
}

async function main(argv: readonly string[]): Promise<void> {
  const opcoes = lerArgsCenso(argv);
  if (process.env.FIRESTORE_EMULATOR_HOST)
    throw new MigrationArgError(
      'FIRESTORE_EMULATOR_HOST is set: this probe times a real database.',
    );
  const db = migrationDb(opcoes.projectId, opcoes.serviceAccountPath);
  const credenciais = migrationCredentials(opcoes.projectId, opcoes.serviceAccountPath);
  const raiz = `projects/${opcoes.projectId}/databases/${db.databaseId}/documents`;
  const maximo = Math.max(32, ...opcoes.larguras);
  const clientes = Array.from(
    { length: Math.ceil(maximo / CHAMADAS_POR_CANAL_ABERTO) },
    () =>
      new v1.FirestoreClient({
        projectId: opcoes.projectId,
        credentials: {
          client_email: credenciais.clientEmail,
          private_key: credenciais.privateKey,
        },
        // As the Admin SDK does: otherwise grpc-js may share one connection.
        'grpc.use_local_subchannel_pool': 1,
      }),
  );
  console.log(
    `[medir:censo-whatsapp] project=${opcoes.projectId} database=${db.databaseId} READ-ONLY. ` +
      `Start ${new Date().toISOString()}`,
  );
  const t0 = performance.now();
  const amostra = await colherAmostra(db);
  console.log(
    `[medir:censo-whatsapp] sample: ${amostra.porChave.length} by key + ` +
      `${amostra.espalhada.length} spread, in ${duracao(performance.now() - t0)}`,
  );
  const posicao = { 'por-chave': 0, espalhada: 0 };
  const listas = { 'por-chave': amostra.porChave, espalhada: amostra.espalhada };
  const tabela = [
    'step|per s|p50|p95|1st answer|in window|calls|errors (code×n)|with children|CPU|one pass'.split(
      '|',
    ),
  ];
  const inicio = new Date();
  const { medidas, parada } = await rodarSonda(opcoes, async (degrau) => {
    console.log(`[medir:censo-whatsapp] ${rotulo(degrau)} …`);
    const parede = performance.now();
    const cpu0 = process.cpuUsage();
    const medida = await medirDegrau(
      degrau,
      () => listas[degrau.ordem][posicao[degrau.ordem]++],
      chamadaDe(degrau, db, clientes, raiz),
      codigoGrpc,
    );
    const cpu = process.cpuUsage(cpu0);
    const uso = (cpu.user + cpu.system) / 1000 / (performance.now() - parede);
    tabela.push(linha(medida, uso));
    const motivo = motivoDeParada(medida);
    console.log(
      `[medir:censo-whatsapp]   ${medida.porSegundo.toFixed(1)}/s, p50 ${formatarMs(medida.p50)}` +
        (motivo === null ? '' : ` — ${motivo}`),
    );
    return medida;
  });
  const total = medidas.reduce((s, m) => s + m.chamadas, 0);
  console.log(`\n${formatarTabela(tabela)}`);
  console.log(
    `\n"one pass" = ${DOCUMENTOS_DO_CENSO} documents at that rate. ` +
      `${parada === null ? 'Every step ran.' : `STOPPED: ${parada}.`}`,
  );
  console.log(
    `${total} listCollectionIds calls between ${inicio.toISOString()} and ${new Date().toISOString()} ` +
      '(the API does not return read units per call: read them in Cloud Monitoring for this window).',
  );
  await Promise.all(clientes.map((c) => c.close()));
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof MigrationArgError)) throw err;
    console.error(err.message);
    process.exitCode = 1;
  }
}
