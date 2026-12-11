import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { FirebaseAuthError } from 'firebase-admin/auth';
import { migrationAuth } from '../admin';
import type { CutoverConfig, ParametrosHash } from './config';
import { cauda } from './guardas';
import {
  FalhaDoPassoError,
  type Comando,
  type ContextoInterno,
  type Saida,
  type SubComando,
  type SubEspera,
  type SubInterno,
  type Veredito,
} from './tipos';

/**
 * The data-move half of the night: export, copy, import, Storage Transfer and
 * Auth. Long operations are STARTED by an in-process sub-run that records the
 * operation name, and WAITED on by a separate sub-run that polls it — so the
 * import can run while Auth and the Storage delta proceed, and a crash re-polls
 * the same operation instead of starting a second import.
 *
 * Commands follow the rehearsal guide (artifact v113, §5) — the `--account`
 * on every legacy call, `--database` on every Firestore call, `describe` and
 * never `operations list` for polling (`list` floods with index builds).
 */

export const VAR = {
  carimbo: 'carimbo',
  exportOperacao: 'export.operacao',
  importOperacao: 'import.operacao',
  stsOperacao: 'sts.operacao',
  authExportados: 'auth.exportados',
  whatsappManifesto: 'whatsapp.manifesto',
} as const;

const gcloud = (args: string[]): Comando => ({ programa: 'gcloud', args, cwd: 'repo' });

/** `gs://<bucket>/cutover-<carimbo>` — fixed when the state file is created. */
export function uriExportacao(config: CutoverConfig, carimbo: string): string {
  return `gs://${config.exportacao.bucketExport}/cutover-${carimbo}`;
}

export function uriImportacao(config: CutoverConfig, carimbo: string): string {
  const bucket = config.exportacao.bucketImport ?? config.exportacao.bucketExport;
  return `gs://${bucket}/cutover-${carimbo}`;
}

function carimboDe(variaveis: Readonly<Record<string, string>>): string {
  const carimbo = variaveis[VAR.carimbo];
  if (carimbo === undefined || carimbo === '') {
    throw new FalhaDoPassoError(
      'estado.json sem carimbo — o arquivo foi criado fora do orquestrador?',
    );
  }
  return carimbo;
}

/** Last path segment of an operation name (`describe` takes the id). */
export function idDaOperacao(nome: string): string {
  return nome.split('/').at(-1) ?? nome;
}

interface OperacaoFirestore {
  name?: string;
  done?: boolean;
  error?: { message?: string };
  metadata?: {
    operationState?: string;
    inputUriPrefix?: string;
    outputUriPrefix?: string;
    progressDocuments?: { completedWork?: string; estimatedWork?: string };
  };
}

/** JSON from a command's stdout; `null` when there is none or it does not parse. */
function parseJson<T>(saida: Saida): T | null {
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

/**
 * Before starting a long operation AGAIN, list what is already running.
 * `null` means the list could not be READ (after three tries) — and that is
 * never read as "none": starting blind could launch a second import.
 */
async function listarParaRetomar<T>(
  ctx: ContextoInterno,
  comando: Comando,
  limiteMin: number,
): Promise<T[] | null> {
  for (let tentativa = 1; tentativa <= 3; tentativa += 1) {
    if (tentativa > 1) await ctx.esperar(30_000 * (tentativa - 1));
    const lista = await ctx.rodar(comando, limiteMin);
    const ops = lista.codigo === 0 ? parseJson<T[]>(lista) : null;
    if (Array.isArray(ops)) return ops;
    ctx.anotar(`não consegui ler a lista de operações (tentativa ${tentativa}/3)`);
  }
  return null;
}

const NAO_INICIO_AS_CEGAS =
  'não consegui listar as operações para saber se a tentativa anterior já iniciou esta — ' +
  'não inicio outra às cegas. Confira no console e rode de novo.';

/** Pure: one `operations describe --format=json` → still running, or the verdict. */
export function lerOperacaoFirestore(
  saida: Saida,
): { fim: false; progresso?: string } | { fim: true; veredito: Veredito } {
  const op = parseJson<OperacaoFirestore>(saida);
  if (op === null) return { fim: false };
  const estado = op.metadata?.operationState ?? '?';
  const feito = op.metadata?.progressDocuments?.completedWork ?? '0';
  const total = op.metadata?.progressDocuments?.estimatedWork ?? '?';
  if (op.done === true) {
    if (op.error !== undefined || estado !== 'SUCCESSFUL') {
      return {
        fim: true,
        veredito: {
          estado: 'falhou',
          motivo: `operação terminou ${estado}: ${op.error?.message ?? 'sem mensagem'}`,
        },
      };
    }
    return { fim: true, veredito: { estado: 'ok', motivo: `SUCCESSFUL — ${feito} documentos` } };
  }
  return { fim: false, progresso: `${estado} ${feito}/${total} documentos` };
}

/**
 * Start (or, on a retry, find) a Firestore export/import. `procurar` lists the
 * database's operations and returns the one already running for `uri`, so a
 * crash between gcloud starting it and the state recording it never launches
 * a second one.
 */
function iniciarOperacaoFirestore(opcoes: {
  id: string;
  rotulo: string;
  variavel: string;
  iniciar: (uri: string) => Comando;
  listar: Comando;
  uri: (variaveis: Readonly<Record<string, string>>) => string;
  campoUri: 'inputUriPrefix' | 'outputUriPrefix';
}): SubInterno {
  return {
    tipo: 'interno',
    id: opcoes.id,
    rotulo: opcoes.rotulo,
    async executar(ctx) {
      const uri = opcoes.uri(ctx.variaveis);
      if (ctx.tentativa > 1) {
        ctx.anotar(`retomada: procurando uma operação já iniciada para ${uri}`);
        const ops = await listarParaRetomar<OperacaoFirestore>(ctx, opcoes.listar, 10);
        if (ops === null) return { estado: 'falhou', motivo: NAO_INICIO_AS_CEGAS };
        const existente = ops.find(
          (op) =>
            op.metadata?.[opcoes.campoUri]?.replace(/\/$/, '') === uri &&
            !(op.done === true && op.error !== undefined),
        );
        if (existente?.name !== undefined) {
          return {
            estado: 'ok',
            motivo: `reaproveitada a operação já iniciada (${idDaOperacao(existente.name)})`,
            variaveis: { [opcoes.variavel]: existente.name },
          };
        }
      }
      const saida = await ctx.rodar(opcoes.iniciar(uri), 15);
      const op = saida.codigo === 0 ? parseJson<OperacaoFirestore>(saida) : null;
      if (op?.name === undefined) {
        return {
          estado: 'falhou',
          motivo: `não iniciou (código ${String(saida.codigo)})`,
          detalhes: cauda(saida.texto),
        };
      }
      return {
        estado: 'ok',
        motivo: `iniciada ${idDaOperacao(op.name)} → ${uri}`,
        variaveis: { [opcoes.variavel]: op.name },
      };
    },
  };
}

function esperarOperacaoFirestore(opcoes: {
  id: string;
  rotulo: string;
  variavel: string;
  projeto: string;
  databaseId: string;
  conta: string;
  limiteMin: number;
}): SubEspera {
  return {
    tipo: 'espera',
    id: opcoes.id,
    rotulo: opcoes.rotulo,
    variavelOperacao: opcoes.variavel,
    consultar: (operacao) =>
      gcloud([
        'firestore',
        'operations',
        'describe',
        idDaOperacao(operacao),
        `--database=${opcoes.databaseId}`,
        `--project=${opcoes.projeto}`,
        `--account=${opcoes.conta}`,
        '--format=json',
      ]),
    ler: lerOperacaoFirestore,
    intervaloS: 60,
    limiteMin: opcoes.limiteMin,
  };
}

export function subsExportacao(config: CutoverConfig): {
  iniciar: SubInterno;
  esperar: SubEspera;
} {
  const { legado } = config;
  return {
    iniciar: iniciarOperacaoFirestore({
      id: 'iniciar',
      rotulo: 'gcloud firestore export (legado, assíncrono)',
      variavel: VAR.exportOperacao,
      uri: (v) => uriExportacao(config, carimboDe(v)),
      campoUri: 'outputUriPrefix',
      iniciar: (uri) =>
        gcloud([
          'firestore',
          'export',
          uri,
          `--database=${legado.databaseId}`,
          `--project=${legado.projeto}`,
          `--account=${legado.conta}`,
          '--async',
          '--format=json',
        ]),
      listar: gcloud([
        'firestore',
        'operations',
        'list',
        `--database=${legado.databaseId}`,
        `--project=${legado.projeto}`,
        `--account=${legado.conta}`,
        '--format=json',
      ]),
    }),
    esperar: esperarOperacaoFirestore({
      id: 'esperar',
      rotulo: 'aguardar o export',
      variavel: VAR.exportOperacao,
      projeto: legado.projeto,
      databaseId: legado.databaseId,
      conta: legado.conta,
      limiteMin: 180,
    }),
  };
}

/** Copy the export to the import bucket (restartable: rsync skips what is there). */
export function subCopia(config: CutoverConfig): SubComando {
  return {
    tipo: 'comando',
    id: 'rsync',
    rotulo: 'gcloud storage rsync export → bucket de import',
    limiteMin: 120,
    comando: (ctx) => {
      const carimbo = carimboDe(ctx.variaveis);
      return gcloud([
        'storage',
        'rsync',
        uriExportacao(config, carimbo),
        uriImportacao(config, carimbo),
        '--recursive',
        `--account=${config.legado.conta}`,
      ]);
    },
    avaliar: (saida) =>
      saida.codigo === 0
        ? { estado: 'ok', motivo: 'cópia concluída' }
        : {
            estado: 'falhou',
            motivo: `rsync saiu ${String(saida.codigo)}`,
            detalhes: cauda(saida.texto),
          },
  };
}

export function subsImportacao(config: CutoverConfig): {
  iniciar: SubInterno;
  esperar: SubEspera;
} {
  const { novo } = config;
  return {
    iniciar: iniciarOperacaoFirestore({
      id: 'iniciar',
      rotulo: 'gcloud firestore import (novo, assíncrono)',
      variavel: VAR.importOperacao,
      uri: (v) => uriImportacao(config, carimboDe(v)),
      campoUri: 'inputUriPrefix',
      iniciar: (uri) =>
        gcloud([
          'firestore',
          'import',
          uri,
          '--database=default',
          `--project=${novo.projeto}`,
          `--account=${novo.conta}`,
          '--async',
          '--format=json',
        ]),
      listar: gcloud([
        'firestore',
        'operations',
        'list',
        '--database=default',
        `--project=${novo.projeto}`,
        `--account=${novo.conta}`,
        '--format=json',
      ]),
    }),
    esperar: esperarOperacaoFirestore({
      id: 'esperar',
      rotulo: 'aguardar o import (o ensaio levou ~40 min)',
      variavel: VAR.importOperacao,
      projeto: novo.projeto,
      databaseId: 'default',
      conta: novo.conta,
      limiteMin: 360,
    }),
  };
}

/* -------------------------------------------------------------------------- */
/*                               Storage Transfer                             */
/* -------------------------------------------------------------------------- */

interface OperacaoSts {
  name?: string;
  done?: boolean;
  metadata?: {
    status?: string;
    counters?: Record<string, string>;
    errorBreakdowns?: unknown[];
  };
}

export function lerOperacaoSts(
  saida: Saida,
): { fim: false; progresso?: string } | { fim: true; veredito: Veredito } {
  const op = parseJson<OperacaoSts>(saida);
  if (op === null) return { fim: false };
  const status = op.metadata?.status ?? '?';
  const c = op.metadata?.counters ?? {};
  const resumo = `${c.objectsCopiedToSink ?? '0'} copiados, ${c.objectsDeletedFromSink ?? '0'} apagados no destino, ${c.objectsFromSourceFailed ?? '0'} falhas`;
  if (status === 'SUCCESS')
    return { fim: true, veredito: { estado: 'ok', motivo: `SUCCESS — ${resumo}` } };
  if (status === 'FAILED' || status === 'ABORTED') {
    return {
      fim: true,
      veredito: { estado: 'falhou', motivo: `transferência ${status} — ${resumo}` },
    };
  }
  return { fim: false, progresso: `${status}: ${resumo}` };
}

export function subsSts(config: CutoverConfig): { iniciar: SubInterno; esperar: SubEspera } | null {
  const sts = config.sts;
  if (sts === null) return null;
  const { novo } = config;
  const comum = [`--project=${novo.projeto}`, `--account=${novo.conta}`];
  return {
    iniciar: {
      tipo: 'interno',
      id: 'iniciar',
      rotulo: 'Storage Transfer: passada final (delta)',
      async executar(ctx) {
        const listar = gcloud([
          'transfer',
          'operations',
          'list',
          `--job-names=${sts.job}`,
          '--operation-statuses=in_progress,queued',
          ...comum,
          '--format=json',
        ]);
        if (ctx.tentativa > 1) {
          const ops = await listarParaRetomar<OperacaoSts>(ctx, listar, 5);
          if (ops === null) return { estado: 'falhou', motivo: NAO_INICIO_AS_CEGAS };
          const viva = ops.find((op) => op.name !== undefined);
          if (viva?.name !== undefined) {
            return {
              estado: 'ok',
              motivo: `reaproveitada a transferência em andamento (${viva.name})`,
              variaveis: { [VAR.stsOperacao]: viva.name },
            };
          }
        }
        if (sts.apagarNoDestinoSeUnico) {
          const atualizar = await ctx.rodar(
            gcloud([
              'transfer',
              'jobs',
              'update',
              sts.job,
              '--delete-from=destination-if-unique',
              ...comum,
            ]),
            5,
          );
          if (atualizar.codigo !== 0) {
            return {
              estado: 'falhou',
              motivo: 'jobs update falhou',
              detalhes: cauda(atualizar.texto),
            };
          }
        }
        const rodar = await ctx.rodar(
          gcloud(['transfer', 'jobs', 'run', sts.job, ...comum, '--format=json']),
          5,
        );
        if (rodar.codigo !== 0) {
          return { estado: 'falhou', motivo: 'jobs run falhou', detalhes: cauda(rodar.texto) };
        }
        let nome = parseJson<OperacaoSts>(rodar)?.name;
        if (nome === undefined) {
          // Some gcloud versions print nothing useful for `jobs run`: find it.
          const lista = await ctx.rodar(listar, 5);
          nome = (parseJson<OperacaoSts[]>(lista) ?? []).find((op) => op.name)?.name;
        }
        if (nome === undefined) {
          return { estado: 'falhou', motivo: 'transferência iniciada, mas sem nome de operação' };
        }
        return { estado: 'ok', motivo: `iniciada ${nome}`, variaveis: { [VAR.stsOperacao]: nome } };
      },
    },
    esperar: {
      tipo: 'espera',
      id: 'esperar',
      rotulo: 'aguardar a transferência do Storage',
      variavelOperacao: VAR.stsOperacao,
      consultar: (operacao) =>
        gcloud(['transfer', 'operations', 'describe', operacao, ...comum, '--format=json']),
      ler: lerOperacaoSts,
      intervaloS: 60,
      limiteMin: 240,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                     Auth                                   */
/* -------------------------------------------------------------------------- */

/** Pure: the `firebase auth:import` hash flags, secrets masked in every log. */
export function argumentosHash(p: ParametrosHash): Comando['args'] {
  return [
    `--hash-algo=${p.hashAlgo}`,
    { segredo: `--hash-key=${p.hashKey}` },
    { segredo: `--salt-separator=${p.saltSeparator}` },
    `--rounds=${p.rounds}`,
    `--mem-cost=${p.memCost}`,
  ];
}

function contarUsuariosDoArquivo(arquivo: string): number {
  const json = JSON.parse(readFileSync(arquivo, 'utf8')) as { users?: unknown[] };
  return json.users?.length ?? 0;
}

async function contarUsuariosDoProjeto(projeto: string, serviceAccount: string): Promise<number> {
  const auth = migrationAuth(projeto, serviceAccount);
  let total = 0;
  let token: string | undefined;
  do {
    const pagina = await auth.listUsers(1000, token);
    total += pagina.users.length;
    token = pagina.pageToken;
  } while (token !== undefined);
  return total;
}

/**
 * Auth export (legacy) → import (new, same UIDs, legacy hash params) → count.
 * `users.json` holds password HASHES: it is deleted as soon as the count
 * matches, and a resume re-exports it.
 */
export function subsAuth(
  config: CutoverConfig,
  arquivoUsuarios: string,
  parametros: () => ParametrosHash,
): SubExecucaoAuth {
  const { legado, novo } = config;
  return [
    {
      tipo: 'comando',
      id: 'exportar',
      rotulo: 'firebase auth:export (legado)',
      limiteMin: 30,
      comando: () => {
        // `auth:export` never creates its folder: on a fresh state directory it
        // failed with ENOENT behind "An unexpected error has occurred".
        mkdirSync(dirname(arquivoUsuarios), { recursive: true });
        return {
          programa: 'firebase',
          cwd: 'repo',
          args: [
            'auth:export',
            arquivoUsuarios,
            '--format=json',
            '--project',
            legado.projeto,
            '--account',
            legado.conta,
          ],
        };
      },
      avaliar: (saida) => {
        if (saida.codigo !== 0 || !existsSync(arquivoUsuarios)) {
          return { estado: 'falhou', motivo: 'auth:export falhou', detalhes: cauda(saida.texto) };
        }
        const n = contarUsuariosDoArquivo(arquivoUsuarios);
        return {
          estado: 'ok',
          motivo: `${n} usuários exportados`,
          variaveis: { [VAR.authExportados]: String(n) },
        };
      },
    },
    {
      tipo: 'comando',
      id: 'importar',
      rotulo: 'firebase auth:import (novo, mesmos UIDs, hash do legado)',
      limiteMin: 60,
      comando: () => ({
        programa: 'firebase',
        cwd: 'repo',
        args: [
          'auth:import',
          arquivoUsuarios,
          ...argumentosHash(parametros()),
          '--project',
          novo.projeto,
          '--account',
          novo.conta,
        ],
      }),
      avaliar: (saida) =>
        saida.codigo === 0
          ? { estado: 'ok', motivo: 'auth:import concluído' }
          : { estado: 'falhou', motivo: 'auth:import falhou', detalhes: cauda(saida.texto) },
    },
    {
      tipo: 'interno',
      id: 'conferir',
      rotulo: 'contar usuários no projeto novo',
      async executar(ctx) {
        const esperado = Number(ctx.variaveis[VAR.authExportados] ?? 'NaN');
        let contados: number;
        try {
          contados = await contarUsuariosDoProjeto(novo.projeto, novo.serviceAccount);
        } catch (err) {
          if (err instanceof FirebaseAuthError) {
            return { estado: 'falhou', motivo: `listUsers falhou: ${err.code} ${err.message}` };
          }
          throw err;
        }
        if (!Number.isFinite(esperado) || contados < esperado) {
          return {
            estado: 'falhou',
            motivo: `projeto novo tem ${contados} usuários; o export tinha ${String(esperado)}`,
          };
        }
        rmSync(arquivoUsuarios, { force: true });
        return {
          estado: 'ok',
          motivo: `${contados} usuários no projeto novo (= export); users.json apagado`,
        };
      },
    },
  ];
}

type SubExecucaoAuth = [SubComando, SubComando, SubInterno];
