'use client';

import { useCallback } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RespostaAnuncioLi } from '@delfrance/schemas';

import { intervaloDoCartaoLi } from './anuncio';
import { useLojaIntegradaClient } from './client';

/** One product's card in one store: two contas of one product never share it. */
export function chaveAnuncioLi(contaId: string, produtoId: string) {
  return ['loja-integrada', 'anuncio', contaId, produtoId] as const;
}

export interface LeituraDoAnuncioLi {
  /** The last answer, kept through a read that failed; `undefined` before the first one. */
  readonly card: RespostaAnuncioLi | undefined;
  /** The last read's failure, or `null`. */
  readonly erro: unknown;
  /**
   * Read the card again and wait for it. `null` when THIS read failed: the old answer is never
   * handed out as a fresh one.
   */
  readonly reler: () => Promise<RespostaAnuncioLi | null>;
  /** Put what a click's own answer said on the card, before the next read. */
  readonly guardar: (atualizar: (card: RespostaAnuncioLi) => RespostaAnuncioLi) => Promise<void>;
}

/**
 * The listing card of one MAIN product in one store (master plan step 11), read on every opening and
 * polled only while a job runs (`intervaloDoCartaoLi`).
 *
 * ⚠️ Two settings a click depends on, for it unlocks its card only after `reler`:
 *  - `networkMode: 'always'`: by default a read asked for offline waits for the connection, so
 *    `reler` would never come back. Here it fails at once, and says so;
 *  - the query does not use its abort `signal`: with it, hiding the tab aborts the read, and `reler`
 *    comes back with the OLD card and no error. The call's own deadline bounds it.
 */
export function useAnuncioLi(contaId: string, produtoId: string): LeituraDoAnuncioLi {
  const client = useLojaIntegradaClient();
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery({
    queryKey: chaveAnuncioLi(contaId, produtoId),
    queryFn: client === null ? skipToken : () => client.anuncio(contaId, produtoId),
    staleTime: 0,
    // The next tick, or the person, is the retry.
    retry: false,
    // Nor does a connection that comes back read by itself: this mode's own default.
    networkMode: 'always',
    refetchInterval: (q) => intervaloDoCartaoLi(q.state),
  });

  const reler = useCallback(async () => {
    const lido = await refetch();
    return lido.isError ? null : (lido.data ?? null);
  }, [refetch]);

  const guardar = useCallback(
    async (atualizar: (card: RespostaAnuncioLi) => RespostaAnuncioLi) => {
      const queryKey = chaveAnuncioLi(contaId, produtoId);
      // A poll that left before the click would land its older answer on top of this one.
      await qc.cancelQueries({ queryKey });
      qc.setQueryData<RespostaAnuncioLi>(queryKey, (card) => card && atualizar(card));
    },
    [contaId, produtoId, qc],
  );

  return { card: data, erro: error, reler, guardar };
}
