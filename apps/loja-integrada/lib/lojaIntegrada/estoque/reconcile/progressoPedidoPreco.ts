/**
 * What a reconcile slice's checkpoint says about the "Atualizar preços" request its run carries: the
 * fields of `atualizacoesPrecoLojaIntegrada/{execucaoId}` (`preco/andamentoPrecoLi.ts`) that the
 * lease holder owns. Pure. A run with no request writes none of it (`despachoReconcile.ts`), so a
 * nightly run and every stock-only run stay write for write what they were.
 *
 * ⚠️ **The total never grows.** `aEnviar` is read off the conta's counters only once its queueing
 * began (`filaIniciada`), when the list to send was fixed: each price of that list is then queued,
 * given up on (one of {@link NAO_ENFILEIRADOS}) or still in the list, and moves only between those
 * three. Before that the counts are of VARIAÇÕES read and compared, which do grow.
 */
import {
  ETAPA_ATUALIZACAO_PRECO_LI,
  type EtapaAtualizacaoPrecoLi,
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  type FaseReconcileEstoqueLi,
  type FaseReconcilePrecoLi,
} from '@delfrance/schemas';

import type { CamposAndamentoPrecoLi } from '../../preco/andamentoPrecoLi';
import { CONTADOR_LEITURA_PRECO_LI as L } from './candidatosPrecoReconcile';
import type { EstadoContaPrecoLi } from './estadoPrecoReconcile';
import { CONTADOR_FILA_PRECO_LI as F } from './filaPrecoReconcile';
import { CONTADOR_ARMA_FALHOU_LI } from './paginaErpReconcile';
import { CONTADOR_PAIS_CONCLUIDO_LI } from './paisPrecoReconcile';

/** Every way a price of the fixed list leaves it without reaching the queue. */
const NAO_ENFILEIRADOS = [
  F.recusadosFila,
  F.naoEnfileirados,
  F.slotEsgotado,
  F.adiadosHorizonte,
  F.candidatosBloqueados,
] as const;

/** Every way a price that differs is kept off the list when the queueing starts. */
const RETIDOS = [L.candidatosDescartados, F.emTransito, F.naoConverge, F.foraDoCanario] as const;

function etapaDe(
  fase: FaseReconcileEstoqueLi,
  fasePreco: FaseReconcilePrecoLi | null,
): EtapaAtualizacaoPrecoLi {
  if (fase === FASE_RECONCILE_ESTOQUE_LI.fim) return ETAPA_ATUALIZACAO_PRECO_LI.fim;
  if (fasePreco === FASE_RECONCILE_PRECO_LI.liPreco) return ETAPA_ATUALIZACAO_PRECO_LI.loja;
  if (fasePreco === FASE_RECONCILE_PRECO_LI.filaPreco) return ETAPA_ATUALIZACAO_PRECO_LI.fila;
  return ETAPA_ATUALIZACAO_PRECO_LI.erp;
}

/** The counts of the requested conta (module header). */
function contagensDaConta(
  e: Pick<EstadoContaPrecoLi, 'contador' | 'candidatosPreco'>,
): CamposAndamentoPrecoLi {
  const soma = (nomes: readonly string[]): number =>
    nomes.reduce((total, nome) => total + e.contador(nome), 0);
  const leitura: CamposAndamentoPrecoLi =
    e.contador(CONTADOR_PAIS_CONCLUIDO_LI) === 0
      ? {}
      : {
          variacoes: e.contador('alvos'),
          variacoesLidas: Math.min(e.contador('alvos'), soma([L.pedidos, L.idsPulados])),
          variacoesComparadas: e.contador(L.avaliados),
          variacoesIguais: e.contador(L.refletidos),
          variacoesNaoBaixadas: e.contador(L.naoBaixados),
          variacoesDiferentes: e.contador(L.candidatos),
        };
  if (e.contador(F.filaIniciada) === 0) return leitura;
  const enfileirados = e.contador(F.enfileirados);
  const naoEnfileirados = soma(NAO_ENFILEIRADOS);
  return {
    ...leitura,
    variacoesRetidas: soma(RETIDOS),
    aEnviar: enfileirados + naoEnfileirados + e.candidatosPreco().length,
    enfileirados,
    naoEnfileirados,
  };
}

/** Whether the conta's price part ended before its end. */
function interrompida(e: Pick<EstadoContaPrecoLi, 'contador'>): boolean {
  return (
    e.contador(CONTADOR_ARMA_FALHOU_LI) > 0 ||
    e.contador(L.tentativasEsgotadas) > 0 ||
    (e.contador(L.leituraEncerrada) > 0 && e.contador(L.leituraCompleta) === 0)
  );
}

/**
 * The checkpoint's fields. `estado` is the requested conta's price state when this slice loaded it:
 * without it the counts are left as the last slice wrote them.
 */
export function progressoDoPedidoPrecoLi(p: {
  readonly fase: FaseReconcileEstoqueLi;
  readonly fasePreco: FaseReconcilePrecoLi | null;
  /** The run's end: this checkpoint releases the lease. */
  readonly final: boolean;
  /** The run still carries the price arm. */
  readonly comPreco: boolean;
  readonly modo: string;
  /** MS. When the run began (its document). The take's own write of it is contained: this repairs it. */
  readonly iniciadaEmMs: number | null;
  readonly vinculosLidos: number;
  readonly estado: Pick<EstadoContaPrecoLi, 'contador' | 'candidatosPreco'> | undefined;
  readonly ultimoEnvioPrevistoMs: number | null;
  readonly agoraMs: number;
}): CamposAndamentoPrecoLi {
  const parou = !p.comPreco || (p.estado !== undefined && interrompida(p.estado));
  return {
    etapa: etapaDe(p.fase, p.fasePreco),
    modo: p.modo,
    ...(p.iniciadaEmMs === null ? {} : { iniciadaEmMs: p.iniciadaEmMs }),
    atualizadaEmMs: p.agoraMs,
    vinculosLidos: p.vinculosLidos,
    ...(p.estado === undefined ? {} : contagensDaConta(p.estado)),
    ...(p.ultimoEnvioPrevistoMs === null ? {} : { ultimoEnvioPrevistoMs: p.ultimoEnvioPrevistoMs }),
    // Only ever turned on: a later slice that did not load the conta says nothing about it.
    ...(parou ? { interrompida: true } : {}),
    ...(p.final ? { concluidaEmMs: p.agoraMs } : {}),
  };
}
