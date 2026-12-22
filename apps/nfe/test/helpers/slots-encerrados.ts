/**
 * Closed nfev4 slots (`slotEncerrado`) shared by the single-emit and batch
 * suites. A cancelamento by this app leaves the doc at `cancelada` with the
 * EVENT's cStat (135/155/573), none of which is in STATUS_BLOQUEADORES, so the
 * emit claims used to take the reuse branch on it: regenerate with the número
 * SEFAZ had consumed, and (single path) overwrite the cancelled proc. A
 * `numeracaoInutilizada` doc is closed whatever its cStat. The legacy 101 row
 * pins the shape that was already safe through the cStat.
 */
import { ESTADO_NFE, type EstadoNFe } from '@delfrance/schemas';

export interface SlotEncerrado {
  readonly caso: string;
  readonly estado: EstadoNFe;
  readonly cStat: string | null;
  readonly xMotivo: string | null;
}

export const SLOTS_ENCERRADOS: ReadonlyArray<SlotEncerrado> = [
  {
    caso: 'cancelada by this app (event 135)',
    estado: ESTADO_NFE.cancelada,
    cStat: '135',
    xMotivo: 'Evento registrado e vinculado a NF-e',
  },
  {
    caso: 'cancelada fora de prazo (event 155)',
    estado: ESTADO_NFE.cancelada,
    cStat: '155',
    xMotivo: 'Cancelamento de NF-e homologado fora de prazo',
  },
  {
    caso: 'cancelada on a duplicate event (573)',
    estado: ESTADO_NFE.cancelada,
    cStat: '573',
    xMotivo: 'Rejeicao: Duplicidade de evento',
  },
  {
    caso: 'legacy cancelada (101, already blocked by its cStat)',
    estado: ESTADO_NFE.cancelada,
    cStat: '101',
    xMotivo: 'Cancelamento de NF-e homologado',
  },
  {
    caso: 'numeracaoInutilizada with no cStat',
    estado: ESTADO_NFE.numeracaoInutilizada,
    cStat: null,
    xMotivo: null,
  },
];

/** The authorized proc a cancelled slot keeps — what a regenerate used to wipe. */
export function procDaNota(chave: string): string {
  return `<nfeProc versao="4.00"><NFe><infNFe Id="NFe${chave}"/></NFe><protNFe/></nfeProc>`;
}

/**
 * The persisted nfev4 doc of a closed slot: número 7, série 1, lote 3. A
 * cancelada one holds its proc (the anchor was swapped for it at
 * authorization); an inutilizada one never got one and keeps its signed XML.
 */
export function slotEncerradoDoc(
  slot: SlotEncerrado,
  chave: string,
  tpEmis: number | string,
): Record<string, unknown> {
  const autorizada = slot.estado === ESTADO_NFE.cancelada;
  return {
    numeracao: 7,
    serie: 1,
    tpEmis,
    estado: slot.estado,
    chave,
    idLote: '3',
    cStat: slot.cStat,
    xMotivo: slot.xMotivo,
    nRec: null,
    retries: 0,
    xml_nfe_proc: autorizada ? procDaNota(chave) : null,
    xml_assinado: autorizada ? null : '<signed/>',
    proximaConsultaEm: null,
    error: null,
  };
}
