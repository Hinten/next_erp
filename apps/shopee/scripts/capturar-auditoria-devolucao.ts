/**
 * Capture, from the PRODUCTION BR Shopee shop, the RAW body of every read the
 * "Auditar devolução no marketplace" reader makes for ONE returned order — and
 * the verdict the audit WOULD store, without storing it.
 *
 *   pnpm --filter @delfrance/shopee-app capturar:auditoria-devolucao --order-sn <sn> --pasta <pasta absoluta> --nome <rótulo>
 *
 * ⚠️ A HUMAN runs this, never an agent (root CLAUDE.md rule 8): it calls the
 * live shop with the live legacy app's credentials. The runbook is
 * `scripts/README.md` §20 (the credentials: §19.1).
 *
 * ## The guarantees, and where each one is enforced
 *
 *  - **Read-only, the audit's four paths, nothing else.** `globalThis.fetch` is
 *    replaced, FIRST, by `criarFetchGuardado` over `CAMINHOS_DA_AUDITORIA`
 *    (`lib/shopee/devolucoes/capturarAuditoriaCli.ts`, where its test pins it):
 *    only a `GET` to `https://openplatform.shopee.com.br` on the escrow, order,
 *    return and metric-source paths goes out, with `redirect: 'error'`. The
 *    token endpoints live on that same host and are refused like everything
 *    else, so nothing here can renew the token.
 *  - **The audit's exact requests.** `executarCapturaAuditoria` runs the REAL
 *    reader (`criarLeitorAuditoriaShopee`) and the REAL verdict builder — only
 *    the client and the known `return_sn`s are injected, so no Firestore is
 *    opened, read or written.
 *  - **The bytes Shopee sent.** One file per request, from the tee's raw text,
 *    through `gravarSemSobrescrever`: an exclusive `.parcial`, a hard link to
 *    the final name, the partial removed. A failed write is REPORTED.
 *  - **Outside every checkout.** `--pasta` and `<pasta>/<nome>` go through the
 *    replay's path guards, as typed AND behind any junction, before any
 *    credential is read; `<pasta>/<nome>` must not exist and is created here,
 *    non-recursively, only after the credentials were accepted.
 *  - **Nothing printed carries a value.** The report is built by name.
 *
 * It reads ONLY the four `SHOPEE_CAP_*` variables, and the package script runs
 * it without loading any env file.
 *
 * ## Exit codes
 *
 * `0` when the verdict was built and every response that arrived is on disk —
 * Shopee error envelopes (a permission refusal on account_health included) are
 * DATA and still `0`. `1` otherwise: a refused argument, path or credential, a
 * request with no response, a failed write, or a throw.
 */
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import nodePath from 'node:path';

import { agoraUsDe } from '../lib/shopee/avisos/autorizacao';
import {
  CAMINHOS_DA_AUDITORIA,
  USO_CAPTURAR_AUDITORIA,
  criarFetchEspelhoDaAuditoria,
  criarFetchGuardado,
  criarPastaDaCaptura,
  descreverErroCapturaAuditoria,
  executarCapturaAuditoria,
  exigirCaminhosDaCapturaAuditoria,
  montarSaidaDaCapturaAuditoria,
  parseArgsCapturarAuditoria,
} from '../lib/shopee/devolucoes/capturarAuditoriaCli';
import {
  criarClienteDaCaptura,
  gravarSemSobrescrever,
  lerCredenciaisDaCaptura,
  type OperacoesDeGravacao,
} from '../lib/shopee/pedidos/capturarPedidoCli';

/** stdout — the value-free report, and nothing else. */
function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

/** stderr — the refusals and the errors. */
function aviso(message: string): void {
  console.error(message);
}

/** The writer's five steps, over `node:fs`. */
const FS_DA_GRAVACAO: OperacoesDeGravacao = {
  // `wx`: creates, and fails rather than open a file that already exists.
  criarExclusivo: (caminho) => openSync(caminho, 'wx'),
  escrever: (fd, texto) => {
    writeFileSync(fd, texto, { encoding: 'utf8' });
  },
  fechar: (fd) => {
    closeSync(fd);
  },
  // A hard link fails with EEXIST rather than overwrite.
  vincular: (de, para) => {
    linkSync(de, para);
  },
  remover: (caminho) => {
    rmSync(caminho, { force: true });
  },
};

async function main(): Promise<void> {
  // The network guard — FIRST, before an argument is read, a credential is
  // touched or a client exists. Only the audit's four GET paths pass.
  globalThis.fetch = criarFetchGuardado(globalThis.fetch, CAMINHOS_DA_AUDITORIA);

  const comando = parseArgsCapturarAuditoria(process.argv.slice(2));
  if (comando.kind === 'ajuda') {
    log(USO_CAPTURAR_AUDITORIA);
    return;
  }
  const args = comando.args;

  // Every path is guarded BEFORE a credential is read or a request leaves —
  // over the path as typed AND its real location. `existsSync` sees a
  // worktree's `.git` FILE as well as a clone's folder.
  const caminhos = exigirCaminhosDaCapturaAuditoria(args, {
    existe: existsSync,
    realpath: (c: string) => realpathSync.native(c),
    tipo: (c: string) =>
      !existsSync(c) ? 'ausente' : statSync(c).isDirectory() ? 'diretorio' : 'outro',
  });

  // ONLY the four SHOPEE_CAP_* names are read off the environment.
  const credenciais = lerCredenciaisDaCaptura(process.env);

  // The output folder, NON-recursive: it fails rather than reuse one.
  criarPastaDaCaptura(caminhos.saida, (c) => {
    mkdirSync(c);
  });

  // The tee wraps the GUARDED fetch, and the client is built over the tee.
  const espelho = criarFetchEspelhoDaAuditoria(globalThis.fetch);
  const client = criarClienteDaCaptura(credenciais, espelho.fetch);

  const resultado = await executarCapturaAuditoria({
    client,
    requisicoes: espelho.requisicoes,
    orderSn: args.orderSn,
    returnSns: args.returnSns,
    // The ONE clock read, through the app's ms → µs seam.
    agoraUs: agoraUsDe({ nowMs: Date.now() }),
    gravar: (nome, texto) =>
      gravarSemSobrescrever(nodePath.join(caminhos.saida, nome), texto, FS_DA_GRAVACAO),
  });

  const saida = montarSaidaDaCapturaAuditoria(resultado, caminhos);
  for (const linha of saida.linhas) log(linha);
  process.exitCode = saida.codigo;
}

await main().catch((err: unknown) => {
  // The describer is the tested half: a class, a code, a path — never a payload.
  for (const linha of descreverErroCapturaAuditoria(err)) aviso(linha);
  process.exitCode = 1;
});
