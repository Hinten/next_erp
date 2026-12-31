'use client';

import { useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { Anchor } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { PERM } from '@delfrance/auth';
import { buildQuery } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import type { Conversa } from '@delfrance/schemas';
import { usePermission } from '@/lib/auth';
import { motivoDaEspera } from '@/lib/chat/atendimentoIa';
import { conversaConstraintSpecs, DEFAULT_ORDEM } from '@/lib/chat/conversaConstraints';
import { somLigado, tocarSomFilaIa } from '@/lib/chat/somFilaIa';
import { conversaCollection } from '@/lib/data/conversaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { specToConstraint } from '../chat/_hooks/useConversaQuery';

const MAX_NA_FILA = 50;
const TRAVA = 'delfrance:somFilaIa';

/** Of several open tabs only one plays, or the same customer would ring in each of them. */
function useDonoDoSom() {
  const dono = useRef(false);
  useEffect(() => {
    if (!('locks' in navigator)) {
      dono.current = true;
      return;
    }
    const desistir = new AbortController();
    let soltar = () => {};
    const pedir = () => {
      navigator.locks
        .request(TRAVA, { signal: desistir.signal }, () => {
          dono.current = true;
          return new Promise<void>((resolve) => {
            soltar = resolve;
          });
        })
        .catch((err: unknown) => {
          // Left before its turn came.
          if (!(err instanceof DOMException)) throw err;
        });
    };
    // ⚠️ Only a tab somebody clicked may play. One in the background would take the turn and
    // stay silent, and so would every other.
    const { signal } = desistir;
    const clicou = new AbortController();
    if (navigator.userActivation?.hasBeenActive) pedir();
    else
      for (const evento of ['pointerdown', 'keydown'])
        window.addEventListener(
          evento,
          () => {
            clicou.abort();
            pedir();
          },
          { signal: AbortSignal.any([signal, clicou.signal]) },
        );
    return () => {
      dono.current = false;
      desistir.abort();
      soltar();
    };
  }, []);
  return dono;
}

/**
 * Tells whoever answers customers, on any page, that a chat started waiting for a person
 * because of the AI attendant: a message on the screen and a sound.
 *
 * A listener that stays open all day, which this app avoids elsewhere: the queue is empty
 * while the AI is off and short while it is on, and a customer is waiting.
 */
export function AlertaFilaIa() {
  const { allowed } = usePermission(PERM.chat.read | PERM.chat.write);
  const fila = useMemo(
    () =>
      allowed
        ? buildQuery(
            conversaCollection.ref(getFirebaseFirestore(), {}),
            conversaConstraintSpecs({
              tab: 'ia',
              ordem: DEFAULT_ORDEM.ia,
              esperaMaisNovaPrimeiro: true,
              limit: MAX_NA_FILA,
            }).map(specToConstraint),
          )
        : null,
    [allowed],
  );
  const { data, fromCache } = useSnapshot<Conversa>(fila);
  const dono = useDonoDoSom();
  /** Null until the first answer of the server: whoever waited before it is no news. */
  const vistas = useRef<{ ate: number; chaves: Set<string> } | null>(null);

  useEffect(() => {
    if (!data || fromCache !== false) return;
    const desde = (row: (typeof data)[number]) =>
      row.data.atendimentoIa?.aguardandoPessoaDesde ?? 0;
    const chave = (row: (typeof data)[number]) => `${row.id}@${desde(row)}`;
    const antes = vistas.current;
    // Kept after it leaves the queue: a person who enters and leaves is no news either.
    vistas.current = {
      // The server's clock against itself, never against this computer's.
      ate: antes?.ate ?? Math.max(0, ...data.map(desde)),
      chaves: new Set([...(antes?.chaves ?? []), ...data.map(chave)]),
    };
    if (!antes) return;
    // Older than the page: it was outside the limit, and somebody answered another one.
    const novas = data.filter((row) => desde(row) > antes.ate && !antes.chaves.has(chave(row)));
    if (novas.length === 0) return;
    for (const { id, data: conversa } of novas)
      notifications.show({
        id: `fila-ia-${id}`,
        color: 'orange',
        title: 'Cliente esperando uma pessoa',
        message: (
          <Anchor component={Link} href={`/chat/${encodeURIComponent(id)}?tab=ia`} size="sm">
            {conversa.nome}: {motivoDaEspera(conversa)}
          </Anchor>
        ),
      });
    if (dono.current && somLigado()) void tocarSomFilaIa();
  }, [data, fromCache, dono]);

  return null;
}
