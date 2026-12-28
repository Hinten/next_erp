/**
 * Capture, from the PRODUCTION Mercado Livre account, the RAW response of every
 * read "Auditar devolução no marketplace" makes for ONE real returned sale — the
 * claims search, each claim, `affects-reputation`, the v2 return, the return cost
 * and the billing order details — and show the verdict the audit WOULD store.
 *
 *   pnpm --filter @delfrance/mercado-livre-app capturar:auditoria-devolucao --project <id> --integracao <id> --pedido <id da venda de origem> --pasta "C:/capturas-ml" --nome <rótulo>
 *
 * ONE line, the absolute folder QUOTED (and created beforehand): pasted into
 * PowerShell or cmd a `\` continuation is not one, and an unquoted `C:\x` reaches
 * Git Bash as the drive-relative `C:x`, which the path guard refuses.
 *
 * ⚠️ A HUMAN runs this, never an agent (root CLAUDE.md rule 8): it reads the live
 * account with the production service account and token. The runbook — env, args,
 * what is written, what to send back — is `lib/marketplace/devolucoes/README.md`
 * § "Capturar as respostas reais".
 *
 * Why it exists: every wire shape the audit reads (`affects-reputation`, returns
 * v2, `return-cost`, billing order details) was built from the docs with MOCK
 * fixtures. These captures are what the schemas, the billing-line classifier and
 * the mocks get compared with.
 *
 * ## The guarantees, and where each one is enforced
 *
 * All of them live in `lib/marketplace/devolucoes/capturaAuditoriaCli.ts`, whose
 * test pins them over a stubbed `fetch`:
 *
 *  - **The production requests, byte for byte.** The REAL reader
 *    (`criarLeitorAuditoriaMl`) drives the REAL package client and the REAL pure
 *    builder; nothing restates a request.
 *  - **Read-only toward Mercado Livre.** The audit client's `fetch` is
 *    `criarFetchGuardado`: only a `GET` to `https://api.mercadolibre.com` on the
 *    audit's six API paths, with `redirect: 'error'`. Anything else is refused and
 *    named by method + host + path, never by URL or token.
 *  - **Read-only toward Firestore** — the origin pedido, the integração, the
 *    `orderML` mirror and the pedido's incidentes are READ; nothing calls the
 *    core's writers. ⚠️ ONE honest exception, the same as `capture:fixtures`:
 *    resolving the channel context refreshes an EXPIRED token and persists the
 *    rotated credential (ML's refresh token is single-use) — the normal shared
 *    "one wins" path. A token ML REFUSES is also marked expired in `tokenDuravel`,
 *    even when its own clock says it is valid, and the next call refreshes it. That
 *    refresh does not go through the guard: the guard wraps
 *    only the audit client's `fetch`, never `globalThis.fetch`.
 *  - **The bytes ML sent**, one file per request, written exclusively and never
 *    over an existing file; a failed write is REPORTED. A 401/403 (no
 *    "Faturamento" permission, no reputation metrics) is DATA: saved
 *    status-suffixed and explained in the report, never a reason to stop.
 *  - **Outside every checkout.** `--pasta` (as typed AND behind any junction) is
 *    checked BEFORE the service account or the token is read.
 *  - **Nothing printed carries a value** — no URL, query, token, body or buyer
 *    datum; the report is built by name.
 *
 * ## Exit codes
 *
 * `0` when the verdict was computed, nothing was blocked, no request went
 * unanswered and every file was saved (a body the client's schema REFUSED is
 * still `0` — it is saved and flagged, it is what the capture is for).
 * `1` otherwise: a refused argument, path, project or pedido, a conta that cannot
 * authenticate, a blocked request, a network failure or refused redirect, a
 * failed write, or a throw.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { getAdminFirestoreDoProjeto } from '../lib/firebase/admin';
import { agoraUsDe } from '../lib/marketplace/core/avisoDeps';
import { loadMercadoLivreContext } from '../lib/marketplace/core/mercadoLivre';
import {
  FS_DA_GRAVACAO,
  USO_CAPTURAR_AUDITORIA,
  bytesDeJson,
  carregarAlvoDaCaptura,
  criarApiDaCaptura,
  criarPastaExclusiva,
  criarSessaoDeCaptura,
  descreverErroCaptura,
  executarCapturaAuditoria,
  exigirCaminhosDaCaptura,
  gravarSemSobrescrever,
  manifestoDasRequisicoes,
  montarRelatorio,
  parseArgsCapturaAuditoria,
  type ResultadoDaGravacao,
  type VereditoDaCaptura,
} from '../lib/marketplace/devolucoes/capturaAuditoriaCli';

/** stdout — the value-free report, and nothing else. */
function log(message: string): void {
  // eslint-disable-next-line no-console -- CLI output
  console.log(message);
}

/** stderr — the refusals and the errors. */
function aviso(message: string): void {
  console.error(message);
}

function gravar(arquivo: string, bytes: Uint8Array): ResultadoDaGravacao {
  return gravarSemSobrescrever(arquivo, bytes, FS_DA_GRAVACAO);
}

async function main(): Promise<void> {
  const comando = parseArgsCapturaAuditoria(process.argv.slice(2));
  if (comando.kind === 'ajuda') {
    log(USO_CAPTURAR_AUDITORIA);
    return;
  }
  const args = comando.args;

  // Every path is guarded BEFORE a credential is read or a request leaves — as
  // typed AND at its real location. `existsSync` sees a worktree's `.git` FILE as
  // well as a clone's folder.
  const { destino } = exigirCaminhosDaCaptura(args, {
    existe: existsSync,
    realpath: (c: string) => realpathSync.native(c),
    tipo: (c: string) =>
      !existsSync(c) ? 'ausente' : statSync(c).isDirectory() ? 'diretorio' : 'outro',
  });

  // `--project` is REQUIRED and matched against the service account's own
  // project — a stray FIREBASE_PROJECT_ID cannot point this anywhere else.
  const db = getAdminFirestoreDoProjeto(args.projectId);
  const alvo = await carregarAlvoDaCaptura(db, args.integracaoId, args.pedidoId);

  // The token: the channel context's getter. ⚠️ It may REFRESH an expired token
  // and persist the rotated credential, and a token ML refuses is marked expired so
  // that the next call does the same (the only writes this run can cause) — over
  // the unguarded global `fetch`, on purpose: the guard is the audit client's.
  const ctx = await loadMercadoLivreContext(db, args.integracaoId);
  const channelCtx = await ctx.resolveChannelContext();

  criarPastaExclusiva(destino, FS_DA_GRAVACAO);
  const sessao = criarSessaoDeCaptura({
    fetchReal: (input, init) => globalThis.fetch(input, init),
    destino,
    gravar,
  });
  const api = criarApiDaCaptura({
    fetch: sessao.fetch,
    getAccessToken: channelCtx.getAccessToken,
    invalidateAccessToken: channelCtx.invalidateAccessToken,
  });

  let veredito: VereditoDaCaptura | null = null;
  try {
    veredito = await executarCapturaAuditoria({
      db,
      api,
      alvo,
      agoraUs: agoraUsDe({ nowMs: Date.now() }),
    });
  } finally {
    // Also when the run throws: every body already on disk is reported, and the
    // request log is written, before the error is described.
    const gravacaoDoVeredito =
      veredito === null ? null : gravar(join(destino, 'veredito.json'), bytesDeJson(veredito));
    const gravacaoDoManifesto = gravar(
      join(destino, 'requisicoes.json'),
      bytesDeJson(manifestoDasRequisicoes(sessao.registros)),
    );
    const saida = montarRelatorio({
      destino,
      registros: sessao.registros,
      bloqueios: sessao.bloqueios,
      falhasDeRede: sessao.falhasDeRede,
      veredito,
      gravacaoDoVeredito,
      gravacaoDoManifesto,
    });
    for (const linha of saida.linhas) log(linha);
    process.exitCode = saida.codigo;
  }
}

/**
 * ⚠️ The rejection must not reach Node's default handler, which `util.inspect`s
 * the error with every own enumerable property — how a raw ML body would reach
 * stderr (#1015). The describer is the tested half: a class, a code, our own
 * sentence — never a payload.
 */
await main().catch((err: unknown) => {
  for (const linha of descreverErroCaptura(err)) aviso(linha);
  process.exitCode = 1;
});
