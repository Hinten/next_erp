'use client';

/**
 * "Atualizar preços na loja" in the action rail of `/canais/loja-integrada` —
 * the conta's price request, one conta at a time, in the rail shape of Shopee's
 * `useAtualizarPrecosShopeeAction`, Mercado Livre's `usePriceSyncAction` and
 * Amazon's `useAtualizarPrecosAmazonAction`: tick the conta, click, confirm. The
 * same POST as the conta page's button (`AtualizarPrecosLi.tsx`), through the
 * same request (`pedidoAtualizacaoPrecoLi.ts`) and confirm step
 * (`FormularioAtualizacaoPrecoLi.tsx`).
 *
 * What differs from those channels: Loja Integrada's route only QUEUES a
 * reconcile run and answers a 202 with the run's id and its own sentence. So the
 * hook keeps a RECEIPT per conta — what was asked, when, and the backend's
 * answer — and the rail's card reads how THAT run is going from the backend's
 * status route (`CartaoAtualizacaoPrecoLi.tsx`).
 *
 * - **"Permitir baixar preços" starts OFF on every open**: `run` REPLACES the
 *   whole dialog state, so one request's consent never reaches the next.
 * - **A failure keeps the dialog open, with the same choice** — the conta page's
 *   rule: an uncertain failure says repeating the SAME option is safe, and the
 *   other option is another request while the first may have landed. Only a 202
 *   closes it and writes the receipt.
 * - **One request per confirm.** A ref set synchronously refuses a second click
 *   that lands before the re-render; while it is in flight the dialog cannot be
 *   closed, and a click on the rail opens nothing.
 * - The receipts live here, in the page's hook, never in the panel: the rail
 *   unmounts and remounts its panel each time it is collapsed or expanded. They
 *   are kept in `sessionStorage` too, so a reload keeps following each run.
 * - Dismissing a card forgets its receipt and hides that RUN, by id, for this
 *   session: a newer request of the conta shows.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  type Integracao,
  type RespostaAtualizacaoPrecoLi,
  respostaAtualizacaoPrecoLiSchema,
} from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { ROTULO_ATUALIZAR_PRECOS_LI } from '@/lib/loja-integrada/atualizacaoPreco';
import {
  type MotivoBackendLiIndisponivel,
  useBackendLojaIntegrada,
} from '@/lib/loja-integrada/client';
import { type ContaRef, contaRefFromRow } from '@/lib/marketplace/contaJobs/types';
import { pedirAtualizacaoPrecoLi } from './pedidoAtualizacaoPrecoLi';

/** The rail action's id. */
export const ID_ACAO_ATUALIZAR_PRECOS_LI = 'li-atualizar-precos';

/** One accepted request: the conta, when the 202 arrived, and the 202 itself. */
export interface ReciboAtualizacaoPrecoLi {
  readonly conta: ContaRef;
  /** Epoch MS on this browser's clock, when the answer arrived. */
  readonly recebidoEmMs: number;
  readonly resposta: RespostaAtualizacaoPrecoLi;
}

/** Survives a reload; scoped to the tab, like the requests the operator is watching. */
export const CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI = 'delfrance:loja-integrada:precos:recibos';

const reciboSchema = z.object({
  conta: z.object({ id: z.string().min(1), nome: z.string() }),
  recebidoEmMs: z.number(),
  resposta: respostaAtualizacaoPrecoLiSchema,
});

/** The stored receipts, read tolerantly: a malformed one is dropped and never costs its siblings. */
function lerRecibos(): readonly ReciboAtualizacaoPrecoLi[] {
  if (typeof window === 'undefined') return [];
  let guardado: unknown;
  try {
    guardado = JSON.parse(
      window.sessionStorage.getItem(CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI) ?? '[]',
    );
  } catch (err) {
    // Text that is not JSON, or a browser that refuses the storage.
    if (!(err instanceof SyntaxError) && !(err instanceof DOMException)) throw err;
    return [];
  }
  if (!Array.isArray(guardado)) return [];
  return guardado.flatMap((bruto) => {
    const lido = reciboSchema.safeParse(bruto);
    return lido.success ? [lido.data] : [];
  });
}

function guardarRecibos(serializados: string): void {
  try {
    window.sessionStorage.setItem(CHAVE_RECIBOS_ATUALIZACAO_PRECO_LI, serializados);
  } catch (err) {
    // A full or refused storage costs only the reload.
    if (!(err instanceof DOMException)) throw err;
  }
}

/** Where ONE opening of the dialog stands. A 202 closes it, so it has no step of its own. */
type Etapa =
  | { readonly tipo: 'confirmando' }
  | { readonly tipo: 'enviando' }
  | { readonly tipo: 'falhou'; readonly mensagem: string };

interface Dialogo {
  readonly aberto: boolean;
  readonly conta: ContaRef | null;
  readonly permitirBaixar: boolean;
  readonly etapa: Etapa;
}

const FECHADO: Dialogo = {
  aberto: false,
  conta: null,
  permitirBaixar: false,
  etapa: { tipo: 'confirmando' },
};

export interface AtualizarPrecosLiActionState {
  readonly aberto: boolean;
  /** The conta this opening is about; `null` before any. */
  readonly conta: ContaRef | null;
  /** The operator's explicit opt-in to lowering — false on every open. */
  readonly permitirBaixar: boolean;
  readonly enviando: boolean;
  /** The last failure of THIS opening, or `null`. */
  readonly falha: string | null;
  readonly indisponivel: MotivoBackendLiIndisponivel | null;
  /** A client exists: the request can be sent. */
  readonly podeConfirmar: boolean;
  readonly definirPermitirBaixar: (marcado: boolean) => void;
  readonly fechar: () => void;
  readonly confirmar: () => Promise<void>;
  /** One per conta asked in this tab, the newest first. */
  readonly recibos: readonly ReciboAtualizacaoPrecoLi[];
  /** The runs whose cards were hidden, by id. */
  readonly dispensados: ReadonlySet<string>;
  readonly dispensar: (contaId: string, execucaoId: string) => void;
}

export function useAtualizarPrecosLiAction(
  /** Injected so a test can pin the receipt's time; `Date.now` otherwise. */
  agora: () => number = Date.now,
): {
  readonly action: ActionConfig<Integracao>;
  readonly state: AtualizarPrecosLiActionState;
} {
  const { client, indisponivel } = useBackendLojaIntegrada();
  const [dialogo, setDialogo] = useState<Dialogo>(FECHADO);
  // Read once, at mount. Safe against hydration: the page shows a card only for a writer, which is
  // false on the server and on the hydration pass (the claims resolve in an effect).
  const [recibos, setRecibos] = useState<readonly ReciboAtualizacaoPrecoLi[]>(lerRecibos);
  const [dispensados, setDispensados] = useState<ReadonlySet<string>>(new Set());
  const emVoo = useRef(false);

  // Keyed on the text, so a render that changed nothing writes nothing.
  const serializados = JSON.stringify(recibos);
  useEffect(() => {
    guardarRecibos(serializados);
  }, [serializados]);

  const action = useMemo<ActionConfig<Integracao>>(
    () => ({
      id: ID_ACAO_ATUALIZAR_PRECOS_LI,
      // The label the channel's price avisos quote, on both surfaces.
      label: ROTULO_ATUALIZAR_PRECOS_LI,
      requiresSelection: true,
      // One conta at a time: the route takes one conta, and the copy says so.
      maxSelection: 1,
      run: (rows) => {
        const [row] = rows;
        if (rows.length !== 1 || row === undefined || emVoo.current) return;
        // A fresh state, never a patch: this is the re-arm.
        setDialogo({ ...FECHADO, aberto: true, conta: contaRefFromRow(row) });
      },
    }),
    [],
  );

  const fechar = useCallback(() => {
    if (emVoo.current) return;
    // Only `aberto`: the open is what starts over.
    setDialogo((atual) => ({ ...atual, aberto: false }));
  }, []);

  const definirPermitirBaixar = useCallback((marcado: boolean) => {
    setDialogo((atual) => ({ ...atual, permitirBaixar: marcado }));
  }, []);

  const confirmar = useCallback(async () => {
    const { conta, permitirBaixar } = dialogo;
    if (client === null || conta === null || emVoo.current) return;
    emVoo.current = true;
    setDialogo((atual) => ({ ...atual, etapa: { tipo: 'enviando' } }));
    try {
      // Never rejects (its header): this is an ASYNC click handler.
      const resultado = await pedirAtualizacaoPrecoLi(client, conta.id, permitirBaixar);
      if (resultado.tipo === 'enfileirado') {
        const recibo: ReciboAtualizacaoPrecoLi = {
          conta,
          recebidoEmMs: agora(),
          resposta: resultado.resposta,
        };
        setRecibos((atuais) => [recibo, ...atuais.filter((r) => r.conta.id !== conta.id)]);
        setDialogo(FECHADO);
      } else {
        setDialogo((atual) => ({ ...atual, etapa: resultado }));
      }
    } finally {
      emVoo.current = false;
    }
  }, [agora, client, dialogo]);

  const dispensar = useCallback((contaId: string, execucaoId: string) => {
    setRecibos((atuais) =>
      atuais.some((r) => r.conta.id === contaId)
        ? atuais.filter((r) => r.conta.id !== contaId)
        : atuais,
    );
    setDispensados((atuais) => new Set(atuais).add(execucaoId));
  }, []);

  const { etapa } = dialogo;
  return {
    action,
    state: {
      aberto: dialogo.aberto,
      conta: dialogo.conta,
      permitirBaixar: dialogo.permitirBaixar,
      enviando: etapa.tipo === 'enviando',
      falha: etapa.tipo === 'falhou' ? etapa.mensagem : null,
      indisponivel,
      podeConfirmar: client !== null,
      definirPermitirBaixar,
      fechar,
      confirmar,
      recibos,
      dispensados,
      dispensar,
    },
  };
}
