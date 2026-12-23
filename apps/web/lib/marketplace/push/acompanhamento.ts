import { useCallback, useEffect, useRef, useState } from 'react';

import type { PushRowBase } from './types';

/**
 * Follow the rows a run only QUEUED until each one has its result, inside the
 * progress dialog. Optional and per channel: a dialog that passes no
 * {@link AcompanhamentoDoEnvio}, and every row its `pendente` refuses, behaves
 * exactly as before — "Enfileirado" is then the last thing the dialog knows.
 *
 * - It asks only for the rows still pending, one question at a time, and the
 *   next one starts {@link INTERVALO_ACOMPANHAMENTO_MS} after the last answer.
 * - ⚠️ It only WATCHES: closing the dialog stops the questions, never the sends.
 * - After {@link LIMITE_ACOMPANHAMENTO_MS} it stops and the operator decides
 *   whether to go on: a result may never come (a send whose result was not
 *   saved), and a dialog left open must not ask for ever.
 */

/** Between one answer and the next question. */
export const INTERVALO_ACOMPANHAMENTO_MS = 5_000;

/** How long one stretch of following lasts: past the queue's three attempts, five minutes apart. */
export const LIMITE_ACOMPANHAMENTO_MS = 15 * 60_000;

/** One question's answer. */
export interface RespostaDoAcompanhamento<Row extends PushRowBase> {
  /** The rows to show instead, matched by `key`. A row with no news is left out. */
  readonly linhas: readonly Row[];
  /** The question, or part of it, got no answer (offline, backend down): it will be asked again. */
  readonly falhou: boolean;
}

/** What a channel supplies. */
export interface AcompanhamentoDoEnvio<Row extends PushRowBase> {
  /** Is this row's result still to come, and can it be asked for? */
  readonly pendente: (row: Row) => boolean;
  /**
   * Ask once. ⚠️ An expected failure is DATA (`falhou`): a rejection is read as a
   * bug, stops the following and surfaces (repo rule 6) — unless `signal` was
   * aborted, which only means the dialog closed.
   */
  readonly consultar: (
    pendentes: readonly Row[],
    signal: AbortSignal,
  ) => Promise<RespostaDoAcompanhamento<Row>>;
  /** What to expect while waiting, in the operator's words. */
  readonly aviso: string;
}

export interface EstadoDoAcompanhamento {
  /** Rows whose result is still to come. */
  readonly pendentes: number;
  /** Asking, right now. `false` with `pendentes > 0` ⇒ it stopped: offer {@link continuar}. */
  readonly seguindo: boolean;
  /** The last question got no answer. */
  readonly falhou: boolean;
  /** Another stretch of {@link LIMITE_ACOMPANHAMENTO_MS}. */
  readonly continuar: () => void;
}

export function useAcompanhamento<Row extends PushRowBase>({
  ativo,
  rows,
  setRows,
  acompanhar,
}: {
  /** The run is over: before that, the run itself still writes the rows. */
  readonly ativo: boolean;
  readonly rows: readonly Row[];
  readonly setRows: (atualizar: (atuais: Row[]) => Row[]) => void;
  readonly acompanhar: AcompanhamentoDoEnvio<Row> | undefined;
}): EstadoDoAcompanhamento {
  const [parado, setParado] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const pendentes =
    ativo && acompanhar !== undefined ? rows.filter((r) => acompanhar.pendente(r)) : [];
  const seguindo = pendentes.length > 0 && !parado;

  // The loop below outlives many renders and must always ask for the rows as
  // they are now, through the channel as it is now (a caller's literal is a new
  // object on every render, and no reason to start over).
  const atual = useRef({ pendentes, acompanhar });
  useEffect(() => {
    atual.current = { pendentes, acompanhar };
  });

  useEffect(() => {
    if (!seguindo) return;
    const controle = new AbortController();
    const inicio = Date.now();
    let espera: ReturnType<typeof setTimeout> | undefined;

    const perguntar = async () => {
      const { pendentes: faltam, acompanhar: canal } = atual.current;
      if (canal === undefined) return;
      try {
        const { linhas, falhou: semResposta } = await canal.consultar(faltam, controle.signal);
        if (controle.signal.aborted) return;
        setFalhou(semResposta);
        if (linhas.length > 0) {
          const novas = new Map(linhas.map((l) => [l.key, l]));
          setRows((atuais) => atuais.map((r) => novas.get(r.key) ?? r));
        }
      } catch (err) {
        if (controle.signal.aborted) return;
        setParado(true);
        throw err;
      }
      if (Date.now() - inicio >= LIMITE_ACOMPANHAMENTO_MS) setParado(true);
      else agendar();
    };
    const agendar = () => {
      espera = setTimeout(() => void perguntar(), INTERVALO_ACOMPANHAMENTO_MS);
    };

    agendar();
    return () => {
      controle.abort();
      clearTimeout(espera);
    };
  }, [seguindo, setRows]);

  const continuar = useCallback(() => {
    setFalhou(false);
    setParado(false);
  }, []);

  return { pendentes: pendentes.length, seguindo, falhou, continuar };
}
