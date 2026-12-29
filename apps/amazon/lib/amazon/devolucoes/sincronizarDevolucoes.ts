/**
 * The daily run that brings the RETURN LABEL's codes into the ERP: per active conta, ask
 * Amazon for its seller-fulfilled returns report, wait for it, read it, and save each
 * order's codes (`codigosDevolucao.ts`).
 *
 * ## Stateless, and it heals itself
 *
 * Each run asks for the last {@link JANELA_DEVOLUCOES_DIAS} days, almost the longest
 * window a report covers. A day that failed, a report that did not finish in time or an
 * order imported after its return are all covered by the next run, so there is no cursor,
 * no lease and no retry here. The first run is also the backfill.
 *
 * It waits for the report inline: one or two reads of a small file a day do not earn a
 * queue. The contas run TOGETHER under the one budget {@link ORCAMENTO_DEVOLUCOES_MS}: one
 * after the other, a report that never finishes would leave the next conta no time, every day.
 *
 * ## Failures
 *
 * One order's failure does not stop the conta's other orders, nor one conta's the others.
 * Every conta writes ONE line, an ERROR one naming the failure's class when something
 * unexpected happened, and the first such failure is rethrown at the end (root rule 6).
 *
 * The read switch (`AMAZON_CHAMADAS`) gates it, with zero Firestore reads. No write
 * valve: `createReport` asks for a report and changes nothing at Amazon.
 *
 * ⚠️ The report holds product names, values and the buyer's reason. Only the order id and
 * the two codes leave the parser, and no line logs any of the three: counts, the conta
 * and closed tokens only.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  AmazonDocumentoFeedError,
  STATUS_RELATORIO_AMAZON,
  baixarTextoRelatorioAmazon,
  lerDocumentoRelatorioAmazon,
  lerRelatorioAmazon,
  lerRelatorioDevolucoesAmazon,
} from '@delfrance/integrations-amazon-sp-api';

import { listarContasAmazon } from '../core/contas';
import { type ContextoAmazon, type ContextoAmazonDeps, loadAmazonContext } from '../core/contexto';
import { solicitarRelatorioDevolucoesAmazon } from '../core/escrita';
import { type SeveridadeAmazon, registrarEventoAmazon } from '../core/log';
import { executarComRenovacaoUnica } from '../core/renovacaoUnica';
import {
  CHAMADAS_ENV_AMAZON,
  lerChaveDeChamadasAmazon,
  registrarChamadaBloqueadaAmazon,
} from '../core/valvulas';
import {
  FALHA_LEITURA_AMAZON,
  type FalhaLeituraAmazon,
  classificarFalhaDeLeituraAmazon,
} from '../pedidos/falhaLeituraAmazon';
import {
  type DepsCodigosDevolucaoAmazon,
  type DesfechoCodigosAmazon,
  agruparDevolucoesAmazon,
  salvarCodigosDevolucaoAmazon,
} from './codigosDevolucao';

/** The flow the run's lines carry (`jsonPayload.fluxo`). */
export const FLUXO_DEVOLUCOES_AMAZON = 'devolucoes';

const DIA_MS = 24 * 60 * 60 * 1000;

/** One day under the report's 60, so no clock skew can push the window past it. */
export const JANELA_DEVOLUCOES_DIAS = 59;

/** The window ends here before now: an end in the future is refused. */
const FOLGA_DO_FIM_MS = 2 * 60_000;

/** Between two reads of a report's status (`getReport` allows two a second). */
export const INTERVALO_STATUS_MS = 15_000;

/** After this no status is awaited, whatever conta is running. */
export const ORCAMENTO_DEVOLUCOES_MS = 8 * 60_000;

/** The schedule's timeout: the wait, plus room for the download and the writes. */
export const TEMPO_LIMITE_DEVOLUCOES_S = 9 * 60;

/** Why a conta's report was not read. */
export type MotivoDevolucoesAmazon =
  | Exclude<FalhaLeituraAmazon, 'relancar'>
  /** Still queued or running when the budget ended. */
  | 'relatorio-nao-concluido'
  /** `FATAL`, a status Amazon does not document, or `DONE` with no document. */
  | 'relatorio-falhou'
  /** The order id or the tracking column is not in the file: the format changed. */
  | 'relatorio-ilegivel'
  | 'download';

export type ResultadoDevolucoesContaAmazon =
  | {
      readonly tipo: 'lida';
      readonly linhas: number;
      readonly linhasIgnoradas: number;
      readonly desfechos: Readonly<Record<DesfechoCodigosAmazon, number>>;
      /** What each order that could not be saved failed with. */
      readonly falhas: readonly unknown[];
    }
  /** `CANCELLED`: also Amazon's answer for "no return in the window". */
  | { readonly tipo: 'sem-dados' }
  | { readonly tipo: 'nao-lida'; readonly motivo: MotivoDevolucoesAmazon };

export interface DepsDevolucoesAmazon
  extends Omit<ContextoAmazonDeps, 'registro'>, DepsCodigosDevolucaoAmazon {
  readonly esperar: (ms: number) => Promise<void>;
}

/** The report's text, or how the conta ended without one. */
async function obterRelatorio(
  contexto: ContextoAmazon,
  deps: DepsDevolucoesAmazon,
  limiteMs: number,
): Promise<string | ResultadoDevolucoesContaAmazon> {
  const agora = deps.agora();
  const { dados: criado } = await solicitarRelatorioDevolucoesAmazon(
    { contexto, deps, registro: { fluxo: FLUXO_DEVOLUCOES_AMAZON } },
    {
      desde: new Date(agora - JANELA_DEVOLUCOES_DIAS * DIA_MS).toISOString(),
      ate: new Date(agora - FOLGA_DO_FIM_MS).toISOString(),
    },
  );

  let documentoId: string;
  for (;;) {
    if (deps.agora() + INTERVALO_STATUS_MS > limiteMs) {
      return { tipo: 'nao-lida', motivo: 'relatorio-nao-concluido' };
    }
    await deps.esperar(INTERVALO_STATUS_MS);
    const { dados } = await executarComRenovacaoUnica(contexto, () =>
      lerRelatorioAmazon(contexto.cliente, criado.reportId),
    );
    const status = dados.processingStatus;
    if (status === STATUS_RELATORIO_AMAZON.naFila) continue;
    if (status === STATUS_RELATORIO_AMAZON.emAndamento) continue;
    if (status === STATUS_RELATORIO_AMAZON.cancelado) return { tipo: 'sem-dados' };
    if (status !== STATUS_RELATORIO_AMAZON.concluido || dados.reportDocumentId == null) {
      return { tipo: 'nao-lida', motivo: 'relatorio-falhou' };
    }
    documentoId = dados.reportDocumentId;
    break;
  }

  const { dados: documento } = await executarComRenovacaoUnica(contexto, () =>
    lerDocumentoRelatorioAmazon(contexto.cliente, documentoId),
  );
  return baixarTextoRelatorioAmazon(documento.url, {
    fetch: deps.fetch ?? globalThis.fetch,
    compressao: documento.compressionAlgorithm,
  });
}

/** One conta. An error it does not name (Firestore, a bug) propagates. */
async function sincronizarConta(
  db: Firestore,
  integracaoId: string,
  deps: DepsDevolucoesAmazon,
  limiteMs: number,
): Promise<ResultadoDevolucoesContaAmazon> {
  let texto: string | ResultadoDevolucoesContaAmazon;
  try {
    const contexto = await loadAmazonContext(db, integracaoId, {
      ...deps,
      registro: { fluxo: FLUXO_DEVOLUCOES_AMAZON },
    });
    texto = await obterRelatorio(contexto, deps, limiteMs);
  } catch (err) {
    if (err instanceof AmazonDocumentoFeedError) return { tipo: 'nao-lida', motivo: 'download' };
    const motivo = classificarFalhaDeLeituraAmazon(err);
    if (motivo === FALHA_LEITURA_AMAZON.relancar) throw err;
    return { tipo: 'nao-lida', motivo };
  }
  if (typeof texto !== 'string') return texto;

  const linhas = lerRelatorioDevolucoesAmazon(texto);
  if (linhas === null) return { tipo: 'nao-lida', motivo: 'relatorio-ilegivel' };
  const { devolucoes, linhasIgnoradas } = agruparDevolucoesAmazon(linhas);
  const desfechos = { criado: 0, atualizado: 0, 'sem-novidade': 0, 'sem-pedido': 0 };
  const falhas: unknown[] = [];
  const salvas = await Promise.allSettled(
    devolucoes.map((d) => salvarCodigosDevolucaoAmazon(db, integracaoId, d, deps)),
  );
  for (const r of salvas) {
    if (r.status === 'fulfilled') desfechos[r.value] += 1;
    else falhas.push(r.reason);
  }
  return { tipo: 'lida', linhas: linhas.length, linhasIgnoradas, desfechos, falhas };
}

/** A failure's CLASS: its `name`, a Firestore one with its gRPC code; never a message. */
function classeDaFalha(err: unknown): string {
  if (isGrpcStatusError(err)) return `Firestore/${String(err.code)}`;
  return err instanceof Error ? err.name : 'desconhecido';
}

/** The line's severity: ERROR for what nobody named, WARNING for what a person should look at. */
function severidadeDaConta(r: ResultadoDevolucoesContaAmazon): SeveridadeAmazon {
  if (r.tipo === 'nao-lida') return 'WARNING';
  if (r.tipo === 'sem-dados') return 'INFO';
  if (r.falhas.length > 0) return 'ERROR';
  return r.linhasIgnoradas > 0 ? 'WARNING' : 'INFO';
}

/** One line per conta. */
function registrarConta(
  deps: DepsDevolucoesAmazon,
  integracaoId: string,
  r: ResultadoDevolucoesContaAmazon,
): void {
  registrarEventoAmazon(
    deps.logger,
    'devolucao',
    severidadeDaConta(r),
    '[amazon] códigos de devolução',
    {
      resultado: r.tipo,
      ...(r.tipo === 'nao-lida' ? { motivo: r.motivo } : {}),
      ...(r.tipo === 'lida'
        ? {
            linhas: r.linhas,
            linhasIgnoradas: r.linhasIgnoradas,
            criados: r.desfechos.criado,
            atualizados: r.desfechos.atualizado,
            semNovidade: r.desfechos['sem-novidade'],
            semPedido: r.desfechos['sem-pedido'],
            falhas: r.falhas.length,
            ...(r.falhas.length > 0 ? { motivo: classeDaFalha(r.falhas[0]) } : {}),
          }
        : {}),
    },
    { fluxo: FLUXO_DEVOLUCOES_AMAZON, conta: integracaoId },
  );
}

/** One conta and its ONE line; the unexpected failures it met. */
async function executarConta(
  db: Firestore,
  integracaoId: string,
  deps: DepsDevolucoesAmazon,
  limiteMs: number,
): Promise<readonly unknown[]> {
  const [r] = await Promise.allSettled([sincronizarConta(db, integracaoId, deps, limiteMs)]);
  if (r.status === 'fulfilled') {
    registrarConta(deps, integracaoId, r.value);
    return r.value.tipo === 'lida' ? r.value.falhas : [];
  }
  registrarEventoAmazon(
    deps.logger,
    'devolucao',
    'ERROR',
    '[amazon] códigos de devolução',
    { resultado: 'falhou', motivo: classeDaFalha(r.reason) },
    { fluxo: FLUXO_DEVOLUCOES_AMAZON, conta: integracaoId },
  );
  return [r.reason];
}

/** The run (module header): every active conta, together. */
export async function sincronizarDevolucoesAmazon(
  db: Firestore,
  deps: DepsDevolucoesAmazon,
): Promise<void> {
  if (!lerChaveDeChamadasAmazon(deps.ambiente)) {
    registrarChamadaBloqueadaAmazon(deps.logger, {
      rota: FLUXO_DEVOLUCOES_AMAZON,
      valor: deps.ambiente[CHAMADAS_ENV_AMAZON],
    });
    return;
  }
  const limiteMs = deps.agora() + ORCAMENTO_DEVOLUCOES_MS;
  const { contas } = await listarContasAmazon(db);
  const porConta = await Promise.all(
    contas
      .filter((conta) => conta.ativo)
      .map((conta) => executarConta(db, conta.integracaoId, deps, limiteMs)),
  );
  const falhas = porConta.flat();
  if (falhas.length > 0) throw falhas[0];
}
