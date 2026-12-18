'use client';

import { useQuery } from '@tanstack/react-query';
import { FreightNotFoundError } from '@delfrance/integrations-freight-br/http-client';
import { useFreightClient } from '@/lib/freight/client';
import { freightQueryRetry } from '@/lib/freight/queryRetry';

/** Never re-asked after a 404: the backend predates the route, and asking again changes nothing. */
function repetir(falhas: number, err: unknown): boolean {
  return !(err instanceof FreightNotFoundError) && freightQueryRetry(falhas, err);
}

/**
 * The carrier services of ONE Melhor Envio account (`int_frete` doc), read through the
 * apps/melhor-envio service-list route — the account's token never reaches the browser.
 *
 * ONE query for every surface that names a service by its id: the Loja Integrada conta screen's
 * "Serviço" select (`ServicoMelhorEnvioSelect`) and the pedido Frete tab's linked service
 * (`MelhorEnvioFields`) share the cache entry `['me-servicos', intFreteId]`, so a pedido opened
 * after the conta screen costs no second call within `staleTime`.
 *
 * `habilitado` gates the read: neither caller asks unless the list is actually needed. With no
 * signed-in client (`client === null`) or no account id the query never runs.
 */
export function useServicosMelhorEnvio(intFreteId: string | null, habilitado: boolean) {
  const client = useFreightClient();
  const servicos = useQuery({
    queryKey: ['me-servicos', intFreteId],
    enabled: habilitado && client !== null && intFreteId !== null,
    staleTime: 5 * 60_000,
    retry: repetir,
    queryFn: () => client!.servicos(intFreteId!),
  });
  return { servicos, semCliente: client === null };
}
