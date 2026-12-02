/**
 * The repair's WRITE (#2094) — one Firestore transaction per unit, under live
 * traffic: stock sync, the link triggers, the `items` webhook, publish and the
 * operators all keep writing while it runs.
 *
 * Root `CLAUDE.md` rule 7, class **B** — the decision is made OUTSIDE (the
 * reviewed census plan), so the guard is named and explicit:
 *
 *  1. the unit's local evidence is re-read INSIDE the transaction, through the
 *     same assembler the census used (`lerEvidenciaLocal`), and re-planned;
 *  2. it is written only when the re-plan is still `reparar` AND its identity
 *     signature (`assinaturaDoPlano`) equals the one the operator reviewed —
 *     anything a concurrent writer changed about WHAT would be created or
 *     deleted (an operator removed a link, publish linked a member, a family
 *     moved) makes it `divergente`, written nowhere, for a re-census;
 *  3. every document it CREATES is read in the transaction first, so a doc that
 *     appears concurrently aborts the attempt instead of being overwritten
 *     (and `create` refuses one that slipped in anyway);
 *  4. provider data is written only into documents this transaction creates —
 *     an existing link never takes a status read outside the window.
 *
 * ML is read BEFORE the transaction and never inside it (no network in the
 * window). The pre-images of what it deletes are fsynced from inside the
 * callback, before any write is queued.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ZodError } from 'zod';
import {
  migracaoUptinMercadoLivreCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import { isAlreadyExists } from '@delfrance/data/admin';

import { adicionarContaSeViva } from '../anuncios/integracoesComProduto';
import { isMercadoLivreError } from '../core/respond';
import { ManualPushGuardError } from '../estoque/estoqueManual';
import { lerEvidenciaLocal, leitorDaTransacao, leitorDoBanco } from './evidenciaLocal';
import { ContaLimitadaError, lerEvidenciaProvedor, type ProvedorApi } from './evidenciaProvedor';
import { refDoCaminho } from './caminhos';
import { planejarReparoUptin } from './planejar';
import { codificar, type RegistroDePreImagens } from './preImagem';
import type { Evidencia } from './jsonl';
import type { DocLido, OpReparo, PlanoReparo, UnidadeUptin } from './tipos';

/** A unit the census planned `reparar`, with the signature the operator reviewed. */
export interface UnidadePlanejada {
  unidade: UnidadeUptin;
  assinatura: string;
  contaCompartilhaVendedor: boolean;
}

export interface ContaAberta {
  api: ProvedorApi;
}

export interface DepsDoReparo {
  db: Firestore;
  now: () => number;
  apply: boolean;
  evidencia: Evidencia;
  preImagens: RegistroDePreImagens;
  /** Open a conta for ML reads; throws when it cannot be used (paused, no token). */
  abrirConta: (integracaoId: string) => Promise<ContaAberta>;
  lerProvedor?: typeof lerEvidenciaProvedor;
  /** The post-commit tier-1 anchor heal; injectable for tests. */
  adicionarConta?: (db: Firestore, produtoId: string, integracaoId: string) => Promise<boolean>;
}

export interface ResumoReparo {
  reparados: number;
  reparaveis: number;
  divergentes: number;
  falhas: number;
  naoTentados: number;
}

/** The unit's key in the evidence files. */
export function chaveDaUnidade(unidade: UnidadeUptin): string {
  return `${unidade.integracaoId}|${unidade.itemId}`;
}

function parsear(op: Extract<OpReparo, { op: 'criar' }>): Record<string, unknown> {
  switch (op.colecao) {
    case 'familia':
      return produtoMercadoLivreLinkCollection.parse(op.data) as Record<string, unknown>;
    case 'membro':
      return variacaoMercadoLivreLinkCollection.parse(op.data) as Record<string, unknown>;
    case 'recibo':
      return migracaoUptinMercadoLivreCollection.parse(op.data) as Record<string, unknown>;
  }
}

/** The ops of a plan as an evidence line carries them (typed-encoded). */
export function opsParaEvidencia(ops: readonly OpReparo[]): unknown[] {
  return ops.map((op) =>
    op.op === 'criar'
      ? { op: op.op, colecao: op.colecao, path: op.path, data: codificar(op.data) }
      : op.op === 'atualizar'
        ? { op: op.op, path: op.path, campos: codificar(op.campos) }
        : op,
  );
}

type Desfecho =
  | { escrito: true; plano: PlanoReparo }
  | { escrito: false; plano: PlanoReparo; ocupados?: string[] };

/** Re-plan and, when the reviewed plan still holds, write one unit atomically. */
async function aplicarUnidade(
  deps: DepsDoReparo,
  planejada: UnidadePlanejada,
  provedor: Awaited<ReturnType<typeof lerEvidenciaProvedor>>,
): Promise<Desfecho> {
  const { db } = deps;
  const { unidade } = planejada;
  const now = deps.now();
  let tentativa = 0;
  return db.runTransaction(async (tx): Promise<Desfecho> => {
    tentativa += 1;
    const leitor = leitorDaTransacao(tx);
    const local = await lerEvidenciaLocal(db, leitor, unidade, provedor);
    const plano = planejarReparoUptin({
      unidade,
      local,
      provedor,
      contaCompartilhaVendedor: planejada.contaCompartilhaVendedor,
      now,
    });
    if (plano.resultado !== 'reparar' || plano.assinatura !== planejada.assinatura) {
      return { escrito: false, plano };
    }
    const criados = plano.ops.filter((op) => op.op === 'criar');
    const ocupados = (await leitor.documentos(criados.map((op) => refDoCaminho(db, op.path))))
      .filter((snap) => snap.exists)
      .map((snap) => snap.ref.path);
    if (ocupados.length > 0) return { escrito: false, plano, ocupados };

    const excluidos = new Set(plano.ops.filter((op) => op.op === 'excluir').map((op) => op.path));
    const preImagens: DocLido[] = [local.fonte, ...local.variacoesDeOrigem].filter(
      (doc): doc is DocLido => doc != null && excluidos.has(doc.path),
    );
    deps.preImagens.intencao(chaveDaUnidade(unidade), tentativa, preImagens);

    for (const op of plano.ops) {
      const ref = refDoCaminho(db, op.path);
      if (op.op === 'criar') tx.create(ref, parsear(op));
      else if (op.op === 'atualizar') tx.update(ref, op.campos);
      else tx.delete(ref);
    }
    return { escrito: true, plano };
  });
}

/**
 * Apply the reviewed census plan. Units run one at a time, conta by conta —
 * serial, so two units that share a destination family can never interleave.
 */
export async function executarReparo(
  deps: DepsDoReparo,
  unidades: readonly UnidadePlanejada[],
): Promise<ResumoReparo> {
  const lerProvedor = deps.lerProvedor ?? lerEvidenciaProvedor;
  const adicionarConta = deps.adicionarConta ?? adicionarContaSeViva;
  const resumo: ResumoReparo = {
    reparados: 0,
    reparaveis: 0,
    divergentes: 0,
    falhas: 0,
    naoTentados: 0,
  };
  const porConta = new Map<string, UnidadePlanejada[]>();
  for (const u of unidades) {
    const lista = porConta.get(u.unidade.integracaoId) ?? [];
    lista.push(u);
    porConta.set(u.unidade.integracaoId, lista);
  }

  for (const [integracaoId, lista] of porConta) {
    let api: ProvedorApi;
    try {
      ({ api } = await deps.abrirConta(integracaoId));
    } catch (err) {
      if (!(err instanceof ManualPushGuardError || isMercadoLivreError(err))) throw err;
      for (const { unidade } of lista) {
        resumo.naoTentados += 1;
        deps.evidencia.escrever({
          kind: 'unidade',
          integracaoId,
          itemId: unidade.itemId,
          fontePath: unidade.fontePath,
          resultado: 'nao-tentado',
          motivo: err instanceof ManualPushGuardError ? err.code : 'conta-indisponivel',
          erro: `${err.name}: ${err.message}`,
        });
      }
      continue;
    }
    let limitada = false;
    for (const planejada of lista) {
      const { unidade } = planejada;
      const base = {
        kind: 'unidade',
        integracaoId,
        itemId: unidade.itemId,
        fontePath: unidade.fontePath,
      };
      if (limitada) {
        resumo.naoTentados += 1;
        deps.evidencia.escrever({ ...base, resultado: 'nao-tentado', motivo: 'conta-limitada' });
        continue;
      }
      let provedor;
      try {
        provedor = await lerProvedor(api, integracaoId, unidade.itemId);
      } catch (err) {
        if (!(err instanceof ContaLimitadaError)) throw err;
        limitada = true;
        resumo.naoTentados += 1;
        deps.evidencia.escrever({ ...base, resultado: 'nao-tentado', motivo: 'conta-limitada' });
        continue;
      }

      if (!deps.apply) {
        const local = await lerEvidenciaLocal(deps.db, leitorDoBanco(deps.db), unidade, provedor);
        const plano = planejarReparoUptin({
          unidade,
          local,
          provedor,
          contaCompartilhaVendedor: planejada.contaCompartilhaVendedor,
          now: deps.now(),
        });
        const confere = plano.resultado === 'reparar' && plano.assinatura === planejada.assinatura;
        if (confere) resumo.reparaveis += 1;
        else resumo.divergentes += 1;
        deps.evidencia.escrever({
          ...base,
          resultado: confere ? 'reparavel' : 'divergente',
          motivo: plano.motivo,
          planoAtual: plano.resultado,
          detalhe: plano.detalhe ?? null,
          ops: opsParaEvidencia(plano.ops),
        });
        continue;
      }

      let desfecho: Desfecho;
      try {
        desfecho = await aplicarUnidade(deps, planejada, provedor);
      } catch (err) {
        if (!(isAlreadyExists(err) || err instanceof ZodError)) throw err;
        resumo.falhas += 1;
        deps.evidencia.escrever({
          ...base,
          resultado: 'falhou',
          motivo: isAlreadyExists(err) ? 'conflito-na-escrita' : 'dados-invalidos',
          erro: err instanceof ZodError ? err.issues.slice(0, 5) : String(err),
        });
        continue;
      }
      if (!desfecho.escrito) {
        resumo.divergentes += 1;
        deps.evidencia.escrever({
          ...base,
          resultado: 'divergente',
          motivo: desfecho.ocupados ? 'documento-criado-concorrentemente' : desfecho.plano.motivo,
          planoAtual: desfecho.plano.resultado,
          detalhe: desfecho.ocupados
            ? { paths: desfecho.ocupados }
            : (desfecho.plano.detalhe ?? null),
        });
        continue;
      }

      const { plano } = desfecho;
      deps.preImagens.confirmar(chaveDaUnidade(unidade));
      resumo.reparados += 1;
      deps.evidencia.escrever({
        ...base,
        resultado: 'reparado',
        assinatura: plano.assinatura,
        ancora: plano.ancora,
        familias: plano.familias,
        membros: plano.membros,
        ops: opsParaEvidencia(plano.ops),
      });
      // The link triggers maintain `integracoesComProduto` on their own; this is
      // the tier-1 heal for imported drift and trigger lag, re-checked in a
      // transaction against the produto's live parent links — so the resend that
      // follows is not refused as `conta-fora-do-produto`.
      const listada = await adicionarConta(deps.db, plano.ancora!, integracaoId);
      deps.evidencia.escrever({
        kind: 'ancora',
        integracaoId,
        produtoId: plano.ancora,
        // true: the conta is in the produto's array now (it may already have
        // been); false: no live parent link of the conta was left to justify it.
        contaListada: listada,
      });
    }
  }
  return resumo;
}
