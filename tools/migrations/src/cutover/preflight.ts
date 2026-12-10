import { existsSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type CutoverConfig, ConfigInvalidaError, validarParametrosHash } from './config';
import type { Executor } from './executar';
import type { Comando, Saida } from './tipos';

/**
 * Read-only checks, run with `--preflight` days before and again at the start
 * of every phase. Anything here found at 3 a.m. would cost the rest of the
 * night, so each one is cheap and specific. A `falha` refuses to start a phase;
 * an `aviso` is printed and does not.
 *
 * Every evaluator is pure (tested in `preflight.test.ts`); `rodarPreflight`
 * only runs the commands and hands their output over.
 */

export type NivelCheck = 'ok' | 'aviso' | 'falha';

export interface ResultadoCheck {
  nome: string;
  nivel: NivelCheck;
  detalhe: string;
}

const ok = (nome: string, detalhe: string): ResultadoCheck => ({ nome, nivel: 'ok', detalhe });
const aviso = (nome: string, detalhe: string): ResultadoCheck => ({
  nome,
  nivel: 'aviso',
  detalhe,
});
const falha = (nome: string, detalhe: string): ResultadoCheck => ({
  nome,
  nivel: 'falha',
  detalhe,
});

function jsonDe<T>(saida: Saida): T | null {
  if (saida.codigo !== 0) return null;
  // stdout alone: a gcloud warning on stderr may land after the JSON.
  const texto = saida.stdout ?? saida.texto;
  const inicio = texto.search(/[[{]/);
  if (inicio < 0) return null;
  try {
    return JSON.parse(texto.slice(inicio)) as T;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/*                              Pure evaluators                               */
/* -------------------------------------------------------------------------- */

export function checarNode(versao: string): ResultadoCheck {
  const major = Number(versao.replace(/^v/, '').split('.')[0]);
  return major >= 24
    ? ok('node', `v${versao}`)
    : falha('node', `v${versao} — o repositório exige Node 24`);
}

export function checarPnpm(versao: string, packageManager: string): ResultadoCheck {
  const esperada = /^pnpm@([^+]+)/.exec(packageManager)?.[1];
  if (esperada === undefined) return aviso('pnpm', `packageManager ilegível: ${packageManager}`);
  return versao.trim() === esperada
    ? ok('pnpm', versao.trim())
    : falha('pnpm', `pnpm ${versao.trim()}, o repositório declara ${esperada} (corepack enable)`);
}

export function checarGit(head: string, origemMain: string, porcelana: string): ResultadoCheck[] {
  const resultado: ResultadoCheck[] = [];
  resultado.push(
    head.trim() === origemMain.trim()
      ? ok('git', `HEAD = origin/main (${head.trim().slice(0, 9)})`)
      : aviso(
          'git',
          `HEAD ${head.trim().slice(0, 9)} ≠ origin/main ${origemMain.trim().slice(0, 9)} — os scripts da noite são os de main?`,
        ),
  );
  const sujos = porcelana.split(/\r?\n/).filter((l) => l.trim() !== '');
  resultado.push(
    sujos.length === 0
      ? ok('git', 'árvore limpa')
      : aviso('git', `${sujos.length} arquivo(s) alterado(s) na árvore`),
  );
  return resultado;
}

export function checarContasGcloud(
  lista: Array<{ account?: string }> | null,
  contas: readonly string[],
): ResultadoCheck {
  if (lista === null) return falha('gcloud', 'gcloud auth list falhou');
  const presentes = new Set(lista.map((c) => c.account));
  const faltando = contas.filter((c) => !presentes.has(c));
  return faltando.length === 0
    ? ok('gcloud', 'contas presentes')
    : falha('gcloud', `faltam contas no gcloud: ${faltando.join(', ')} (gcloud auth login)`);
}

export function checarContasFirebase(texto: string, contas: readonly string[]): ResultadoCheck {
  const faltando = contas.filter((c) => !texto.includes(c));
  return faltando.length === 0
    ? ok('firebase', 'contas presentes')
    : falha(
        'firebase',
        `faltam contas no firebase-tools: ${faltando.join(', ')} (firebase login:add)`,
      );
}

export function checarServiceAccount(conteudo: string, projeto: string): ResultadoCheck {
  let json: { project_id?: unknown; client_email?: unknown };
  try {
    json = JSON.parse(conteudo) as typeof json;
  } catch (err) {
    if (err instanceof SyntaxError) return falha('service account', 'não é JSON');
    throw err;
  }
  if (json.project_id !== projeto) {
    return falha('service account', `é do projeto ${String(json.project_id)}, não de ${projeto}`);
  }
  return typeof json.client_email === 'string'
    ? ok('service account', `${projeto}`)
    : falha('service account', 'sem client_email');
}

export function checarBancoNovo(
  db: { name?: string; type?: string; databaseEdition?: string } | null,
): ResultadoCheck {
  if (db === null) return falha('banco novo', 'database "default" não encontrado no projeto novo');
  if (db.type !== undefined && db.type !== 'FIRESTORE_NATIVE')
    return falha('banco novo', `tipo ${db.type}`);
  if (db.databaseEdition === undefined)
    return aviso('banco novo', 'gcloud não informou a edição — confira ENTERPRISE no console');
  return db.databaseEdition === 'ENTERPRISE'
    ? ok('banco novo', 'default · ENTERPRISE')
    : falha('banco novo', `edição ${db.databaseEdition}, o cutover exige ENTERPRISE`);
}

export function checarIndices(
  lista: Array<{ state?: string }> | null,
  esperado: number,
): ResultadoCheck {
  if (lista === null) return falha('índices', 'gcloud firestore indexes composite list falhou');
  const naoProntos = lista.filter((i) => i.state !== 'READY').length;
  if (lista.length < esperado) {
    return falha(
      'índices',
      `${lista.length} no projeto, ${esperado} em firestore.indexes.json — faça o deploy dos índices`,
    );
  }
  if (naoProntos > 0) return falha('índices', `${naoProntos} índice(s) ainda não READY`);
  if (lista.length > esperado)
    return aviso('índices', `${lista.length} no projeto > ${esperado} declarados`);
  return ok('índices', `${lista.length} READY`);
}

export function checarBancoLegado(
  lista: Array<{ name?: string }> | null,
  databaseId: string,
): ResultadoCheck {
  if (lista === null)
    return falha('banco legado', 'gcloud firestore databases list falhou no legado');
  const ids = lista.map((d) => d.name?.split('/').at(-1) ?? '');
  return ids.includes(databaseId)
    ? ok('banco legado', `database "${databaseId}" existe`)
    : falha(
        'banco legado',
        `legado.databaseId "${databaseId}" não existe; o legado tem: ${ids.join(', ')}`,
      );
}

export function checarEspaco(livresBytes: number): ResultadoCheck {
  const gib = livresBytes / 1024 ** 3;
  return gib >= 20
    ? ok('disco', `${gib.toFixed(0)} GiB livres`)
    : aviso('disco', `${gib.toFixed(1)} GiB livres — os JSONL da noite passam de alguns GiB`);
}

export function checarEmulador(env: NodeJS.ProcessEnv): ResultadoCheck {
  const ligados = [
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
  ].filter((k) => (env[k] ?? '') !== '');
  return ligados.length === 0
    ? ok('emulador', 'nenhum')
    : falha('emulador', `variáveis de emulador ligadas: ${ligados.join(', ')}`);
}

/** Every input file exists and parses. */
export function checarEntradas(config: CutoverConfig): ResultadoCheck[] {
  const resultado: ResultadoCheck[] = [];
  const json = (nome: string, caminho: string): unknown => {
    if (!existsSync(caminho)) {
      resultado.push(falha(nome, `não existe: ${caminho}`));
      return undefined;
    }
    try {
      return JSON.parse(readFileSync(caminho, 'utf8')) as unknown;
    } catch (err) {
      if (err instanceof SyntaxError) {
        resultado.push(falha(nome, `JSON inválido: ${caminho}`));
        return undefined;
      }
      throw err;
    }
  };
  const hash = json('parâmetros de hash', config.auth.parametrosHash);
  if (hash !== undefined) {
    try {
      validarParametrosHash(hash);
      resultado.push(ok('parâmetros de hash', 'válidos'));
    } catch (err) {
      if (err instanceof ConfigInvalidaError)
        resultado.push(falha('parâmetros de hash', err.problemas.join('; ')));
      else throw err;
    }
  }
  if (
    config.entradas.whatsappDecisoes !== null &&
    json('decisões WhatsApp', config.entradas.whatsappDecisoes) !== undefined
  ) {
    resultado.push(ok('decisões WhatsApp', config.entradas.whatsappDecisoes));
  }
  if (
    config.entradas.filialMapa !== null &&
    json('mapa das filiais', config.entradas.filialMapa) !== undefined
  ) {
    resultado.push(ok('mapa das filiais', config.entradas.filialMapa));
  }
  if (config.entradas.cmunDump !== null) {
    const dump = config.entradas.cmunDump;
    resultado.push(
      existsSync(dump) && statSync(dump).size > 0
        ? ok('dump CMUN', dump)
        : falha('dump CMUN', `ausente ou vazio: ${dump}`),
    );
  }
  return resultado;
}

/* -------------------------------------------------------------------------- */
/*                                   Runner                                   */
/* -------------------------------------------------------------------------- */

export interface DependenciasPreflight {
  executor: Executor;
  dirSaidas: string;
  raizRepo: string;
  raizMigrations: string;
  config: CutoverConfig;
  env: NodeJS.ProcessEnv;
}

export async function rodarPreflight(deps: DependenciasPreflight): Promise<ResultadoCheck[]> {
  const { config } = deps;
  const resultados: ResultadoCheck[] = [];
  const rodar = (nome: string, comando: Comando): Promise<Saida> =>
    deps.executor.rodar(comando, join(deps.dirSaidas, `preflight--${nome}.log`), 3);
  const gcloud = (nome: string, args: string[]): Promise<Saida> =>
    rodar(nome, { programa: 'gcloud', cwd: 'repo', args });
  const N = config.novo;
  const L = config.legado;

  resultados.push(checarNode(process.versions.node));
  resultados.push(checarEmulador(deps.env));

  const raiz = JSON.parse(readFileSync(join(deps.raizRepo, 'package.json'), 'utf8')) as {
    packageManager?: string;
  };
  const pnpm = await rodar('pnpm', { programa: 'pnpm', cwd: 'repo', args: ['--version'] });
  resultados.push(checarPnpm(pnpm.texto, raiz.packageManager ?? ''));

  await rodar('git-fetch', {
    programa: 'git',
    cwd: 'repo',
    args: ['fetch', 'origin', 'main', '--quiet'],
  });
  const head = await rodar('git-head', {
    programa: 'git',
    cwd: 'repo',
    args: ['rev-parse', 'HEAD'],
  });
  const main = await rodar('git-main', {
    programa: 'git',
    cwd: 'repo',
    args: ['rev-parse', 'origin/main'],
  });
  const status = await rodar('git-status', {
    programa: 'git',
    cwd: 'repo',
    args: ['status', '--porcelain'],
  });
  resultados.push(...checarGit(head.texto, main.texto, status.texto));

  const contas = [...new Set([N.conta, L.conta])];
  resultados.push(
    checarContasGcloud(
      jsonDe(await gcloud('gcloud-contas', ['auth', 'list', '--format=json'])),
      contas,
    ),
  );
  const firebase = await rodar('firebase-contas', {
    programa: 'firebase',
    cwd: 'repo',
    args: ['login:list'],
  });
  resultados.push(checarContasFirebase(firebase.texto, contas));

  resultados.push(
    existsSync(N.serviceAccount)
      ? checarServiceAccount(readFileSync(N.serviceAccount, 'utf8'), N.projeto)
      : falha('service account', `não existe: ${N.serviceAccount}`),
  );
  resultados.push(...checarEntradas(config));

  resultados.push(
    checarBancoNovo(
      jsonDe(
        await gcloud('banco-novo', [
          'firestore',
          'databases',
          'describe',
          '--database=default',
          `--project=${N.projeto}`,
          `--account=${N.conta}`,
          '--format=json',
        ]),
      ),
    ),
  );
  const declarados = JSON.parse(
    readFileSync(join(deps.raizRepo, 'firestore.indexes.json'), 'utf8'),
  ) as { indexes?: unknown[] };
  resultados.push(
    checarIndices(
      jsonDe(
        await gcloud('indices', [
          'firestore',
          'indexes',
          'composite',
          'list',
          '--database=default',
          `--project=${N.projeto}`,
          `--account=${N.conta}`,
          '--format=json',
        ]),
      ),
      declarados.indexes?.length ?? 0,
    ),
  );
  resultados.push(
    checarBancoLegado(
      jsonDe(
        await gcloud('banco-legado', [
          'firestore',
          'databases',
          'list',
          `--project=${L.projeto}`,
          `--account=${L.conta}`,
          '--format=json',
        ]),
      ),
      L.databaseId,
    ),
  );

  const buckets: Array<[string, string]> = [
    [config.exportacao.bucketExport, L.conta],
    [N.bucketStorage, N.conta],
  ];
  if (config.exportacao.bucketImport !== null)
    buckets.push([config.exportacao.bucketImport, L.conta]);
  for (const [bucket, conta] of buckets) {
    const saida = await gcloud(`bucket-${bucket}`, [
      'storage',
      'buckets',
      'describe',
      `gs://${bucket}`,
      `--account=${conta}`,
      '--format=json(name)',
    ]);
    resultados.push(
      saida.codigo === 0
        ? ok('bucket', `gs://${bucket} (${conta})`)
        : falha('bucket', `gs://${bucket} inacessível para ${conta}`),
    );
  }

  if (config.sts !== null) {
    const job = jsonDe<{ status?: string }>(
      await gcloud('sts', [
        'transfer',
        'jobs',
        'describe',
        config.sts.job,
        `--project=${N.projeto}`,
        `--account=${N.conta}`,
        '--format=json',
      ]),
    );
    resultados.push(
      job === null
        ? falha('storage transfer', `job ${config.sts.job} não encontrado`)
        : job.status === 'ENABLED'
          ? ok('storage transfer', `${config.sts.job} ENABLED`)
          : aviso('storage transfer', `${config.sts.job} está ${String(job.status)}`),
    );
  }

  const disco = statfsSync(deps.raizMigrations);
  resultados.push(checarEspaco(disco.bavail * disco.bsize));
  return resultados;
}

export function formatarPreflight(resultados: readonly ResultadoCheck[]): string {
  const simbolo: Record<NivelCheck, string> = { ok: '✓', aviso: '⚠', falha: '✗' };
  return resultados
    .map((r) => `  ${simbolo[r.nivel]} ${r.nome.padEnd(20)} ${r.detalhe}`)
    .join('\n');
}
