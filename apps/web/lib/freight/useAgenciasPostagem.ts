'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AgenciaPadrao } from '@delfrance/schemas';
import type { Agency } from '@delfrance/integrations-freight-br/http-client';
import { useFreightClient } from './client';
import { agencyLabel } from './agencyLabel';
import { escolherAgencia, padraoDaTransportadora, type EscolhaAgencia } from './agenciaPostagem';
import { freightQueryRetry } from './queryRetry';
import { useServicosMelhorEnvio } from './useServicosMelhorEnvio';

export interface LocalDasAgencias {
  readonly estado: string | null;
  readonly cidade: string | null;
}

/**
 * The drop-off agencies of the carrier behind `service` in one city — a state-wide
 * list when that city has none (the route's own fallback). Empty for a carrier
 * without agencies (Correios).
 */
export function useAgenciasDaCidade(
  intFreteId: string | null,
  service: number | null,
  local: LocalDasAgencias,
  habilitado: boolean,
) {
  const client = useFreightClient();
  const ativo =
    habilitado &&
    client !== null &&
    intFreteId !== null &&
    service !== null &&
    Boolean(local.estado) &&
    Boolean(local.cidade);
  const consulta = useQuery({
    queryKey: ['freightAgencias', intFreteId, service, local.estado, local.cidade],
    enabled: ativo,
    // ⚠️ Not after a timeout (#1094): the purchase waits for this to settle, so a
    // retried timeout blocked it for two full budgets.
    retry: freightQueryRetry,
    refetchOnWindowFocus: false,
    queryFn: () =>
      client!.agencias(intFreteId!, {
        service: service!,
        state: local.estado!,
        city: local.cidade!,
      }),
  });
  // `isPending` covers the render between enabling the query and its fetch;
  // `isFetching` a cached list being re-read, which must not be bought from yet.
  return { consulta, assentando: ativo && (consulta.isPending || consulta.isFetching) };
}

export interface AgenciasPostagem {
  /** Every agency on offer, the sender's city first. */
  readonly opcoes: ReadonlyArray<{ readonly id: number; readonly label: string }>;
  readonly sugestao: EscolhaAgencia;
  readonly padrao: AgenciaPadrao | null;
  /** A lookup is in flight: buying now could post at an agency nobody saw. */
  readonly assentando: boolean;
  /** The sender's list could not be read. */
  readonly falhou: boolean;
}

/**
 * What a purchase screen needs to choose the drop-off agency: the list, and the
 * suggestion `escolherAgencia` makes out of it.
 *
 * `padroes` is the integration's `agenciasPadrao`; pass `[]` for a REVERSE
 * shipment, which the customer posts, not the store.
 */
export function useAgenciasPostagem({
  intFreteId,
  service,
  companyId = null,
  remetente,
  padroes,
  persistida,
  habilitado,
}: {
  intFreteId: string | null;
  service: number | null;
  /** The carrier, when the caller holds the quote that names it. */
  companyId?: number | null;
  remetente: LocalDasAgencias;
  padroes: readonly AgenciaPadrao[];
  persistida: unknown;
  habilitado: boolean;
}): AgenciasPostagem {
  const doRemetente = useAgenciasDaCidade(intFreteId, service, remetente, habilitado);

  // A pedido stores a service id, not its carrier; the account's service list
  // names it. Asked only when there is a default to match.
  const buscarTransportadora =
    habilitado && service !== null && companyId === null && padroes.length > 0;
  const { servicos, semCliente } = useServicosMelhorEnvio(intFreteId, buscarTransportadora);
  const transportadora =
    companyId ?? servicos.data?.servicos.find((s) => s.id === service)?.company?.id ?? null;
  const servicosAssentando =
    buscarTransportadora && !semCliente && intFreteId !== null && servicos.isPending;

  const listaRemetente = useMemo<readonly Agency[]>(
    () => doRemetente.consulta.data?.agencies ?? [],
    [doRemetente.consulta.data],
  );
  const padrao = padraoDaTransportadora(padroes, transportadora, listaRemetente);

  // Compared as stored, with no normalisation: a different spelling of the same
  // city costs one more read, and the options are merged by id anyway.
  const outraCidade =
    padrao !== null && (padrao.uf !== remetente.estado || padrao.cidade !== remetente.cidade);
  const doPadrao = useAgenciasDaCidade(
    intFreteId,
    service,
    { estado: padrao?.uf ?? null, cidade: padrao?.cidade ?? null },
    habilitado && outraCidade,
  );
  const listaPadrao = useMemo<readonly Agency[]>(
    () => (outraCidade ? (doPadrao.consulta.data?.agencies ?? []) : []),
    [outraCidade, doPadrao.consulta.data],
  );

  const sugestao = escolherAgencia({
    doRemetente: listaRemetente,
    daCidadeDoPadrao: listaPadrao,
    padrao,
    listaDoPadraoFalhou: outraCidade ? doPadrao.consulta.isError : doRemetente.consulta.isError,
    persistida,
  });

  const opcoes = useMemo(() => {
    const porId = new Map<number, string>();
    for (const a of [...listaRemetente, ...listaPadrao]) {
      if (!porId.has(a.id)) porId.set(a.id, agencyLabel(a));
    }
    // The default used without a readable list: shown under its saved name.
    if (padrao !== null && sugestao.id === padrao.agenciaId && !porId.has(padrao.agenciaId)) {
      porId.set(padrao.agenciaId, padrao.agenciaNome);
    }
    return [...porId].map(([id, label]) => ({ id, label }));
  }, [listaRemetente, listaPadrao, padrao, sugestao.id]);

  return {
    opcoes,
    sugestao,
    padrao,
    assentando: doRemetente.assentando || servicosAssentando || doPadrao.assentando,
    falhou: doRemetente.consulta.isError,
  };
}
