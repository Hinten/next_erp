/* eslint-disable no-console -- a CLI audit: stdout is what the operator pastes back */
import { FieldPath, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { migrationCredentials, migrationDb } from '../admin';
import { isMainModule, MigrationArgError } from '../runner';
import { Inventario } from './inventario';

/**
 * `audit:outer-ref` — READ-ONLY second opinion on `migrate:outer-ref-formato`
 * (runbook: `outer-ref-auditoria.README.md`). It reads WHOLE documents, visits
 * every value whatever its field is called, and counts what looks like a
 * document reference. It shares no code with that migration, writes nothing to
 * Firestore or to disk, and prints counts and field paths only.
 *
 *   pnpm --filter @delfrance/migrations audit:outer-ref --project <id>
 *        [--service-account <key>] [--target a,b] [--max N]
 *
 * ---- Cost. A collection with a declared key index is paged by it once. One
 * without is read by a SINGLE unsorted pipeline with a `limit`, never paged: a
 * key-ordered page there would scan the whole collection every time.
 */

type Leitura = 'raiz' | 'grupo' | 'sem-indice';

export interface Alvo {
  colecao: string;
  leitura: Leitura;
  /** Documents on the production copy (census of 2026-12-08), when known. */
  docs?: number;
  /** Read at most this many (the first ones in key order, or any without an index). */
  max?: number;
}

const r = (colecao: string, docs?: number, max?: number): Alvo => ({
  colecao,
  leitura: 'raiz',
  docs,
  max,
});
const g = (colecao: string, docs?: number, max?: number): Alvo => ({
  colecao,
  leitura: 'grupo',
  docs,
  max,
});
const s = (colecao: string): Alvo => ({ colecao, leitura: 'sem-indice', max: 2_000 });

/** Large collections whose documents repeat one shape: a sample is enough. */
const AMOSTRA = 20_000;

/** Largest first, so no long walk is left alone at the end. */
export const ALVOS: readonly Alvo[] = [
  r('pedidos', 171_976),
  g('mensagem', 355_188),
  g('historicoEstadoPedido', 324_000),
  g('pagamentos', 189_378),
  g('checkout', 98_042),
  r('clientes', 130_575),
  g('orderML', 50_471),
  r('produtos', 39_000),
  r('arquivos', 62_789),
  g('variacaoMercadoLivre', 27_185),
  r('chat', 18_643),
  g('incidentes', 11_594),
  g('prodAmazon', 10_730),
  g('produtoMercadoLivre', 3_189),
  ...['variashopee', 'prodshopee', 'produtolojaintegrada', 'produtoMagalu2', 'imposto'].map((c) =>
    g(c),
  ),
  ...['categorialojaintegrada', 'linkPgtoMercadoPago', 'int_frete', 'regras', 'pagamento'].map(
    (c) => g(c),
  ),
  ...['filiais', 'cce'].map((c) => g(c)),
  ...['categorias', 'integracao', 'tabMedi', 'balanco', 'questionsML', 'metodo_pgto', 'user'].map(
    (c) => r(c),
  ),
  ...['estoques', 'enderecos', 'historicoEstoque', 'historicoDePrecos', 'historicoDeCusto'].map(
    (c) => g(c, undefined, AMOSTRA),
  ),
  // Each one carries a whole NF-e XML.
  g('nfev4', undefined, 2_000),
  ...['checkin', 'pedshopee', 'movimento', 'relatorio', 'historico', 'historicoFtIni'].map(s),
  ...['fotos', 'variacoes', 'grupoDeVariacoes', 'listaDePrecos', 'depositos', 'operacao'].map(s),
  ...['etiquetas', 'pagina', 'publicacao', 'comentarios', 'webchat', 'grupoeconomico'].map(s),
  ...['cargo', 'motivosincidentes', 'bandeirasCartao'].map(s),
];

const POR_PAGINA = 500;
const EM_PARALELO = 4;
const DOCS_POR_AVISO = 50_000;

export interface Resultado {
  alvo: Alvo;
  inventario: Inventario;
  /** The read stopped at `max`, so there may be more documents. */
  amostra: boolean;
  ms: number;
}

async function lerPorChave(db: Firestore, alvo: Alvo, inv: Inventario): Promise<void> {
  const max = alvo.max ?? Infinity;
  const base = (
    alvo.leitura === 'grupo' ? db.collectionGroup(alvo.colecao) : db.collection(alvo.colecao)
  ).orderBy(FieldPath.documentId());
  let cursor: QueryDocumentSnapshot | undefined;
  while (inv.docs < max) {
    const limite = Math.min(POR_PAGINA, max - inv.docs);
    const q = base.limit(limite);
    const snap = await (cursor ? q.startAfter(cursor) : q).get();
    for (const d of snap.docs) {
      inv.somarDocumento(d.data());
      if (inv.docs % DOCS_POR_AVISO === 0) console.log(`  … ${alvo.colecao}: ${inv.docs}`);
    }
    if (snap.size < limite) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

async function lerSemIndice(db: Firestore, alvo: Alvo, inv: Inventario): Promise<void> {
  const snap = await db
    .pipeline()
    .collectionGroup(alvo.colecao)
    .limit(alvo.max ?? 2_000)
    .execute();
  for (const linha of snap.results) inv.somarDocumento(linha.data());
}

/** Exported for the tests: reads `alvos`, {@link EM_PARALELO} at a time. */
export async function auditar(db: Firestore, alvos: readonly Alvo[]): Promise<Resultado[]> {
  const resultados: Resultado[] = [];
  const fila = [...alvos.entries()];
  const trabalhar = async (): Promise<void> => {
    for (let item = fila.shift(); item; item = fila.shift()) {
      const [i, alvo] = item;
      const t0 = performance.now();
      const inventario = new Inventario();
      await (alvo.leitura === 'sem-indice' ? lerSemIndice : lerPorChave)(db, alvo, inventario);
      const ms = performance.now() - t0;
      const amostra = alvo.max !== undefined && inventario.docs >= alvo.max;
      resultados[i] = { alvo, inventario, amostra, ms };
      console.log(
        `  ${alvo.colecao}: ${inventario.docs} documento(s), ${(ms / 1000).toFixed(1)} s`,
      );
    }
  };
  await Promise.all(Array.from({ length: EM_PARALELO }, trabalhar));
  return resultados;
}

/** The report: what is off the canonical form first, the rest after. */
export function relatorio(resultados: readonly Resultado[]): string[] {
  const fora: string[] = [];
  const misturas: string[] = [];
  const canonicas: string[] = [];
  const outros: string[] = [];
  let total = 0;
  for (const { alvo, inventario } of resultados) {
    const { linhas, misturas: ms } = inventario.resultado();
    for (const l of linhas.sort((a, b) => a.campo.localeCompare(b.campo))) {
      const texto = `  ${alvo.colecao}  ${l.campo}  ${l.rotulo}  ${l.n}`;
      const formaDaLinha = l.rotulo.replace(/^chave:/, '');
      if (formaDaLinha.startsWith('outro-caminho')) outros.push(texto);
      else if (formaDaLinha.startsWith('canonica')) canonicas.push(texto);
      else {
        fora.push(texto);
        total += l.n;
      }
    }
    for (const m of ms) {
      misturas.push(
        `  ${alvo.colecao}  ${m.campo}  mapa ${m.mapas}, lista ${m.listas}, escalar ${m.escalares}`,
      );
    }
  }
  const lista = (l: string[]): string[] => (l.length === 0 ? ['  (nenhum)'] : l);
  const docs = resultados.reduce((n, x) => n + x.inventario.docs, 0);
  const amostras = resultados.filter((x) => x.amostra).map((x) => x.alvo.colecao);
  const vazias = resultados.filter((x) => x.inventario.docs === 0).map((x) => x.alvo.colecao);
  return [
    '',
    '=== 1. FORA DA FORMA CANÔNICA (coleção  campo  forma  valores)',
    ...lista(fora),
    '',
    '=== 2. CAMPO COM TIPOS MISTURADOS (um mapa em uns documentos, outra coisa em outros)',
    ...lista(misturas),
    '',
    '=== 3. CANÔNICAS, por campo',
    ...lista(canonicas),
    '',
    '=== 4. OUTROS TEXTOS x/y (1º segmento não é coleção conhecida: tamanho, código…)',
    ...lista(outros),
    '',
    `${docs} documento(s) lidos, ${total} valor(es) ou chave(s) fora da forma canônica.`,
    `Lidas só em parte: ${amostras.join(', ') || '(nenhuma)'}`,
    `Vazias: ${vazias.join(', ') || '(nenhuma)'}`,
  ];
}

export interface Opcoes {
  projectId: string;
  serviceAccountPath?: string;
  alvos: readonly Alvo[];
}

export function lerArgs(argv: readonly string[]): Opcoes {
  const valores = new Map<string, string>();
  const args = argv.filter((a) => a !== '--');
  for (let i = 0; i < args.length; i += 2) {
    const [flag = '', valor] = [args[i], args[i + 1]];
    if (!['--project', '--service-account', '--target', '--max'].includes(flag)) {
      throw new MigrationArgError(`argumento desconhecido: ${flag}`);
    }
    if (!valor || valor.startsWith('--')) throw new MigrationArgError(`${flag} exige um valor`);
    valores.set(flag, valor);
  }
  const projectId = valores.get('--project');
  if (!projectId) throw new MigrationArgError('--project é obrigatório');
  const max = valores.has('--max') ? Number(valores.get('--max')) : undefined;
  if (max !== undefined && (!Number.isInteger(max) || max < 1)) {
    throw new MigrationArgError('--max exige um inteiro positivo');
  }
  const nomes = valores.get('--target')?.split(',');
  const errados = (nomes ?? []).filter((n) => !ALVOS.some((a) => a.colecao === n));
  if (errados.length > 0) {
    throw new MigrationArgError(
      `--target desconhecido: ${errados.join(', ')}. Válidos: ${ALVOS.map((a) => a.colecao).join(', ')}`,
    );
  }
  return {
    projectId,
    serviceAccountPath: valores.get('--service-account'),
    // `--max` replaces the per-collection cap: lower it for a quick look, raise
    // it (with `--target`) to read a sampled collection whole.
    alvos: ALVOS.filter((a) => !nomes || nomes.includes(a.colecao)).map((a) => ({
      ...a,
      max: max ?? a.max,
    })),
  };
}

/** Stricter than `migrationDb`: a key that names NO project is refused too. */
export function exigirMesmoProjeto(contaDeServico: string | undefined, projectId: string): void {
  if (contaDeServico !== projectId) {
    throw new MigrationArgError(
      `a conta de serviço é do projeto "${contaDeServico ?? '(nenhum)'}", não de "${projectId}"`,
    );
  }
}

function estimativa(alvos: readonly Alvo[]): string[] {
  const n = (a: Alvo): number => Math.min(a.docs ?? Infinity, a.max ?? Infinity);
  const conhecidos = alvos.map(n).filter(Number.isFinite);
  const docs = conhecidos.reduce((x, y) => x + y, 0);
  // Full documents; the projected walk of the migration did about 8,000/s.
  const min = (porSegundo: number): number => Math.max(1, Math.ceil(docs / porSegundo / 60));
  return [
    `Estimativa: até ${docs.toLocaleString('pt-BR')} documentos inteiros` +
      (conhecidos.length < alvos.length
        ? ` + ${alvos.length - conhecidos.length} coleções pequenas sem contagem`
        : '') +
      `, entre ${min(4_000)} e ${min(1_000)} min (não medido; depende da sua internet).`,
    'Só leitura. Ctrl-C a qualquer momento é seguro.',
  ];
}

async function main(argv: readonly string[]): Promise<void> {
  const { projectId, serviceAccountPath, alvos } = lerArgs(argv);
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    throw new MigrationArgError('FIRESTORE_EMULATOR_HOST está definido: a auditoria lê um projeto');
  }
  exigirMesmoProjeto(migrationCredentials(projectId, serviceAccountPath).projectId, projectId);
  console.log(`[audit:outer-ref] project=${projectId} — ${alvos.length} coleções`);
  for (const l of estimativa(alvos)) console.log(l);
  const t0 = performance.now();
  const resultados = await auditar(migrationDb(projectId, serviceAccountPath), alvos);
  for (const l of relatorio(resultados)) console.log(l);
  console.log(`Tempo: ${((performance.now() - t0) / 60_000).toFixed(1)} min`);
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
