/**
 * The testable half of `scripts/capturar-auditoria-devolucao.ts` — a READ-ONLY
 * capture of the raw Mercado Livre responses behind "Auditar devolução no
 * marketplace", for ONE real returned sale, so the channel's Zod schemas and the
 * verdict builder can later be compared with what MLB actually sends (none of
 * them has met a real response yet — `auditoria.ts`'s header).
 *
 * ⚠️ It lives here rather than in the script because `scripts/` is outside this
 * app's vitest `include`. Nothing here reads the environment or the clock: the
 * Firestore handle, the token getter, the underlying `fetch`, the filesystem
 * steps and "now" are all parameters.
 *
 * ## Fidelity by construction
 *
 * The capture does not RE-STATE the audit's requests — it MAKES them, through the
 * real reader (`criarLeitorAuditoriaMl` → `lerEntradaAuditoriaMl`) over the real
 * package client (`createMercadoLivreApi`, default base URL and user agent), and
 * the result goes through the real pure builder (`construirResultadoAuditoriaMl`)
 * and the shared fold (`aplicarConferenciaAuditoria`). So every request on disk is
 * the one production makes, and `veredito.json` is what the audit would store.
 *
 * ## What is saved: the bytes Mercado Livre sent
 *
 * The client's `fetch` is the GUARD ({@link criarFetchGuardado}) over a TEE
 * ({@link criarSessaoDeCaptura}): the tee calls the real `fetch`, reads a CLONE of
 * the body as BYTES, writes them to one file per request and hands the untouched
 * response back — so the client parses exactly what it would have, also when it
 * then refuses the body. A 401/403 on billing (no "Faturamento" permission) or on
 * `affects-reputation` is DATA: the reader classifies it, and the body is still
 * saved, status-suffixed ({@link nomeDoArquivoDaResposta}).
 *
 * Each file is written ATOMICALLY and never over another
 * ({@link gravarSemSobrescrever}, the Shopee capture's writer): an exclusive
 * `.parcial`, a hard link to the final name, the partial removed. A failed write
 * is REPORTED (code and path), never thrown past the report.
 *
 * ## What is never printed
 *
 * A URL with its query, the token, a body, a buyer value, ML's `message`. Every
 * report line is built BY NAME: file paths, API path TEMPLATES (ids as `{id}`),
 * HTTP statuses, ML error CODES that match a closed token shape, counts, and the
 * computed verdict's enums and cent totals.
 *
 * ## What it never does
 *
 * It writes nothing to Firestore — never `gravarConferenciaAuditoria`,
 * `conferirAuditoriaDevolucao` or an aviso writer — and nothing to Mercado Livre:
 * the guard lets ONLY a `GET` to `api.mercadolibre.com` on the audit's six API
 * paths through, with `redirect: 'error'`. ⚠️ The one write the RUN can cause is
 * not here, and it only touches `tokenDuravel`: resolving the channel context may
 * refresh an expired token and persist the rotated credential (the shared one-wins
 * path, as `capture:fixtures` states), and a token ML REFUSES is marked expired
 * there, which makes the next call refresh it. That refresh does not go through
 * this guard — the guard wraps only the audit client's `fetch`, never
 * `globalThis.fetch`.
 */
import { closeSync, linkSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import nodePath from 'node:path';
import type { Firestore } from 'firebase-admin/firestore';
import type { ZodType } from 'zod';
import {
  DEFAULT_API_BASE_URL,
  MercadoLivreError,
  MercadoLivreReauthRequiredError,
  createMercadoLivreApi,
  mlBillingOrderDetailsSchema,
  mlClaimAffectsReputationSchema,
  mlClaimReturnCostSchema,
  mlClaimReturnSchema,
  mlClaimSchema,
  mlClaimSearchSchema,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import { integracaoCollection, pedidoCollection } from '@delfrance/data/admin/collections';
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import { ProjetoDaCredencialError } from '@delfrance/data/admin/cli';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  STATUS_AUDITORIA_DEVOLUCAO,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  aplicarConferenciaAuditoria,
  auditoriaDevolucaoInicial,
  canalAuditoriaDaIntegracao,
  contaIdFromRef,
  type AuditoriaDevolucao,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';

import { MercadoLivreConfigError, MercadoLivreContaNotConfiguredError } from '../core/mercadoLivre';
import { criarLeitorAuditoriaMl, type ContextoLeitura } from './auditoriaLeitura';

/* -------------------------------------------------------------------------- */
/*                                    errors                                   */
/* -------------------------------------------------------------------------- */

/** A refused command line. Never repeats a value typed in the wrong place. */
export class ArgumentoInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoInvalidoError';
  }
}

/** A path the capture refuses to write — inside a checkout, missing, or already there. */
export class ArquivoRecusadoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArquivoRecusadoError';
  }
}

/** The origin pedido is not one this capture can audit. Names no value. */
export class AlvoDaCapturaRecusadoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AlvoDaCapturaRecusadoError';
  }
}

/**
 * The network guard refused a request. Carries the method, the host and — on the
 * ML API host only — the PATH. Never the query, never a header.
 */
export class RequisicaoBloqueadaNaCapturaError extends Error {
  readonly alvo: string;
  constructor(alvo: string) {
    super(`a captura bloqueou uma requisição: ${alvo}`);
    this.name = 'RequisicaoBloqueadaNaCapturaError';
    this.alvo = alvo;
  }
}

/* -------------------------------------------------------------------------- */
/*                                  arguments                                  */
/* -------------------------------------------------------------------------- */

/**
 * ⚠️ No `--` separator in the documented invocation: pnpm forwards that token
 * into the script (`packages/config-eslint/rules/pnpm-run-args.test.js`).
 */
export const USO_CAPTURAR_AUDITORIA = `
Captura, do Mercado Livre de PRODUÇÃO, os corpos CRUS de cada leitura que a
"Auditoria de devolução no marketplace" faz para UMA venda devolvida — claims,
affects-reputation, returns v2, return-cost e o faturamento — e mostra o
veredito que a auditoria gravaria. Somente leitura: só GET, e nada é gravado
no Firestore (a única escrita possível é a renovação do token, se expirado).

  pnpm --filter @delfrance/mercado-livre-app capturar:auditoria-devolucao --project <id> --integracao <id> --pedido <id> --pasta "C:/capturas-ml" --nome <rótulo>

  (numa linha só, com a pasta ENTRE ASPAS — sem aspas, o Git Bash transforma
  C:\\capturas-ml em C:capturas-ml, um caminho relativo que a captura recusa)

Obrigatório
  --project <id>      o projeto Firebase — nunca inferido; a conta de serviço do
                      .env.local tem de ser DESTE projeto
  --integracao <id>   a integração (conta) do Mercado Livre da venda
  --pedido <id>       o id do documento do pedido de ORIGEM (a venda devolvida)
  --pasta <pasta>     uma pasta que JÁ EXISTE, em caminho ABSOLUTO, fora de
                      qualquer checkout (nada de dentro do repositório)
  --nome <rótulo>     a subpasta criada dentro de --pasta para esta captura
                      (a-z, 0-9 e hífen, até 40). Nunca sobrescreve: use um
                      rótulo novo por captura.
  --help, -h          mostra esta ajuda e sai com 0

Escreve em <pasta>/<rótulo>/: um arquivo por requisição (NN-<leitura>.json, com
o status no nome quando não for 200), requisicoes.json e veredito.json.
⚠️ Os arquivos têm dados REAIS do comprador: não cole, não anexe, não commite.
`.trim();

export interface ArgsCapturaAuditoria {
  readonly projectId: string;
  readonly integracaoId: string;
  readonly pedidoId: string;
  /** As typed — the path guard refuses a relative one. */
  readonly pasta: string;
  readonly nome: string;
}

export type ComandoCapturaAuditoria =
  | { readonly kind: 'ajuda' }
  | { readonly kind: 'capturar'; readonly args: ArgsCapturaAuditoria };

/** What an unknown token must look like for the refusal to NAME it. */
const FORMA_DE_FLAG = /^--?[a-z][a-z-]*$/i;

/** A Google Cloud project id: 6–30 chars, lower-case letters, digits and hyphens. */
export const FORMA_PROJETO = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/**
 * A Firestore document id as this CLI accepts it: no slash, no whitespace, not
 * `.`/`..`, not the reserved `__x__` shape, at most 1500 characters.
 */
function idDeDocumentoValido(id: string): boolean {
  return (
    id.length <= 1500 && !/[/\s]/.test(id) && id !== '.' && id !== '..' && !/^__.*__$/.test(id)
  );
}

/** The capture's folder label: a name, never a path. */
export const FORMA_NOME = /^[a-z0-9-]{1,40}$/;

const FLAGS_DE_VALOR = ['--project', '--integracao', '--pedido', '--pasta', '--nome'] as const;
type FlagDeValor = (typeof FLAGS_DE_VALOR)[number];

function ehFlagDeValor(nome: string): nome is FlagDeValor {
  return (FLAGS_DE_VALOR as readonly string[]).includes(nome);
}

function valorDe(nome: string, inline: string | undefined, proximo: string | undefined): string {
  const bruto = (inline ?? proximo)?.trim();
  if (bruto == null || bruto.length === 0 || bruto.startsWith('--')) {
    throw new ArgumentoInvalidoError(`${nome} exige um valor.`);
  }
  return bruto;
}

/**
 * Parse the command line. Pure. `--help` wins before anything is validated. Flags
 * are matched EXACTLY, each at most once, and no refusal repeats a VALUE.
 */
export function parseArgsCapturaAuditoria(argv: readonly string[]): ComandoCapturaAuditoria {
  if (argv.some((a) => a === '--help' || a === '-h')) return { kind: 'ajuda' };

  const valores = new Map<FlagDeValor, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--') {
      throw new ArgumentoInvalidoError(
        'Separador "--" recebido como argumento: o pnpm repassa esse token para o script. ' +
          'Remova-o e passe as flags direto (veja --help).',
      );
    }
    const igual = arg.indexOf('=');
    const nome = igual === -1 ? arg : arg.slice(0, igual);
    const inline = igual === -1 ? undefined : arg.slice(igual + 1);
    if (!ehFlagDeValor(nome)) {
      throw new ArgumentoInvalidoError(
        FORMA_DE_FLAG.test(nome)
          ? `Opção desconhecida: ${nome}${inline === undefined ? '' : '=…'}`
          : 'Argumento solto, sem flag (o valor não é repetido aqui): passe cada valor logo ' +
              'depois da sua flag (veja --help).',
      );
    }
    if (valores.has(nome)) throw new ArgumentoInvalidoError(`${nome} informado duas vezes.`);
    valores.set(nome, valorDe(nome, inline, argv[i + 1]));
    if (inline === undefined) i += 1;
  }

  const exigir = (flag: FlagDeValor, rotulo: string): string => {
    const v = valores.get(flag);
    if (v === undefined) throw new ArgumentoInvalidoError(`${flag} <${rotulo}> é obrigatório.`);
    return v;
  };
  const projectId = exigir('--project', 'id');
  const integracaoId = exigir('--integracao', 'id');
  const pedidoId = exigir('--pedido', 'id');
  const pasta = exigir('--pasta', 'pasta');
  const nome = exigir('--nome', 'rótulo');

  if (!FORMA_PROJETO.test(projectId)) {
    throw new ArgumentoInvalidoError(
      '--project tem de ser um id de projeto do Google Cloud (minúsculas, dígitos e hífen, ' +
        '6 a 30 caracteres) — o valor não é repetido aqui.',
    );
  }
  for (const [flag, id] of [
    ['--integracao', integracaoId],
    ['--pedido', pedidoId],
  ] as const) {
    if (!idDeDocumentoValido(id)) {
      throw new ArgumentoInvalidoError(
        `${flag} tem de ser o id de um documento (sem barra nem espaço) — o valor não é ` +
          'repetido aqui.',
      );
    }
  }
  if (!FORMA_NOME.test(nome)) {
    throw new ArgumentoInvalidoError(
      '--nome tem de ser só letras minúsculas, dígitos e hífen, até 40 caracteres ' +
        '(ex.: devolucao-1) — é o nome da subpasta, nunca um caminho.',
    );
  }
  return { kind: 'capturar', args: { projectId, integracaoId, pedidoId, pasta, nome } };
}

/* -------------------------------------------------------------------------- */
/*                               the path guards                               */
/* -------------------------------------------------------------------------- */

/** The entries that make a directory a checkout: a worktree has a `.git` FILE, a clone a folder. */
const MARCADORES_DE_CHECKOUT = ['.git', 'pnpm-workspace.yaml'] as const;

type Caminhos = Pick<typeof nodePath, 'resolve' | 'dirname' | 'join' | 'isAbsolute' | 'relative'>;

/** What the directory probe answers — `statSync` in the script, a map in the tests. */
export type TipoDoCaminho = 'diretorio' | 'outro' | 'ausente';

export interface DepsDoCaminho {
  /** The filesystem probe — `existsSync` in the script, a set in the tests. */
  readonly existe: (caminho: string) => boolean;
  /** Resolves links and junctions — `realpathSync.native` in the script, a map in the tests. */
  readonly realpath: (caminho: string) => string;
  readonly tipo: (caminho: string) => TipoDoCaminho;
  /** Defaults to the running platform's `node:path`; a test passes `path.win32` or `path.posix`. */
  readonly caminhos?: Caminhos;
}

/** The nearest ancestor of `dir` (itself included) holding a checkout marker, or `null`. */
function raizDeCheckout(p: Caminhos, dir0: string, existe: (c: string) => boolean): string | null {
  let dir = dir0;
  for (;;) {
    if (MARCADORES_DE_CHECKOUT.some((m) => existe(p.join(dir, m)))) return dir;
    const pai = p.dirname(dir);
    if (pai === dir) return null;
    dir = pai;
  }
}

/** `absoluto` with its deepest EXISTING ancestor resolved through `realpath`. */
function caminhoReal(
  p: Caminhos,
  absoluto: string,
  existe: (c: string) => boolean,
  realpath: (c: string) => string,
): string {
  let existente = absoluto;
  while (!existe(existente)) {
    const pai = p.dirname(existente);
    if (pai === existente) break;
    existente = pai;
  }
  return p.join(realpath(existente), p.relative(existente, absoluto));
}

/**
 * Refuse a path inside ANY checkout and return it resolved — the Shopee capture's
 * guard (`reproduzirPedidoCli.ts`), restated because this app cannot import it.
 * Every ancestor is probed for a checkout marker (no string prefix test), TWICE:
 * over the path as typed and over its real location, so a junction from outside
 * INTO a checkout is refused like the checkout itself. A RELATIVE path is refused:
 * `pnpm --filter` runs the script inside `apps/mercado-livre`.
 */
export function exigirForaDeCheckout(papel: string, caminho: string, deps: DepsDoCaminho): string {
  const p = deps.caminhos ?? nodePath;
  if (!p.isAbsolute(caminho)) {
    throw new ArquivoRecusadoError(
      `${papel} precisa de um caminho ABSOLUTO: o pnpm roda o script dentro de ` +
        'apps/mercado-livre, então um caminho relativo apontaria para outro lugar.',
    );
  }
  const absoluto = p.resolve(caminho);
  const real = caminhoReal(p, absoluto, deps.existe, deps.realpath);
  const cadeias = [
    { dir: absoluto, viaLink: false },
    ...(real !== absoluto ? [{ dir: real, viaLink: true }] : []),
  ];
  for (const { dir, viaLink } of cadeias) {
    const raiz = raizDeCheckout(p, dir, deps.existe);
    if (raiz === null) continue;
    throw new ArquivoRecusadoError(
      `${papel} aponta para dentro de um checkout (${raiz})${viaLink ? ', através de um link ou junção' : ''}. ` +
        'As capturas brutas têm dados reais do comprador e têm de ficar FORA de qualquer ' +
        'checkout — numa pasta que nenhum git add alcança.',
    );
  }
  return absoluto;
}

export interface CaminhosDaCaptura {
  /** `--pasta`, resolved. */
  readonly pasta: string;
  /** `<pasta>/<nome>` — created exclusively by the script; every file lands here. */
  readonly destino: string;
}

/**
 * Every path check, BEFORE any credential is read or any request leaves: `--pasta`
 * absolute, outside every checkout, existing, a directory; `<pasta>/<nome>`
 * outside every checkout and NOT existing yet (the script then creates it
 * exclusively — {@link criarPastaExclusiva} — so this is the early half).
 */
export function exigirCaminhosDaCaptura(
  args: Pick<ArgsCapturaAuditoria, 'pasta' | 'nome'>,
  deps: DepsDoCaminho,
): CaminhosDaCaptura {
  const p = deps.caminhos ?? nodePath;
  const pasta = exigirForaDeCheckout('--pasta', args.pasta, deps);
  const tipo = deps.tipo(pasta);
  if (tipo === 'ausente') {
    throw new ArquivoRecusadoError(
      '--pasta não existe. Crie-a antes, num caminho ABSOLUTO fora de qualquer checkout — a ' +
        'captura só cria a subpasta --nome dentro dela.',
    );
  }
  if (tipo === 'outro') {
    throw new ArquivoRecusadoError('--pasta não é uma pasta (é um arquivo ou outra coisa).');
  }
  const destino = exigirForaDeCheckout('<pasta>/<nome>', p.join(pasta, args.nome), deps);
  if (deps.existe(destino)) {
    throw new ArquivoRecusadoError(
      '<pasta>/<nome> já existe; esta ferramenta nunca sobrescreve uma captura. Use outro --nome.',
    );
  }
  return { pasta, destino };
}

/* -------------------------------------------------------------------------- */
/*                                 the writer                                  */
/* -------------------------------------------------------------------------- */

/** The filesystem steps of the writer — `node:fs` in the script ({@link FS_DA_GRAVACAO}). */
export interface OperacoesDeGravacao {
  /** `mkdirSync(caminho)` — NOT recursive: fails with `EEXIST` rather than reuse a folder. */
  readonly criarPasta: (caminho: string) => void;
  /** `openSync(caminho, 'wx')` — creates the file, and fails if it already exists. */
  readonly criarExclusivo: (caminho: string) => number;
  readonly escrever: (fd: number, bytes: Uint8Array) => void;
  readonly fechar: (fd: number) => void;
  /** `linkSync(de, para)` — a hard link; fails with `EEXIST` rather than overwrite. */
  readonly vincular: (de: string, para: string) => void;
  readonly remover: (caminho: string) => void;
}

/** The writer's steps over `node:fs`. */
export const FS_DA_GRAVACAO: OperacoesDeGravacao = {
  criarPasta: (caminho) => {
    mkdirSync(caminho);
  },
  criarExclusivo: (caminho) => openSync(caminho, 'wx'),
  escrever: (fd, bytes) => {
    writeFileSync(fd, bytes);
  },
  fechar: (fd) => {
    closeSync(fd);
  },
  vincular: (de, para) => {
    linkSync(de, para);
  },
  remover: (caminho) => {
    rmSync(caminho, { force: true });
  },
};

/** What one write did — reported, never thrown past the report. */
export interface ResultadoDaGravacao {
  /** The file is on disk under its FINAL name, complete. */
  readonly salvo: boolean;
  /** The system error code of the step that failed — `null` when none did. */
  readonly codigo: string | null;
  /** The `.parcial` file that could not be removed — `null` when none is left. */
  readonly parcialRestante: string | null;
}

/** The suffix of the exclusive scratch file {@link gravarSemSobrescrever} writes first. */
export const SUFIXO_PARCIAL = '.parcial';

/**
 * A Node system error's `code` (`ENOSPC`, `EEXIST`, `EPERM`), or `null` when `err`
 * is not one. Rule 6's narrowing BY SHAPE: Node exports no class for its system
 * errors, and what every one carries — and a bug does not — is a string `code`, a
 * numeric `errno` and a string `syscall`. Anything else is rethrown by the caller.
 */
export function codigoDeErroDeSistema(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as {
    readonly code?: unknown;
    readonly errno?: unknown;
    readonly syscall?: unknown;
  };
  return typeof e.code === 'string' &&
    /^[A-Z][A-Z0-9_]{1,31}$/.test(e.code) &&
    typeof e.errno === 'number' &&
    typeof e.syscall === 'string'
    ? e.code
    : null;
}

/**
 * Write `bytes` to `destino` ATOMICALLY and never over an existing file: an
 * exclusive `<destino>.parcial`, the bytes, a hard link to `destino` (`EEXIST`
 * rather than overwrite), the partial removed ALWAYS. A system error at any step is
 * RETURNED; a failure at step 1 removes nothing (a file that existed before is
 * never ours to delete); anything that is not a system error is rethrown.
 */
export function gravarSemSobrescrever(
  destino: string,
  bytes: Uint8Array,
  fs: OperacoesDeGravacao,
): ResultadoDaGravacao {
  const parcial = `${destino}${SUFIXO_PARCIAL}`;
  let fd: number;
  try {
    fd = fs.criarExclusivo(parcial);
  } catch (err) {
    const codigo = codigoDeErroDeSistema(err);
    if (codigo === null) throw err;
    return { salvo: false, codigo, parcialRestante: null };
  }

  let codigo: string | null = null;
  let parcialRestante: string | null = null;
  try {
    try {
      try {
        fs.escrever(fd, bytes);
      } finally {
        fs.fechar(fd);
      }
      fs.vincular(parcial, destino);
    } catch (err) {
      codigo = codigoDeErroDeSistema(err);
      if (codigo === null) throw err;
    }
  } finally {
    try {
      fs.remover(parcial);
    } catch (err) {
      if (codigoDeErroDeSistema(err) === null) throw err;
      parcialRestante = parcial;
    }
  }
  return { salvo: codigo === null, codigo, parcialRestante };
}

/**
 * Create `<pasta>/<nome>` — NOT recursively, so an existing folder (another
 * capture's, or one that appeared since {@link exigirCaminhosDaCaptura}) is a
 * refusal rather than a reuse.
 */
export function criarPastaExclusiva(destino: string, fs: OperacoesDeGravacao): void {
  try {
    fs.criarPasta(destino);
  } catch (err) {
    const codigo = codigoDeErroDeSistema(err);
    if (codigo === null) throw err;
    throw new ArquivoRecusadoError(
      `<pasta>/<nome> não pôde ser criada (${codigo}) — ${
        codigo === 'EEXIST' ? 'ela já existe: use outro --nome.' : 'confira a pasta e rode de novo.'
      }`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/*                              the network guard                              */
/* -------------------------------------------------------------------------- */

/** The ONE host a capture request may reach — the client's own default base URL. */
export const HOST_DA_CAPTURA: string = new URL(DEFAULT_API_BASE_URL).hostname;

/** One API path the audit reads. */
export interface ModeloDeCaminho {
  /** File-name stem — no id, so a file name never carries a response value. */
  readonly nome: string;
  /** The path with ids as `{id}` — what the report prints. */
  readonly modelo: string;
  readonly padrao: RegExp;
  /** What a 401/403 MEANS here — the reader's own {@link ContextoLeitura}. */
  readonly leitura: ContextoLeitura;
  /**
   * The package client's OWN schema for this path (the one `parseOk` runs) — so
   * the report can say which saved 2xx body the client REFUSED
   * ({@link conferirEsquema}). The reader folds that refusal into `erro-do-canal`,
   * which is otherwise indistinguishable from an outage.
   */
  readonly esquema: ZodType;
}

const ID = '\\d{1,20}';

/**
 * EXACTLY the paths `auditoriaLeitura.ts` reaches through the package client
 * (`packages/integrations/mercado-livre/src/api.ts`): `searchClaims`, `getClaim`,
 * `getClaimAffectsReputation`, `getClaimReturns` (v2), `getClaimReturnCost` and
 * `getBillingOrderDetails`. The end-to-end test drives the real reader and pins
 * that every one of them is reached and nothing else is.
 */
export const MODELOS_DA_CAPTURA: readonly ModeloDeCaminho[] = [
  {
    nome: 'claims-search',
    modelo: '/post-purchase/v1/claims/search',
    padrao: /^\/post-purchase\/v1\/claims\/search$/,
    leitura: 'outro',
    esquema: mlClaimSearchSchema,
  },
  {
    nome: 'claim',
    modelo: '/post-purchase/v1/claims/{id}',
    padrao: new RegExp(`^/post-purchase/v1/claims/${ID}$`),
    leitura: 'outro',
    esquema: mlClaimSchema,
  },
  {
    nome: 'claim-affects-reputation',
    modelo: '/post-purchase/v1/claims/{id}/affects-reputation',
    padrao: new RegExp(`^/post-purchase/v1/claims/${ID}/affects-reputation$`),
    leitura: 'reputacao',
    esquema: mlClaimAffectsReputationSchema,
  },
  {
    nome: 'claim-returns-v2',
    modelo: '/post-purchase/v2/claims/{id}/returns',
    padrao: new RegExp(`^/post-purchase/v2/claims/${ID}/returns$`),
    leitura: 'outro',
    esquema: mlClaimReturnSchema,
  },
  {
    nome: 'claim-return-cost',
    modelo: '/post-purchase/v1/claims/{id}/charges/return-cost',
    padrao: new RegExp(`^/post-purchase/v1/claims/${ID}/charges/return-cost$`),
    leitura: 'outro',
    esquema: mlClaimReturnCostSchema,
  },
  {
    nome: 'billing-order-details',
    modelo: '/billing/integration/group/ML/order/details',
    padrao: /^\/billing\/integration\/group\/ML\/order\/details$/,
    leitura: 'faturamento',
    esquema: mlBillingOrderDetailsSchema,
  },
];

/** The audit path a pathname is, or `null`. */
export function modeloDoCaminho(pathname: string): ModeloDeCaminho | null {
  return MODELOS_DA_CAPTURA.find((m) => m.padrao.test(pathname)) ?? null;
}

function urlOuNull(url: string): URL | null {
  try {
    return new URL(url);
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

/** The URL string of any `fetch` input. */
export function urlDaRequisicao(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** The verb of a `fetch` call, upper-cased — `GET` when none was given. */
export function metodoDaRequisicao(input: string | URL | Request, init?: RequestInit): string {
  const metodo = init?.method ?? (input instanceof Request ? input.method : 'GET');
  return metodo.toUpperCase();
}

/**
 * The whole rule: `https`, the EXACT production API host, the default port, no
 * credentials in the URL, the verb `GET`, and one of {@link MODELOS_DA_CAPTURA}.
 * ⚠️ The path half is what makes "read-only" structural: the OAuth token endpoint
 * lives on the SAME host, so a host-only guard would let a refresh through.
 */
export function requisicaoPermitidaNaCaptura(url: string, metodo: string): boolean {
  const u = urlOuNull(url);
  return (
    u !== null &&
    metodo === 'GET' &&
    u.protocol === 'https:' &&
    u.hostname === HOST_DA_CAPTURA &&
    u.port === '' &&
    u.username === '' &&
    u.password === '' &&
    modeloDoCaminho(u.pathname) !== null
  );
}

/** A refused request, for the error line: method + host + (on the ML host) path. Never the query. */
export function alvoParaRelatorio(url: string, metodo: string): string {
  const verbo = /^[A-Z]{1,10}$/.test(metodo) ? metodo : '(método ilegível)';
  const u = urlOuNull(url);
  if (u === null) return `${verbo} (url ilegível)`;
  const host = u.hostname || '(sem host)';
  return u.hostname === HOST_DA_CAPTURA ? `${verbo} ${host}${u.pathname}` : `${verbo} ${host}`;
}

/** The cause code of a refused redirect — undici's `cause.message` is `unexpected redirect`. */
export const CAUSA_REDIRECIONAMENTO = 'redirecionamento-recusado';

/** The cause code when the rejection carries nothing token-shaped. */
export const CAUSA_FALHA_DE_REDE = 'falha-de-rede';

/**
 * A value-free cause for a `fetch` rejection: {@link CAUSA_REDIRECIONAMENTO} for
 * the redirect `redirect: 'error'` refused, else the cause's system `code`
 * (`ECONNRESET`, `ENOTFOUND`, `UND_ERR_CONNECT_TIMEOUT`) when it is a token, else
 * {@link CAUSA_FALHA_DE_REDE}. A message is never printed — only compared with
 * one fixed string.
 */
export function causaDaFalhaDeRede(err: TypeError): string {
  const causa = (err as { readonly cause?: unknown }).cause;
  if (!(causa instanceof Error)) return CAUSA_FALHA_DE_REDE;
  if (causa.message === 'unexpected redirect') return CAUSA_REDIRECIONAMENTO;
  const codigo = (causa as { readonly code?: unknown }).code;
  return typeof codigo === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(codigo)
    ? codigo
    : CAUSA_FALHA_DE_REDE;
}

/** What the guard records — appended to as the run goes, read by the report. */
export interface OcorrenciasDaGuarda {
  /** Refused before leaving: method + host + (on the ML host) path. */
  readonly bloqueios: string[];
  /**
   * An ALLOWED request whose `fetch` rejected — a network failure, or a redirect
   * `redirect: 'error'` refused: method + path TEMPLATE + cause code.
   */
  readonly falhasDeRede: string[];
}

/**
 * The audit client's `fetch` guard: a request {@link requisicaoPermitidaNaCaptura}
 * refuses is recorded in `bloqueios` and rejected without reaching `interno`; an
 * allowed one goes out with `redirect: 'error'`, so no hop can leave the host the
 * guard checked.
 *
 * ⚠️ With a real `fetch`, `redirect: 'error'` does NOT resolve with a
 * `redirected` response: it REJECTS with a `TypeError` (`cause`: `unexpected
 * redirect`), exactly like a network failure. And the package client turns ANY
 * fetch rejection into a `MercadoLivreNetworkError` (after its network retries),
 * which the reader then classifies as `erro-do-canal` — so a refusal, a redirect
 * or an outage would vanish into a verdict, with no file and no line. That is why
 * each one is ALSO recorded here (`TypeError` only — anything else is rethrown
 * untouched), and the report prints it and exits 1. One entry per ATTEMPT: the
 * client's retries are left as production has them, and the report groups them.
 */
export function criarFetchGuardado(
  interno: typeof globalThis.fetch,
  ocorrencias: OcorrenciasDaGuarda,
): typeof globalThis.fetch {
  return async (input, init) => {
    const url = urlDaRequisicao(input);
    const metodo = metodoDaRequisicao(input, init);
    if (!requisicaoPermitidaNaCaptura(url, metodo)) {
      const alvo = alvoParaRelatorio(url, metodo);
      ocorrencias.bloqueios.push(alvo);
      throw new RequisicaoBloqueadaNaCapturaError(alvo);
    }
    let res: Response;
    try {
      res = await interno(input, { ...init, redirect: 'error' });
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      // The guard passed, so the path IS one of the templates.
      const modelo = modeloDoCaminho(new URL(url).pathname);
      ocorrencias.falhasDeRede.push(
        `${metodo} ${modelo?.modelo ?? '(caminho fora da lista)'} — ${causaDaFalhaDeRede(err)}`,
      );
      throw err;
    }
    // Defence in depth for an injected `fetch` that follows anyway; undici never
    // resolves a `redirected` response under `redirect: 'error'` (see above).
    if (res.redirected) {
      const alvo = `${alvoParaRelatorio(url, metodo)} (redirecionada — recusada)`;
      ocorrencias.bloqueios.push(alvo);
      throw new RequisicaoBloqueadaNaCapturaError(alvo);
    }
    return res;
  };
}

/* -------------------------------------------------------------------------- */
/*                            the tee and the session                          */
/* -------------------------------------------------------------------------- */

/**
 * The file a response is saved under: `NN-<leitura>.json`, and the status in the
 * name for anything but a 200 (`fixtureFileName`'s rule — a 206, a 404 or a 403
 * must never wear a complete body's name). `seq` makes it unique and keeps the
 * request order; the name carries NO id, so no report line echoes one.
 */
export function nomeDoArquivoDaResposta(seq: number, nome: string, status: number): string {
  const n = String(seq).padStart(2, '0');
  return status === 200 ? `${n}-${nome}.json` : `${n}-${nome}.${String(status)}.json`;
}

/** One response the audit client received, and what happened to its body. */
export interface RegistroDaRequisicao {
  readonly seq: number;
  readonly metodo: string;
  /** The real pathname (ids included) — written to `requisicoes.json`, never printed. */
  readonly caminho: string;
  /** The query as sent (order ids, paging) — never a token: that rides in a header. */
  readonly consulta: Readonly<Record<string, string>>;
  readonly modelo: ModeloDeCaminho;
  readonly status: number;
  readonly bytes: number;
  /** ML's error code, when the body has a token-shaped one ({@link codigoDoErroMl}). */
  readonly codigoDeErro: string | null;
  /** The client's schema over a 2xx body ({@link conferirEsquema}); `null` for any other status. */
  readonly esquema: ConferenciaDoEsquema | null;
  /** Absolute path of the file. */
  readonly arquivo: string;
  readonly gravacao: ResultadoDaGravacao;
}

export interface SessaoDeCaptura {
  /** The audit client's `fetch`: the guard over the tee over the real `fetch`. */
  readonly fetch: typeof globalThis.fetch;
  readonly registros: readonly RegistroDaRequisicao[];
  readonly bloqueios: readonly string[];
  readonly falhasDeRede: readonly string[];
}

const decodificador = new TextDecoder('utf-8');

/** Whether the client's schema accepted a saved 2xx body — and, if not, WHICH fields. */
export type ConferenciaDoEsquema =
  | { readonly ok: true }
  | { readonly ok: false; readonly campos: readonly string[] };

/** A field name as printed: a key-shaped segment as is, an array index as `[]`, anything else `(?)`. */
function segmentoImprimivel(segmento: PropertyKey): string {
  if (typeof segmento === 'number') return '[]';
  return typeof segmento === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(segmento)
    ? segmento
    : '(?)';
}

/**
 * Run the package client's own schema over a saved body, parsed as `parseOk`
 * parses it (an empty body is `null`). The capture exists to compare the
 * mock-built schemas with reality, and the reader folds a refused body into
 * `erro-do-canal` — so without this a schema drift reads as a plain `200`.
 * Reports field PATHS only (`parseOk`'s rule: paths are names, never values);
 * a segment that is not key-shaped is masked anyway.
 */
export function conferirEsquema(esquema: ZodType, bytes: Uint8Array): ConferenciaDoEsquema {
  const texto = decodificador.decode(bytes);
  let corpo: unknown = null;
  if (texto.length > 0) {
    try {
      corpo = JSON.parse(texto) as unknown;
    } catch (err) {
      if (err instanceof SyntaxError) return { ok: false, campos: ['(não é JSON)'] };
      throw err;
    }
  }
  const resultado = esquema.safeParse(corpo);
  if (resultado.success) return { ok: true };
  const campos = resultado.error.issues.map((i) =>
    i.path.length === 0 ? '(raiz)' : i.path.map(segmentoImprimivel).join('.'),
  );
  return { ok: false, campos: [...new Set(campos)] };
}

/** A token-shaped ML error code — never free text. */
const FORMA_CODIGO = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * The `error` field of an ML error body (`{"message":…,"error":"forbidden",…}`),
 * only when it is a short TOKEN. `message` is never read: it can echo request data.
 */
export function codigoDoErroMl(bytes: Uint8Array): string | null {
  let corpo: unknown;
  try {
    corpo = JSON.parse(decodificador.decode(bytes)) as unknown;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  if (typeof corpo !== 'object' || corpo === null || Array.isArray(corpo)) return null;
  const erro = (corpo as Record<string, unknown>).error;
  return typeof erro === 'string' && FORMA_CODIGO.test(erro) ? erro : null;
}

/**
 * The capture session: the audit client's `fetch` = guard → tee → `fetchReal`.
 * The tee reads a CLONE of each body as bytes, writes them at once through
 * `gravar` (so a run that dies half-way still leaves every earlier file), records
 * the request BY NAME, and returns the original response untouched.
 */
export function criarSessaoDeCaptura(opcoes: {
  readonly fetchReal: typeof globalThis.fetch;
  readonly destino: string;
  readonly gravar: (arquivo: string, bytes: Uint8Array) => ResultadoDaGravacao;
  readonly caminhos?: Pick<typeof nodePath, 'join'>;
}): SessaoDeCaptura {
  const p = opcoes.caminhos ?? nodePath;
  const registros: RegistroDaRequisicao[] = [];
  const ocorrencias: OcorrenciasDaGuarda = { bloqueios: [], falhasDeRede: [] };

  const tee: typeof globalThis.fetch = async (input, init) => {
    const res = await opcoes.fetchReal(input, init);
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    const u = new URL(urlDaRequisicao(input));
    const modelo = modeloDoCaminho(u.pathname);
    // The guard sits in front of this tee, so an unknown path cannot reach here.
    if (modelo === null) {
      throw new RequisicaoBloqueadaNaCapturaError(alvoParaRelatorio(u.href, 'GET'));
    }
    const seq = registros.length + 1;
    const arquivo = p.join(opcoes.destino, nomeDoArquivoDaResposta(seq, modelo.nome, res.status));
    registros.push({
      seq,
      metodo: metodoDaRequisicao(input, init),
      caminho: u.pathname,
      consulta: Object.fromEntries(u.searchParams),
      modelo,
      status: res.status,
      bytes: bytes.byteLength,
      codigoDeErro: res.status >= 400 ? codigoDoErroMl(bytes) : null,
      esquema: res.ok ? conferirEsquema(modelo.esquema, bytes) : null,
      arquivo,
      gravacao: opcoes.gravar(arquivo, bytes),
    });
    return res;
  };

  return {
    fetch: criarFetchGuardado(tee, ocorrencias),
    registros,
    bloqueios: ocorrencias.bloqueios,
    falhasDeRede: ocorrencias.falhasDeRede,
  };
}

/**
 * The audit client — the same `createMercadoLivreApi` call as the reader's
 * default (`criarApiPadrao`), plus the session's `fetch`. `retryDelayMs` is for
 * tests only.
 */
export function criarApiDaCaptura(opcoes: {
  readonly fetch: typeof globalThis.fetch;
  readonly getAccessToken: () => Promise<string>;
  readonly invalidateAccessToken: (token: string) => void | Promise<void>;
  readonly retryDelayMs?: (attempt: number) => number;
}): MercadoLivreApi {
  return createMercadoLivreApi({
    getAccessToken: opcoes.getAccessToken,
    onAccessTokenRejected: opcoes.invalidateAccessToken,
    fetch: opcoes.fetch,
    ...(opcoes.retryDelayMs === undefined ? {} : { retryDelayMs: opcoes.retryDelayMs }),
  });
}

/* -------------------------------------------------------------------------- */
/*                                  the target                                 */
/* -------------------------------------------------------------------------- */

/** The `entradaId` of a capture's target — there is no devolução, only the origin sale. */
export const ENTRADA_DA_CAPTURA = 'captura';

function comoRegistro(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * The origin pedido as an {@link AlvoAuditoria} — the ORIGIN half of
 * `carregarAlvoAuditoria`'s checks (`@delfrance/data/admin/auditoria-devolucao`),
 * which does not export them: the pedido exists, belongs to `integracaoId`
 * (`contaIdFromRef(integracaoPedidoOuterRef)`), and that conta's tipo is Mercado
 * Livre (`canalAuditoriaDaIntegracao`). Raw reads, as the core does. No devolução
 * is required, so the entrada half is skipped and `entradaId` is a marker.
 */
export async function carregarAlvoDaCaptura(
  db: Firestore,
  integracaoId: string,
  pedidoId: string,
): Promise<AlvoAuditoria> {
  const [origemSnap, integracaoSnap] = await Promise.all([
    pedidoCollection.docRef(db, {}, pedidoId).get(),
    integracaoCollection.docRef(db, {}, integracaoId).get(),
  ]);
  const origem = comoRegistro(origemSnap.data());
  if (!origemSnap.exists || origem === null) {
    throw new AlvoDaCapturaRecusadoError('--pedido: o pedido não existe neste projeto.');
  }
  if (contaIdFromRef(origem.integracaoPedidoOuterRef) !== integracaoId) {
    throw new AlvoDaCapturaRecusadoError(
      '--pedido não foi importado por --integracao (integracaoPedidoOuterRef aponta para outra ' +
        'conta, ou para nenhuma).',
    );
  }
  const integracao = comoRegistro(integracaoSnap.data());
  if (canalAuditoriaDaIntegracao(integracao?.tipo) !== CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre) {
    throw new AlvoDaCapturaRecusadoError(
      '--integracao não existe ou não é uma conta do Mercado Livre.',
    );
  }
  const numero = origem.numero;
  return {
    canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
    integracaoId,
    pedidoOrigemId: pedidoId,
    entradaId: ENTRADA_DA_CAPTURA,
    origem,
    // No devolução ⇒ the reader audits the whole sale, which is what a capture wants.
    entrada: {},
    numeroPedido: typeof numero === 'string' && numero !== '' ? numero : null,
  };
}

/* -------------------------------------------------------------------------- */
/*                                 the capture                                 */
/* -------------------------------------------------------------------------- */

export interface VereditoDaCaptura {
  /** The real builder's output — exactly what the reader hands the core. */
  readonly resultado: ResultadoConferenciaAuditoria;
  /**
   * The block the core would STORE on a FIRST check of a devolução created now
   * (`aplicarConferenciaAuditoria` over `auditoriaDevolucaoInicial`): this is where
   * `totalCentavos` is summed and `status` decided.
   */
  readonly blocoQueSeriaGravado: AuditoriaDevolucao;
}

/**
 * Run the REAL reader (`criarLeitorAuditoriaMl`, so a conta that stops
 * authenticating mid-run reads `conta-desconectada` exactly as in production) over
 * `api`, then the shared fold. Writes nothing to Firestore.
 */
export async function executarCapturaAuditoria(e: {
  readonly db: Firestore;
  readonly api: MercadoLivreApi;
  readonly alvo: AlvoAuditoria;
  readonly agoraUs: number;
}): Promise<VereditoDaCaptura> {
  const ler = criarLeitorAuditoriaMl({ db: e.db, criarApi: () => Promise.resolve(e.api) });
  const resultado = await ler(e.alvo);
  const inicial = auditoriaDevolucaoInicial({
    canal: e.alvo.canal,
    entradaId: e.alvo.entradaId,
    integracaoId: e.alvo.integracaoId,
    criadaEmUs: e.agoraUs,
  });
  return {
    resultado,
    blocoQueSeriaGravado: aplicarConferenciaAuditoria(inicial, resultado, e.agoraUs),
  };
}

/** UTF-8 bytes of a JSON document (2-space indent, trailing newline). */
export function bytesDeJson(valor: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(valor, null, 2)}\n`);
}

/** `requisicoes.json` — the request log, for matching each file with its request. */
export function manifestoDasRequisicoes(registros: readonly RegistroDaRequisicao[]): unknown {
  return {
    versao: 1,
    host: HOST_DA_CAPTURA,
    requisicoes: registros.map((r) => ({
      seq: r.seq,
      metodo: r.metodo,
      modelo: r.modelo.modelo,
      caminho: r.caminho,
      consulta: r.consulta,
      status: r.status,
      bytes: r.bytes,
      arquivo: nodePath.basename(r.arquivo),
      salvo: r.gravacao.salvo,
      esquema: r.esquema,
    })),
  };
}

/* -------------------------------------------------------------------------- */
/*                                  the report                                 */
/* -------------------------------------------------------------------------- */

/** What a non-200 MEANS for this read — our own sentence, keyed on status + path. */
export function leituraDoStatus(modelo: ModeloDeCaminho, status: number): string | null {
  if (status === 200) return null;
  if (status === 401 || status === 403) {
    if (modelo.leitura === 'faturamento') {
      return `faturamento: ${String(status)} → app sem a permissão Faturamento`;
    }
    if (modelo.leitura === 'reputacao') {
      return `reputação: ${String(status)} → app sem permissão para as métricas de reputação`;
    }
    return `${String(status)} → recusa de autorização nesta leitura`;
  }
  if (status === 404) {
    return modelo.nome === 'claim-returns-v2' || modelo.nome === 'claim-return-cost'
      ? '404 → o leitor lê como "não há"'
      : '404 → recurso não encontrado (o leitor lê como erro-do-canal)';
  }
  if (status === 206) return '206 → corpo PARCIAL';
  if (status === 429) return '429 → limite de chamadas do ML';
  if (status >= 500) return `${String(status)} → erro do lado do ML`;
  return null;
}

const MOTIVOS_CONHECIDOS: ReadonlySet<string> = new Set(
  Object.values(MOTIVO_AUDITORIA_INDISPONIVEL),
);

function motivoImprimivel(motivo: string | null): string {
  if (motivo === null) return '—';
  return MOTIVOS_CONHECIDOS.has(motivo) ? motivo : '(formato inesperado)';
}

function enumImprimivel(valor: string, conhecidos: Readonly<Record<string, string>>): string {
  return Object.values(conhecidos).includes(valor) ? valor : '(formato inesperado)';
}

function linhasDaGravacao(g: ResultadoDaGravacao, arquivo: string): string[] {
  const linhas: string[] = [];
  if (!g.salvo) {
    linhas.push(`     ⚠️ NÃO salvo — a gravação falhou (${g.codigo ?? '?'}): ${arquivo}`);
  }
  if (g.parcialRestante !== null) {
    linhas.push(
      `     ⚠️ sobrou o parcial ${g.parcialRestante} — tem dados do comprador: apague-o.`,
    );
  }
  return linhas;
}

/**
 * Identical entries collapsed, in first-seen order, with `(×N tentativas)` when
 * repeated — the client retries a rejected `fetch` (3 times by default), and the
 * guard records every attempt, so one refused request is N identical lines.
 */
export function agruparTentativas(entradas: readonly string[]): string[] {
  const contagem = new Map<string, number>();
  for (const e of entradas) contagem.set(e, (contagem.get(e) ?? 0) + 1);
  return [...contagem].map(([e, n]) => (n === 1 ? e : `${e} (×${String(n)} tentativas)`));
}

/** The reads whose schema drift hides every per-claim read after them. */
const LEITURAS_QUE_ESCONDEM_AS_DEMAIS: ReadonlySet<string> = new Set(['claims-search', 'claim']);

export interface EntradaDoRelatorio {
  readonly destino: string;
  readonly registros: readonly RegistroDaRequisicao[];
  readonly bloqueios: readonly string[];
  readonly falhasDeRede: readonly string[];
  /** `null` when the run threw before the verdict. */
  readonly veredito: VereditoDaCaptura | null;
  readonly gravacaoDoVeredito: ResultadoDaGravacao | null;
  readonly gravacaoDoManifesto: ResultadoDaGravacao | null;
}

export interface SaidaDoRelatorio {
  readonly linhas: readonly string[];
  /**
   * `0` only when there is a verdict, nothing was blocked, no request failed at
   * the network and every file was saved. A body the schema REFUSED is still
   * `0`: the capture of that body IS the point — the report flags it.
   */
  readonly codigo: 0 | 1;
}

/**
 * The report, pt-BR, built BY NAME: file paths, path templates, statuses, ML
 * error codes of a closed token shape, counts, and the verdict's enums and cents.
 * Never a URL, a query, a token, a body or a buyer value.
 */
export function montarRelatorio(e: EntradaDoRelatorio): SaidaDoRelatorio {
  const linhas: string[] = [
    `== capturar:auditoria-devolucao — Mercado Livre de PRODUÇÃO (${HOST_DA_CAPTURA}), somente leitura ==`,
    '   Sem URL, consulta, token, corpo ou dado do comprador nas linhas abaixo.',
    `   pasta da captura: ${e.destino}`,
    '',
    `## Requisições (${String(e.registros.length)})`,
  ];
  if (e.registros.length === 0) {
    linhas.push(
      '  nenhuma resposta — sem order id nem reclamação para ler, ou toda requisição falhou ' +
        '(veja as seções ❌ abaixo, se houver).',
    );
  }
  let falhas = 0;
  let rejeitadas = 0;
  let escondeAsDemais = false;
  for (const r of e.registros) {
    linhas.push(
      `  ${String(r.seq).padStart(2, '0')} ${r.metodo} ${r.modelo.modelo}  ${String(r.status)}  → ` +
        `${nodePath.basename(r.arquivo)} (${String(r.bytes)} B)`,
    );
    const leitura = leituraDoStatus(r.modelo, r.status);
    if (leitura !== null || r.codigoDeErro !== null) {
      linhas.push(
        `     ${leitura ?? String(r.status)}${r.codigoDeErro === null ? '' : ` (error=${r.codigoDeErro})`}`,
      );
    }
    if (r.esquema !== null) {
      if (r.esquema.ok) {
        linhas.push('     esquema: ok');
      } else {
        rejeitadas += 1;
        if (LEITURAS_QUE_ESCONDEM_AS_DEMAIS.has(r.modelo.nome)) escondeAsDemais = true;
        linhas.push(
          `     ⚠️ esquema: REJEITADO (campos: ${r.esquema.campos.join(', ')}) → o cliente recusou ` +
            'este corpo e o leitor o leu como erro-do-canal',
        );
      }
    }
    if (!r.gravacao.salvo) falhas += 1;
    linhas.push(...linhasDaGravacao(r.gravacao, r.arquivo));
  }
  if (rejeitadas > 0) {
    linhas.push(
      `  ⚠️ ${String(rejeitadas)} corpo(s) 2xx rejeitado(s) pelo esquema do cliente — é exatamente a ` +
        'divergência que esta captura procura; os arquivos estão salvos.',
    );
  }
  if (escondeAsDemais) {
    linhas.push(
      '  ⚠️ Um corpo de claims-search/claim foi rejeitado: o leitor ficou sem essas reclamações, então ' +
        'affects-reputation, returns v2 e return-cost delas NÃO foram pedidos nem capturados.',
    );
  }

  const bloqueios = agruparTentativas(e.bloqueios);
  if (bloqueios.length > 0) {
    linhas.push(
      '',
      `## ❌ Bloqueadas pela guarda (${String(bloqueios.length)}) — nada disso saiu da máquina`,
      ...bloqueios.map((b) => `  ${b}`),
      '  O leitor leu cada bloqueio como erro-do-canal: o veredito abaixo NÃO é o da produção.',
    );
  }

  const falhasDeRede = agruparTentativas(e.falhasDeRede);
  if (falhasDeRede.length > 0) {
    linhas.push(
      '',
      `## ❌ Sem resposta (${String(falhasDeRede.length)}) — falha de rede ou redirecionamento recusado`,
      ...falhasDeRede.map((f) => `  ${f}`),
      `  ${CAUSA_REDIRECIONAMENTO}: o ML respondeu com um redirecionamento, que a captura nunca segue.`,
      '  Nenhum arquivo para estas leituras; o leitor as leu como erro-do-canal: o veredito abaixo',
      '  NÃO é o da produção. Rode de novo com outro --nome.',
    );
  }

  linhas.push('', '## Veredito que a auditoria gravaria (veredito.json)');
  const v = e.veredito;
  if (v === null) {
    linhas.push('  nenhum — a execução parou antes do veredito (veja o erro abaixo).');
  } else {
    const b = v.blocoQueSeriaGravado;
    const ref = b.referencias;
    linhas.push(
      `  tarifas.veredito ....... ${enumImprimivel(b.tarifas.veredito, VEREDITO_TARIFAS_DEVOLUCAO)}`,
      `  tarifas.totalCentavos .. ${String(b.tarifas.totalCentavos)}`,
      `  tarifas.itens .......... ${String(b.tarifas.itens.length)} cobrança(s), ${String(b.tarifas.estornadas.length)} estorno(s)`,
      `  tarifas.motivo ......... ${motivoImprimivel(b.tarifas.motivo)}`,
      `  reputacao.veredito ..... ${enumImprimivel(b.reputacao.veredito, VEREDITO_REPUTACAO_DEVOLUCAO)}`,
      `  reputacao.motivo ....... ${motivoImprimivel(b.reputacao.motivo)}`,
      `  motivoIndisponivel ..... ${motivoImprimivel(b.motivoIndisponivel)}`,
      `  status ................. ${enumImprimivel(b.status, STATUS_AUDITORIA_DEVOLUCAO)}`,
      `  referências ............ ${String(ref.orderIds.length)} order(s), ${String(ref.claimIds.length)} reclamação(ões), ${String(ref.returnSns.length)} devolução(ões)`,
    );
  }
  for (const [nome, g] of [
    ['veredito.json', e.gravacaoDoVeredito],
    ['requisicoes.json', e.gravacaoDoManifesto],
  ] as const) {
    if (g === null) continue;
    if (!g.salvo) falhas += 1;
    linhas.push(
      g.salvo
        ? `  ${nome} SALVO`
        : `  ⚠️ ${nome} NÃO salvo — a gravação falhou (${g.codigo ?? '?'})`,
    );
    if (g.parcialRestante !== null) {
      linhas.push(`     ⚠️ sobrou o parcial ${g.parcialRestante} — apague-o.`);
    }
  }

  linhas.push(
    '',
    '## Próximo passo',
    '  Mande-me SÓ o caminho da pasta da captura (acima). Não cole os arquivos numa issue,',
    '  num PR ou num chat, e não os coloque dentro do repositório: têm dados REAIS do comprador.',
  );
  if (falhas > 0) {
    linhas.push(`  ⚠️ ${String(falhas)} arquivo(s) não foram salvos — veja as linhas ⚠️ acima.`);
  }
  const ok = v !== null && falhas === 0 && e.bloqueios.length === 0 && e.falhasDeRede.length === 0;
  return { linhas, codigo: ok ? 0 : 1 };
}

/* -------------------------------------------------------------------------- */
/*                                   errors                                    */
/* -------------------------------------------------------------------------- */

function nomeDaClasse(err: unknown): string {
  if (typeof err !== 'object' || err === null) return typeof err;
  const construtor = (err as { readonly constructor?: { readonly name?: unknown } }).constructor;
  return typeof construtor?.name === 'string' && construtor.name.length > 0
    ? construtor.name
    : 'Object';
}

/** A token-shaped `code` (`EEXIST`, `ENOTFOUND`, a gRPC number), or nothing. */
function codigoImprimivel(err: unknown): string {
  const codigo = (err as { readonly code?: unknown } | null)?.code;
  if (typeof codigo === 'number' && Number.isInteger(codigo)) return ` (code=${String(codigo)})`;
  return typeof codigo === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(codigo)
    ? ` (code=${codigo})`
    : '';
}

/**
 * One failure, described without a payload. The CLI's own errors are printed
 * whole — each message is built from names and our sentences. ⚠️ A Mercado Livre
 * error's `message` is NEVER printed (it embeds ML's own `message`, and a token
 * endpoint's body is the credential, #1015): class, reason and status only. Any
 * other error is its class name and a token-shaped code — never `util.inspect`.
 */
export function descreverErroCaptura(err: unknown): string[] {
  if (err instanceof ArgumentoInvalidoError) {
    return [`❌ ${err.message}`, '', USO_CAPTURAR_AUDITORIA];
  }
  if (
    err instanceof ArquivoRecusadoError ||
    err instanceof AlvoDaCapturaRecusadoError ||
    err instanceof ProjetoDaCredencialError ||
    err instanceof MercadoLivreContaNotConfiguredError ||
    // Names only the two env vars (`mercadoLivreOAuthConfig`), never a value.
    err instanceof MercadoLivreConfigError
  ) {
    return [`❌ ${err.message}`];
  }
  if (err instanceof MercadoLivreReauthRequiredError) {
    return [
      `🛑 PARE: ${err.name} reason=${err.reason}${err.status === null ? '' : ` status=${String(err.status)}`} — ` +
        'a conta não autentica (a auditoria gravaria conta-desconectada).',
      '   Nenhuma leitura da auditoria foi feita. Reconecte a conta pelo ERP e rode de novo.',
    ];
  }
  if (err instanceof MercadoLivreError) {
    return [`❌ ${err.name} — a mensagem do Mercado Livre não é impressa.`];
  }
  return [`❌ erro inesperado: ${nomeDaClasse(err)}${codigoImprimivel(err)}`];
}
