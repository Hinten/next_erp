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
 * queue. {@link ORCAMENTO_DEVOLUCOES_MS} bounds the wait for the WHOLE run.
 *
 * The read switch (`AMAZON_CHAMADAS`) gates it, with zero Firestore reads. No write
 * valve: `createReport` asks for a report and changes nothing at Amazon.
 *
 * ⚠️ The report holds product names, values and the buyer's reason. Only the order id and
 * the two codes leave the parser, and no line logs any of the three: counts, the conta
 * and closed tokens only.
 */
import type { Firestore } from 'firebase-admin/firestore';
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
  for (const devolucao of devolucoes) {
    desfechos[await salvarCodigosDevolucaoAmazon(db, integracaoId, devolucao, deps)] += 1;
  }
  return { tipo: 'lida', linhas: linhas.length, linhasIgnoradas, desfechos };
}

/** One line per conta. */
function registrarConta(
  deps: DepsDevolucoesAmazon,
  integracaoId: string,
  r: ResultadoDevolucoesContaAmazon,
): void {
  const severidade: SeveridadeAmazon =
    r.tipo === 'nao-lida' || (r.tipo === 'lida' && r.linhasIgnoradas > 0) ? 'WARNING' : 'INFO';
  registrarEventoAmazon(
    deps.logger,
    'devolucao',
    severidade,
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
          }
        : {}),
    },
    { fluxo: FLUXO_DEVOLUCOES_AMAZON, conta: integracaoId },
  );
}

/**
 * The run (module header), one active conta after the other. A conta's unexpected error
 * does not stop the next one: the FIRST is rethrown once every conta ran (rule 6).
 */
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
  const falhas: unknown[] = [];
  for (const conta of (await listarContasAmazon(db)).contas) {
    if (!conta.ativo) continue;
    const [r] = await Promise.allSettled([
      sincronizarConta(db, conta.integracaoId, deps, limiteMs),
    ]);
    if (r.status === 'fulfilled') registrarConta(deps, conta.integracaoId, r.value);
    else falhas.push(r.reason);
  }
  if (falhas.length > 0) throw falhas[0];
}
