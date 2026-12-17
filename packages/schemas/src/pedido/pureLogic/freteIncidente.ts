import {
  ORIGENS_INCIDENTE_MARKETPLACE,
  ORIGEM_INCIDENTE,
  TIPO_INCIDENTE,
  TIPO_RESOLUCAO,
  type Incidente,
} from '../collection/incidente';
import { ESTADO_FRETE } from '../../shared/frete';

export type OperacaoFreteIncidente = 'devolucao' | 'codigo' | 'reenvio';

/** Never infer direction from the parent pedido. Even a saída can have a return. */
export function operacoesFreteIncidente(
  inc: Pick<Incidente, 'origem' | 'tipo' | 'resolucao'>,
): readonly OperacaoFreteIncidente[] {
  if (inc.origem != null && ORIGENS_INCIDENTE_MARKETPLACE.has(inc.origem)) return [];
  if (inc.resolucao?.tipo === TIPO_RESOLUCAO.etiquetaDeDevolucao) return ['devolucao', 'codigo'];
  if (
    inc.resolucao?.tipo === TIPO_RESOLUCAO.enviadoOutroItem &&
    inc.tipo !== TIPO_INCIDENTE.devolucao &&
    inc.origem !== ORIGEM_INCIDENTE.devolucao
  )
    return ['reenvio'];
  return [];
}

export function freteIncidenteBloqueado(inc: Incidente | null | undefined): boolean {
  const f = inc?.resolucao?.frete;
  return f != null && (f.estado !== ESTADO_FRETE.iniciado || !!f.printLabelId);
}
