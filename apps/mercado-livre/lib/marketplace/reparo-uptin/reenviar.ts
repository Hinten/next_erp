/**
 * The repair's stock RESEND (#2094) — kept apart from the link repair so a
 * failed send can be retried any number of times without repeating a single
 * destructive write.
 *
 * For each repaired anchor, through the EXISTING manual push
 * (`enviarEstoqueManualNaConta` — the `enviar-estoque` route's own path):
 *  1. re-verify each repaired family link against ML (`reverificarAnuncio`).
 *     Legacy left families at estado `am`, which the stock planner skips as
 *     `aguardando-migracao` and which `reenviarComErro` does not re-arm (it
 *     re-arms only `E`); the re-verification folds the members' real status;
 *  2. push the CURRENT ERP stock — the push recomputes every quantity from the
 *     estoque rows as they are now, and runs every guard the route runs
 *     (depósito, `/users/me` mode, pause, the 409 re-derive). Nothing is ever
 *     read FROM Mercado Livre into the ERP, and no old snapshot is replayed;
 *  3. read the provider's number back (`verificarEstoque.ts`).
 *
 * Its dry-run calls nothing: it lists the targets.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { MercadoLivreError } from '@delfrance/integrations-mercado-livre';

import {
  ReverificacaoFamiliaSemMembrosError,
  reverificarAnuncio,
} from '../anuncios/reverificarAnuncio';
import { isMercadoLivreError } from '../core/respond';
import { MANUAL_PUSH_MAX_PRODUTOS, ManualPushGuardError } from '../estoque/estoqueManual';
import {
  enviarEstoqueManualNaConta,
  type ContaParaEnvioManual,
} from '../estoque/estoqueManualConta';
import { ContaLimitadaError, descreverFalhaMl } from './evidenciaProvedor';
import type { Evidencia } from './jsonl';
import type { FamiliaPlanejada, Raw } from './tipos';
import { verificarEstoqueNoProvedor, type VerificacaoDoAnuncio } from './verificarEstoque';

export interface AlvoDeReenvio {
  integracaoId: string;
  /** The family anchor whose current stock is resent. */
  produtoId: string;
  familias: FamiliaPlanejada[];
}

export type ResultadoDoAlvo =
  | 'confirmado'
  | 'divergente-provedor'
  | 'nao-verificavel'
  | 'falhou'
  | 'reenviaria';

export interface DepsDoReenvio {
  db: Firestore;
  now: () => number;
  apply: boolean;
  evidencia: Evidencia;
  /** Throws `ManualPushGuardError` (paused) or an ML error when the conta cannot be used. */
  abrirConta: (integracaoId: string) => Promise<ContaParaEnvioManual>;
  enviar?: typeof enviarEstoqueManualNaConta;
  reverificar?: typeof reverificarAnuncio;
  esperar?: (ms: number) => Promise<void>;
  /** Pause before re-reading a mismatched quantity. */
  esperaMs?: number;
  /** `paiId` of each produto id; injectable for tests. Defaults to one batched Firestore read. */
  paiDe?: (db: Firestore, produtoIds: string[]) => Promise<Map<string, string | null>>;
}

/** The stored `paiId` of each produto (null for a root or a missing produto). */
export async function lerPaiDosProdutos(
  db: Firestore,
  produtoIds: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (produtoIds.length === 0) return out;
  const snaps = await db.getAll(...produtoIds.map((id) => produtoCollection.docRef(db, {}, id)));
  snaps.forEach((snap, i) => {
    const paiId = (snap.data() as Raw | undefined)?.paiId;
    out.set(produtoIds[i]!, typeof paiId === 'string' && paiId !== '' ? paiId : null);
  });
  return out;
}

/**
 * Which pushed anchor each listing result belongs to.
 *
 * ⚠️ A result does NOT always carry its anchor's id. `buildSendTasks` records
 * MEMBER-level skips (`sem-link`, `sem-item-id`, `membro-com-falha-estoque`,
 * …) under the variation CHILD's `produtoId`, while every sent task carries
 * the anchor's — so matching on the anchor alone silently dropped a skipped
 * member, and a family with one member sent and one skipped read `confirmado`
 * (and `--somente-falhas` never retried it). A result on an anchor maps
 * directly; any other is attributed through the child's stored `paiId`, in one
 * batched read. A result that still names no pushed anchor is returned
 * unattributed, for the caller to report rather than drop.
 */
export async function atribuirAosAlvos<T extends { produtoId: string }>(
  db: Firestore,
  lote: readonly AlvoDeReenvio[],
  resultados: readonly T[],
  paiDe: NonNullable<DepsDoReenvio['paiDe']>,
): Promise<{ porAlvo: Map<AlvoDeReenvio, T[]>; semAlvo: T[] }> {
  const porAncora = new Map(lote.map((a) => [a.produtoId, a]));
  const porAlvo = new Map<AlvoDeReenvio, T[]>(lote.map((a) => [a, []]));
  const pendentes = resultados.filter((r) => !porAncora.has(r.produtoId));
  const pais = await paiDe(db, [...new Set(pendentes.map((r) => r.produtoId))]);
  const semAlvo: T[] = [];
  for (const r of resultados) {
    const alvo = porAncora.get(r.produtoId) ?? porAncora.get(pais.get(r.produtoId) ?? '');
    if (alvo) porAlvo.get(alvo)!.push(r);
    else semAlvo.push(r);
  }
  return { porAlvo, semAlvo };
}

export type ResumoReenvio = Record<ResultadoDoAlvo, number>;

function validarFamilias(valor: unknown): FamiliaPlanejada[] {
  if (!Array.isArray(valor)) return [];
  return valor.filter(
    (f): f is FamiliaPlanejada =>
      f != null &&
      typeof (f as Raw).produtoId === 'string' &&
      typeof (f as Raw).linkDocId === 'string' &&
      typeof (f as Raw).familyId === 'string',
  );
}

function juntar(alvos: AlvoDeReenvio[]): AlvoDeReenvio[] {
  const porChave = new Map<string, AlvoDeReenvio>();
  for (const a of alvos) {
    const chave = `${a.integracaoId}|${a.produtoId}`;
    const atual = porChave.get(chave);
    if (!atual) {
      porChave.set(chave, { ...a, familias: [...a.familias] });
      continue;
    }
    for (const f of a.familias) {
      if (!atual.familias.some((g) => g.linkDocId === f.linkDocId)) atual.familias.push(f);
    }
  }
  return [...porChave.values()];
}

/** The anchors a `reparar --apply` evidence file actually repaired. */
export function alvosDoReparo(linhas: readonly Raw[]): AlvoDeReenvio[] {
  const alvos: AlvoDeReenvio[] = [];
  for (const l of linhas) {
    if (l.kind !== 'unidade' || l.resultado !== 'reparado') continue;
    if (typeof l.integracaoId !== 'string' || typeof l.ancora !== 'string') {
      throw new SyntaxError('Linha de reparo sem conta ou âncora.');
    }
    alvos.push({
      integracaoId: l.integracaoId,
      produtoId: l.ancora,
      familias: validarFamilias(l.familias),
    });
  }
  return juntar(alvos);
}

/** The targets of a previous `reenviar` that did not end `confirmado` — the retry set. */
export function alvosComFalha(linhas: readonly Raw[]): AlvoDeReenvio[] {
  const alvos: AlvoDeReenvio[] = [];
  for (const l of linhas) {
    if (l.kind !== 'alvo' || l.resultado === 'confirmado') continue;
    if (typeof l.integracaoId !== 'string' || typeof l.produtoId !== 'string') {
      throw new SyntaxError('Linha de reenvio sem conta ou produto.');
    }
    alvos.push({
      integracaoId: l.integracaoId,
      produtoId: l.produtoId,
      familias: validarFamilias(l.familias),
    });
  }
  return juntar(alvos);
}

/** One target's outcome from its listings' verifications — the worst one wins. */
export function resultadoDoAlvo(verificacoes: readonly VerificacaoDoAnuncio[]): ResultadoDoAlvo {
  if (verificacoes.length === 0) return 'falhou';
  if (verificacoes.some((v) => v.resultado === 'falhou' || v.resultado === 'nao-enviado')) {
    return 'falhou';
  }
  if (verificacoes.some((v) => v.resultado === 'divergente-provedor')) return 'divergente-provedor';
  if (verificacoes.some((v) => v.resultado === 'nao-verificavel')) return 'nao-verificavel';
  return 'confirmado';
}

export async function executarReenvio(
  deps: DepsDoReenvio,
  alvos: readonly AlvoDeReenvio[],
): Promise<ResumoReenvio> {
  const enviar = deps.enviar ?? enviarEstoqueManualNaConta;
  const reverificar = deps.reverificar ?? reverificarAnuncio;
  const esperar = deps.esperar ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const esperaMs = deps.esperaMs ?? 5_000;
  const paiDe = deps.paiDe ?? lerPaiDosProdutos;
  const resumo: ResumoReenvio = {
    confirmado: 0,
    'divergente-provedor': 0,
    'nao-verificavel': 0,
    falhou: 0,
    reenviaria: 0,
  };
  const registrados = new Set<AlvoDeReenvio>();
  const registrar = (
    alvo: AlvoDeReenvio,
    resultado: ResultadoDoAlvo,
    extra: Record<string, unknown> = {},
  ): void => {
    registrados.add(alvo);
    resumo[resultado] += 1;
    deps.evidencia.escrever({
      kind: 'alvo',
      integracaoId: alvo.integracaoId,
      produtoId: alvo.produtoId,
      familias: alvo.familias,
      resultado,
      ...extra,
    });
  };

  const porConta = new Map<string, AlvoDeReenvio[]>();
  for (const a of alvos) porConta.set(a.integracaoId, [...(porConta.get(a.integracaoId) ?? []), a]);

  for (const [integracaoId, lista] of porConta) {
    if (!deps.apply) {
      for (const alvo of lista) registrar(alvo, 'reenviaria');
      continue;
    }
    let conta: ContaParaEnvioManual;
    try {
      conta = await deps.abrirConta(integracaoId);
    } catch (err) {
      if (!(err instanceof ManualPushGuardError || isMercadoLivreError(err))) throw err;
      const motivo = err instanceof ManualPushGuardError ? err.code : 'conta-indisponivel';
      for (const alvo of lista) registrar(alvo, 'falhou', { motivo, erro: err.message });
      continue;
    }

    try {
      // (1) re-arm the repaired families.
      for (const alvo of lista) {
        for (const f of alvo.familias) {
          try {
            const r = await reverificar(
              deps.db,
              integracaoId,
              { produtoId: f.produtoId, linkDocId: f.linkDocId, itemId: f.familyId },
              conta.api,
              deps.now(),
            );
            deps.evidencia.escrever({
              kind: 'reverificacao',
              integracaoId,
              produtoId: f.produtoId,
              linkDocId: f.linkDocId,
              estado: r.estado,
              status: r.status,
              enviavel: r.enviavel,
            });
          } catch (err) {
            if (err instanceof ReverificacaoFamiliaSemMembrosError) {
              deps.evidencia.escrever({
                kind: 'reverificacao',
                integracaoId,
                produtoId: f.produtoId,
                linkDocId: f.linkDocId,
                erro: err.message,
              });
              continue;
            }
            if (!(err instanceof MercadoLivreError)) throw err;
            deps.evidencia.escrever({
              kind: 'reverificacao',
              integracaoId,
              produtoId: f.produtoId,
              linkDocId: f.linkDocId,
              erro: descreverFalhaMl(err, integracaoId),
            });
          }
        }
      }

      // (2) + (3) push current stock, 50 anchors at a time, and read it back.
      for (let i = 0; i < lista.length; i += MANUAL_PUSH_MAX_PRODUTOS) {
        const lote = lista.slice(i, i + MANUAL_PUSH_MAX_PRODUTOS);
        let resposta;
        try {
          resposta = await enviar(
            deps.db,
            conta,
            { produtoIds: lote.map((a) => a.produtoId), reenviarComErro: true },
            deps.now(),
          );
        } catch (err) {
          if (!(err instanceof ManualPushGuardError || isMercadoLivreError(err))) throw err;
          const motivo = err instanceof ManualPushGuardError ? err.code : 'falha-no-envio';
          for (const alvo of lote) registrar(alvo, 'falhou', { motivo, erro: err.message });
          continue;
        }
        const verificacoes = await verificarEstoqueNoProvedor({
          api: conta.api,
          integracaoId,
          listings: resposta.listings,
          esperar,
          esperaMs,
        });
        const { porAlvo, semAlvo } = await atribuirAosAlvos(deps.db, lote, verificacoes, paiDe);
        for (const v of semAlvo) {
          deps.evidencia.escrever({ kind: 'anuncio-sem-alvo', integracaoId, ...v });
        }
        for (const alvo of lote) {
          const doAlvo = porAlvo.get(alvo) ?? [];
          const semEnvio = resposta.produtosSemEnvio.find((p) => p.produtoId === alvo.produtoId);
          registrar(alvo, semEnvio ? 'falhou' : resultadoDoAlvo(doAlvo), {
            ...(semEnvio ? { motivo: semEnvio.motivo, erro: semEnvio.mensagem } : {}),
            anuncios: doAlvo,
          });
        }
      }
    } catch (err) {
      if (!(err instanceof ContaLimitadaError)) throw err;
      // ML rate-limited the conta mid-run: everything not yet recorded is a
      // retry, never a success — recorded as such, or `--somente-falhas`
      // (which reads only `alvo` lines) could never pick it up.
      deps.evidencia.escrever({ kind: 'conta-limitada', integracaoId });
      for (const alvo of lista) {
        if (!registrados.has(alvo)) registrar(alvo, 'falhou', { motivo: 'conta-limitada' });
      }
    }
  }
  return resumo;
}
