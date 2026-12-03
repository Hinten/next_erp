/**
 * The daily reconcile's PRICE END (master plan step 13, PR 13-f1): per priced conta, in the run's
 * `contas` order, right after the conta's stock end unit in the SAME slice (`despachoReconcile.ts`:
 * the two never split), its `ultimoReconcilePreco` and the price avisos the run can decide.
 * Next-free, `db` a parameter.
 *
 * ## Which conta
 *
 *  - not priced by this run (no root of this run) ⇒ nothing;
 *  - GONE (or no longer a Loja Integrada conta, read uncached: `contasPrecoReconcile.ts`) ⇒
 *    nothing written — no root write, no aviso; the expiry sweep's orphan pass closes its rows;
 *  - otherwise `ultimoReconcilePreco = { execucaoId, iniciadoEmMs: the run's start, concluidoEmMs:
 *    now, tabelas: the tabelas the RUN fixed (never the conta's current ones), contadores: the
 *    conta's price counters }`, and the store read's cursor cleared — on the conta's root, in the
 *    slice's batch under the root's own read (tier 1).
 *
 * ## The avisos — only under `on`, live for the conta, available, and with no contained fault
 *
 * Written only when the price valve is EXACTLY `on` and live for the conta
 * (`valvulaLigadaParaContaLi`), the conta is still the one the run priced
 * (`indisponibilidadePrecoLi` is `null`: not inactive, tabelas unchanged) and its price arm had no
 * contained fault (`armaFalhou` 0: a partial snapshot never raises or resolves anything). Each is
 * clocked by the RUN's start (`relogioDoEnvioDeEstoqueUs`, the app's one conversion), so an older
 * run can neither reopen nor close a newer one's row. A count above 0 RAISES (a repeat replaces
 * `params`); 0 RESOLVES, only an OPEN row (one read, a write only on a real open → resolved
 * transition, never a seeded resolved row). A row the run cannot decide is left untouched.
 *
 * | Aviso | Count | Params | Decidable when |
 * | --- | --- | --- | --- |
 * | `lojaIntegradaPrecoSemErp` | `retidos` | `loja`, `produtos`, `ilegiveis`, `semPai`, `amostra` | the parents phase finished the conta (`paisConcluido`) |
 * | `lojaIntegradaPrecoNaoBaixado` | `naoBaixados` | `loja`, `produtos`, `baixadosNoErp`, `amostra` | the parents phase AND the by-id store read both finished (`paisConcluido`, `leituraCompleta`, `faseLiPreco.ts`) |
 * | `lojaIntegradaPrecoParado`, `divergencia-em-massa` (PR 13-f3) | `candidatosNoPortao` when the mass gate tripped (`bloqueadoDivergencia`), else 0 | `loja`, `motivo`, `produtos`, `amostra` | a finished read, the queue phase started for the conta (`filaIniciada`, `filaPrecoReconcile.ts`), and no drain skipped it (`drenagem` 0) |
 * | `lojaIntegradaPrecoParado`, `nao-converge` (PR 13-f3) | `naoConverge` | `loja`, `motivo`, `produtos`, `amostra` | the same |
 *
 * The two `lojaIntegradaPrecoParado` rows are one per (conta, motivo): the key's entity and
 * `params.motivo` are the motivo. On a drain night (a bulk price drain under way, valve exactly
 * `on`) the queue phase decides the drain BEFORE its gate for every conta but the run's requested
 * one and, since PR 13-f4, one re-pointed since its previous end (`filaPrecoReconcile.ts`, step
 * 4). So a DRAINED conta ends with `drenagem` 1 and no gate weighed, and both its rows stay
 * untouched: a bootstrap's drain never raises nor reopens a divergence of a drained conta. An
 * exempt conta is weighed (`drenagem` 0) and decides both rows here like any night. The run's
 * requested conta, which the gate never weighs, resolves an open divergence row.
 *
 * A store read that did not finish — the read switch off, the conta parked or refused, a second
 * lone id refused, a full root, the 429 limit, the queue's last attempt, no reader bound — leaves
 * its row untouched: a partial read never raises or resolves the refused-lowering aviso. Nor does
 * a read over targets the parents phase never completed (no `paisConcluido`): the store read never
 * starts for such a conta, and this end does not trust a finished read without it either.
 *
 * Not live for the conta ⇒ no aviso read or written: ONE INFO line per decidable non-zero row
 * instead — its count, its sample (ids only) and why the conta is unavailable, if it is — which is
 * what a dry-run review reads.
 *
 * Every line carries ids and counts only. ⚠️ Never name the Admin SDK's multi-document
 * read-and-write call here (`estrutura.test.ts`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { avisoCollection } from '@delfrance/data/admin/collections';
import { type PlanoAviso, escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
import {
  CANAL_AVISO,
  MOTIVO_AMOSTRA_PRECO_LI,
  MOTIVO_PRECO_PARADO_LI,
  type MotivoPrecoParadoLi,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  chaveDeAviso,
} from '@delfrance/schemas';

import { agoraUsDe, relogioDoEnvioDeEstoqueUs } from '../../avisos/avisos';
import { type ValvulaLi, valvulaLigadaParaContaLi } from '../../core/valvulas';
import {
  type ContaPrecoRevistaLi,
  indisponibilidadePrecoLi,
  reverContasPrecoLi,
} from './contasPrecoReconcile';
import { CONTADOR_LEITURA_PRECO_LI } from './candidatosPrecoReconcile';
import type { EstadoContaPrecoLi } from './estadoPrecoReconcile';
import { CONTADOR_FILA_PRECO_LI } from './filaPrecoReconcile';
import { MOTIVO_RESOLUCAO_RECONCILE_LI } from './fimReconcile';
import { CONTADOR_ARMA_FALHOU_LI } from './paginaErpReconcile';
import { CONTADOR_PAIS_CONCLUIDO_LI } from './paisPrecoReconcile';

const TAG = '[loja-integrada/preco] reconcile';

/** What the price end needs of the slice's deps. */
export interface DepsFimPrecoReconcileLi {
  readonly agoraMs: () => number;
  /** A tier-0 `FieldValue.increment`, for the aviso writer's `ocorrencias`. */
  readonly increment: (by: number) => unknown;
  readonly logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
    error(msg: string, meta?: Record<string, unknown>): void;
  };
}

/** What one slice hands its price end. */
export interface ArgsFimPrecoReconcileLi {
  readonly db: Firestore;
  readonly deps: DepsFimPrecoReconcileLi;
  readonly execucaoId: string;
  /** MS. When the run began: the avisos' clock and `ultimoReconcilePreco.iniciadoEmMs`. */
  readonly runIniciadoEmMs: number;
  readonly contas: readonly string[];
  /** The PRICE valve. */
  readonly valvula: ValvulaLi;
  /**
   * The price states of the slice (loaded once per slice by the caller): a conta absent from it is
   * not priced by this run.
   */
  readonly estadoDe: (idx: number) => Promise<EstadoContaPrecoLi | null>;
}

/** One row the price end decides for a conta. */
export interface CasoDoFimPrecoLi {
  readonly tipo:
    | typeof TIPO_AVISO.lojaIntegradaPrecoSemErp
    | typeof TIPO_AVISO.lojaIntegradaPrecoNaoBaixado
    | typeof TIPO_AVISO.lojaIntegradaPrecoParado;
  /** A `lojaIntegradaPrecoParado` row's motivo: its key's entity and `params.motivo`. */
  readonly motivo?: MotivoPrecoParadoLi;
  readonly produtos: number;
  readonly params: Readonly<Record<string, number>>;
  readonly amostra: string[];
}

/** The rows a conta's counters can decide (module header's table). Pure. */
export function casosDoFimPrecoLi(estado: EstadoContaPrecoLi): readonly CasoDoFimPrecoLi[] {
  const casos: CasoDoFimPrecoLi[] = [];
  const paisConcluido = estado.contador(CONTADOR_PAIS_CONCLUIDO_LI) > 0;
  if (paisConcluido) {
    casos.push({
      tipo: TIPO_AVISO.lojaIntegradaPrecoSemErp,
      produtos: estado.contador('retidos'),
      params: {
        ilegiveis: estado.contador('retidosIlegiveis'),
        semPai: estado.contador('retidosSemPai'),
      },
      amostra: estado.amostra(MOTIVO_AMOSTRA_PRECO_LI.retido),
    });
  }
  // The refused lowerings compare the store with the parents phase's targets: both must be whole.
  const leituraCompleta = estado.contador(CONTADOR_LEITURA_PRECO_LI.leituraCompleta) > 0;
  if (paisConcluido && leituraCompleta) {
    casos.push({
      tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado,
      produtos: estado.contador(CONTADOR_LEITURA_PRECO_LI.naoBaixados),
      params: { baixadosNoErp: estado.contador(CONTADOR_LEITURA_PRECO_LI.baixadosNoErp) },
      amostra: estado.amostra(MOTIVO_AMOSTRA_PRECO_LI.naoBaixado),
    });
  }
  // Parado: the queue phase decided the conta whole — no drain skipped it (module header).
  const F = CONTADOR_FILA_PRECO_LI;
  if (
    paisConcluido &&
    leituraCompleta &&
    estado.contador(F.filaIniciada) > 0 &&
    estado.contador(F.drenagem) === 0
  ) {
    casos.push({
      tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
      motivo: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
      produtos:
        estado.contador(F.bloqueadoDivergencia) > 0 ? estado.contador(F.candidatosNoPortao) : 0,
      params: {},
      amostra: estado.amostra(MOTIVO_AMOSTRA_PRECO_LI.divergenciaEmMassa),
    });
    casos.push({
      tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
      motivo: MOTIVO_PRECO_PARADO_LI.naoConverge,
      produtos: estado.contador(F.naoConverge),
      params: {},
      amostra: estado.amostra(MOTIVO_AMOSTRA_PRECO_LI.naoConverge),
    });
  }
  return casos;
}

/** The price end of ONE slice (module header). */
export class FimPrecoReconcileLi {
  private readonly args: ArgsFimPrecoReconcileLi;
  private revistas: Map<string, ContaPrecoRevistaLi> | null = null;

  constructor(args: ArgsFimPrecoReconcileLi) {
    this.args = args;
  }

  /** ONE conta's price end (module header). */
  async unidade(idx: number): Promise<void> {
    const { db, deps, execucaoId } = this.args;
    const contaId = this.args.contas[idx];
    if (contaId === undefined)
      throw new TypeError('fim de preço do reconcile: conta fora da lista');
    const estado = await this.args.estadoDe(idx);
    if (estado === null) return;
    this.revistas ??= await reverContasPrecoLi(db, this.args.contas);
    const revista = this.revistas.get(contaId);
    if (revista === undefined || !revista.existe) {
      deps.logger.info(`${TAG} conta ausente no fim — nada gravado para ela`, {
        execucaoId,
        contaId,
      });
      return;
    }

    const indisponivel = indisponibilidadePrecoLi(revista, estado.conta.tabelas);
    const casos = casosDoFimPrecoLi(estado);
    const ligada =
      indisponivel === null &&
      estado.contador(CONTADOR_ARMA_FALHOU_LI) === 0 &&
      valvulaLigadaParaContaLi(this.args.valvula, contaId);
    if (ligada) {
      for (const caso of casos) await this.aviso(contaId, revista.nome, caso);
    } else {
      for (const caso of casos) {
        if (caso.produtos === 0) continue;
        deps.logger.info(`${TAG} achado de preço da conta (sem aviso)`, {
          execucaoId,
          contaId,
          tipo: caso.tipo,
          ...(caso.motivo === undefined ? {} : { motivo: caso.motivo }),
          produtos: caso.produtos,
          ...caso.params,
          amostra: caso.amostra,
          indisponivel,
        });
      }
    }

    estado.encerrar({
      execucaoId,
      iniciadoEmMs: this.args.runIniciadoEmMs,
      concluidoEmMs: deps.agoraMs(),
      tabelas: estado.conta.tabelas,
      contadores: { ...estado.raiz.execucaoPreco.contadores },
    });
  }

  /** One row: raised on a count, resolved (when open) on none. */
  private async aviso(contaId: string, nome: string, caso: CasoDoFimPrecoLi): Promise<void> {
    const { db, deps } = this.args;
    const amostra = caso.amostra.join(', ');
    const base: Omit<PlanoAviso, 'relogioEvento'> = {
      tipo: caso.tipo,
      conta: contaId,
      ...(caso.motivo === undefined ? {} : { entidade: caso.motivo, motivo: caso.motivo }),
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: nome, ...(caso.motivo === undefined ? {} : { motivo: caso.motivo }) },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build(contaId), campo: null },
    };
    const relogioEvento = relogioDoEnvioDeEstoqueUs(this.args.runIniciadoEmMs);
    const agoraUs = agoraUsDe({ nowMs: deps.agoraMs() });
    if (caso.produtos > 0) {
      await escreverAviso(
        db,
        {
          ...base,
          params: {
            ...base.params,
            produtos: caso.produtos,
            ...caso.params,
            ...(amostra === '' ? {} : { amostra }),
          },
          relogioEvento,
        },
        { increment: deps.increment, agoraUs, logger: deps.logger },
      );
      return;
    }
    // Resolve only an OPEN row: one read, never a seeded resolved row (module header).
    const chave = chaveDeAviso(base);
    const snap = await avisoCollection.docRef(db, {}, chave).get();
    const dados: Readonly<Record<string, unknown>> | undefined = snap.exists
      ? snap.data()
      : undefined;
    if (dados === undefined || (Object.hasOwn(dados, 'resolvidoEm') && dados.resolvidoEm != null)) {
      return;
    }
    await resolverAviso(
      db,
      chave,
      MOTIVO_RESOLUCAO_RECONCILE_LI,
      { agoraUs },
      { ...base, relogioEvento },
    );
  }
}
