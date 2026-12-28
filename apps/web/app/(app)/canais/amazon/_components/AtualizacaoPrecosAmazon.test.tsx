/**
 * `AtualizacaoPrecosAmazon` — the conta's price-run card in the action rail of
 * `/canais/amazon`: its permission gate, the status it reads and polls, the
 * start dialog's re-armed consent, the attach on a run already in progress, the
 * start's 503s, Cancelar and its answers, the mass-decrease confirm, the run
 * card (the W8 render), and its contract with the rail — the click that opens
 * its dialog, the bloqueio it reports, the contas it asks the rail to keep.
 *
 * The rail itself is stood in for by `Trilho`: a plain "Atualizar preços"
 * button that issues a NEW request per click and is disabled with the reason
 * the card reports — what `useAtualizarPrecosAmazonAction` turns into the
 * TableView action (that hook has its own test). So "the start is disabled"
 * still means what it meant when the button lived in the section.
 *
 * Only `usePermission` and `useAmazonClient` are replaced; the client is an
 * `amazonClientFalso`, so a call the section should not make rejects naming
 * itself. The error classes, the pure rules and the copy are the REAL ones.
 * The ids are obviously fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_PRECO_AMAZON,
  DECISAO_EXECUCAO_PRECO_AMAZON,
  ESTADO_LOTE_RESUMO_PRECO_AMAZON,
  ESTADO_VEZ_FEED_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  MOTIVO_FIM_EXECUCAO_PRECO_AMAZON,
  resumoExecucaoPrecoAmazonSchema,
  type ResumoExecucaoPrecoAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { PedidoInicioPrecoAmazon } from './AtualizacaoPrecosAmazon';

const h = vi.hoisted(() => ({
  permitido: true,
  bitPedido: null as bigint | null,
  client: null as AmazonClient | null,
  /** Every `onBloqueio` call, in order. */
  bloqueios: [] as (readonly [string, string | null])[],
  /** The conta ids of every `onAcompanhar` call, in order. */
  acompanhadas: [] as string[],
}));

vi.mock('@/lib/auth', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth')>();
  return {
    ...actual,
    usePermission: (bit: bigint) => {
      h.bitPedido = bit;
      return { allowed: h.permitido, loading: false };
    },
  };
});
vi.mock('@/lib/amazon/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/amazon/client')>();
  return { ...actual, useAmazonClient: () => h.client };
});

const { AtualizacaoPrecosAmazon } = await import('./AtualizacaoPrecosAmazon');
const { AmazonBackendError, AmazonRedeError, MENSAGENS_CODIGO_ERRO_AMAZON } =
  await import('@/lib/amazon/erros');
const {
  AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON,
  AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON,
  AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON,
  AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON,
  AVISO_NADA_A_INTERROMPER_PRECO_AMAZON,
  AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON,
  JANELA_RETOMADA_PRECO_AMAZON_MS,
  MENSAGEM_CANCELAMENTO_FALHOU_PRECO_AMAZON,
  MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON,
  MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON,
  MENSAGEM_INICIO_FALHOU_PRECO_AMAZON,
  MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON,
  MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON,
  MOTIVO_INICIO_OCUPADO_PRECO_AMAZON,
  MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON,
} = await import('@/lib/amazon/execucaoPreco');

const CONTA = 'conta-falsa-1';
const NOME = 'Conta falsa';
const OUTRA_CONTA = 'conta-falsa-2';
const TITULO = 'Atualização de preços na Amazon';
/** The card's region: the title AND the conta, one card per conta in the rail. */
const SECAO = `${TITULO} — ${NOME}`;
const AGORA = 1_764_000_000_000;

type Lote = ResumoExecucaoPrecoAmazon['lotes'][number];

/** What the route sends, before the contract fills the count defaults. */
type EntradaResumo = z.input<typeof resumoExecucaoPrecoAmazonSchema>;

function lote(indice: number, estado: Lote['estado']): Lote {
  return {
    indice,
    execucaoIdLote: `exec-falsa-${String(indice)}`,
    parteInicial: indice,
    partes: 1,
    itens: 10,
    estado,
    motivoSemEnvio: null,
  };
}

/** A summary as the route answers it, PARSED (every count default is in it). */
function resumo(over: Partial<EntradaResumo> = {}): ResumoExecucaoPrecoAmazon {
  return resumoExecucaoPrecoAmazonSchema.parse({
    execucaoId: 'exec-falsa',
    fase: FASE_EXECUCAO_PRECO_AMAZON.concluida,
    motivo: null,
    baixarPreco: false,
    confirmarReducaoEmMassa: false,
    decisao: DECISAO_EXECUCAO_PRECO_AMAZON.nada,
    contagens: { lidos: 120, iguais: 80, enviaveis: 40, sobe: 25, desce: 15 },
    amostraReducoes: [],
    iniciadaEmMs: AGORA - 3_600_000,
    progressoEmMs: AGORA - 1_800_000,
    esperaLotesAteMs: null,
    parada: false,
    lotes: [],
    feedEmCurso: null,
    ...over,
  });
}

const VIVA = resumo({ fase: FASE_EXECUCAO_PRECO_AMAZON.paginando, decisao: null });

/** The same live run, STALLED: the backend's `parada`. */
const PARADA = resumo({ ...VIVA, parada: true });

/** The card's spinner while a live run is being followed. */
const ACOMPANHANDO = 'Acompanhando a atualização';

/**
 * The rail, reduced to what the card sees of it: "Atualizar preços" (a NEW
 * request per click for this conta, disabled with the reported reason), a
 * second button that requests ANOTHER conta, and the close button's callback.
 * Both buttons exist only with the permission, as the page gates the action.
 */
function Trilho({ onDispensar }: { onDispensar?: () => void }) {
  const [pedido, setPedido] = useState<PedidoInicioPrecoAmazon | null>(null);
  const [bloqueio, setBloqueio] = useState<string | null>(null);
  const informar = useCallback((contaId: string, motivo: string | null) => {
    h.bloqueios.push([contaId, motivo]);
    if (contaId === CONTA) setBloqueio(motivo);
  }, []);
  const acompanhar = useCallback((conta: { id: string }) => {
    h.acompanhadas.push(conta.id);
  }, []);
  const pedir = (contaId: string) =>
    setPedido((atual) => ({ contaId, seq: (atual?.seq ?? 0) + 1 }));
  return (
    <>
      {h.permitido && (
        <>
          <button
            type="button"
            disabled={bloqueio !== null}
            title={bloqueio ?? undefined}
            onClick={() => pedir(CONTA)}
          >
            Atualizar preços
          </button>
          <button type="button" onClick={() => pedir(OUTRA_CONTA)}>
            Atualizar preços de outra conta
          </button>
          {/* A request for THIS conta that ignores the reported bloqueio: what a
              click in the one-commit gap before the rail hears of it sends. */}
          <button type="button" onClick={() => pedir(CONTA)}>
            Pedido no intervalo
          </button>
        </>
      )}
      <AtualizacaoPrecosAmazon
        conta={{ id: CONTA, nome: NOME }}
        pedidoInicio={pedido}
        onBloqueio={informar}
        onAcompanhar={acompanhar}
        onDispensar={onDispensar}
      />
    </>
  );
}

function renderSecao(client: AmazonClient | null, opcoes: { onDispensar?: () => void } = {}) {
  h.client = client;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MantineTestProvider>
      <QueryClientProvider client={qc}>
        <Trilho onDispensar={opcoes.onDispensar} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

function botao(nome: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: nome });
}

/** The start dialog, opened from the rail's button. */
async function abrirInicio(): Promise<HTMLElement> {
  fireEvent.click(botao('Atualizar preços'));
  return screen.findByRole('dialog', { name: 'Atualizar preços da conta' });
}

/** Advance the fake clock and flush what it ran. */
async function avancar(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** A status answer the test releases by hand, so a read can be held in flight. */
function adiado(): {
  readonly promessa: Promise<ResumoExecucaoPrecoAmazon | null>;
  readonly resolver: (r: ResumoExecucaoPrecoAmazon | null) => void;
} {
  let resolver: (r: ResumoExecucaoPrecoAmazon | null) => void = () => {};
  const promessa = new Promise<ResumoExecucaoPrecoAmazon | null>((r) => {
    resolver = r;
  });
  return { promessa, resolver };
}

/** The signal the status call number `n` (0-based) was given. */
function sinalDaLeitura(
  status: { mock: { calls: Parameters<AmazonClient['statusAtualizacaoPrecos']>[] } },
  n: number,
): AbortSignal | undefined {
  return status.mock.calls[n]?.[0].signal;
}

const DESLIGADA = () =>
  new AmazonBackendError(
    'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração).',
    503,
    CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
  );

beforeEach(() => {
  h.permitido = true;
  h.bitPedido = null;
  h.client = null;
  h.bloqueios = [];
  h.acompanhadas = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the permission gate', () => {
  it('⭐ renders NOTHING, and reads nothing, without the integrações write bit', async () => {
    h.permitido = false;
    const status = vi.fn(async () => null);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await act(async () => {});

    expect(h.bitPedido).toBe(PERM.integracao.write);
    expect(screen.queryByRole('region', { name: SECAO })).toBeNull();
    expect(screen.queryByText(TITULO)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(status).not.toHaveBeenCalled();
    // Nothing mounted, so nothing was reported to the rail either.
    expect(h.bloqueios).toEqual([]);
  });

  it('⚠️ NEAR MISS — with the bit it renders and reads the status ONCE, with the query signal', async () => {
    const status = vi.fn(async () => null);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));

    expect(await screen.findByRole('region', { name: SECAO })).not.toBeNull();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    expect(status).toHaveBeenCalledWith({ integracaoId: CONTA, signal: expect.any(AbortSignal) });
  });

  it('without a client it reads nothing and the start stays disabled', async () => {
    renderSecao(null);
    expect(await screen.findByRole('region', { name: SECAO })).not.toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    // Nothing was asked, so nothing failed — and nothing claims the conta has no run.
    expect(
      screen.queryByText('Não foi possível consultar a atualização de preços desta conta.'),
    ).toBeNull();
    expect(
      screen.queryByText('Nenhuma atualização de preços registrada para esta conta.'),
    ).toBeNull();
    expect(botao('Atualizar preços').disabled).toBe(true);
    expect(botao('Atualizar preços').title).toBe(MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON);
  });
});

describe('the status', () => {
  it('no run (the coded 404 → null) is an empty state with the start enabled', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));

    expect(
      await screen.findByText('Nenhuma atualização de preços registrada para esta conta.'),
    ).not.toBeNull();
    expect(botao('Atualizar preços').disabled).toBe(false);
  });

  it("⭐ the read switch's 503 shows the SECTION's own copy and disables the start", async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => {
          throw DESLIGADA();
        },
      }),
    );

    expect(await screen.findByText(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON)).not.toBeNull();
    expect(screen.getByText('Atualização de preços indisponível')).not.toBeNull();
    // Never the conta panel's sentence, which a Conectar click toasts on the same page.
    expect(screen.queryByText(/nem salvo/)).toBeNull();
    expect(
      screen.queryByText(MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS]),
    ).toBeNull();
    expect(botao('Atualizar preços').disabled).toBe(true);
    expect(botao('Atualizar preços').title).toBe(MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON);
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });

  it('⚠️ NEAR MISS — a CODELESS 503 is a RetryAlert, and the start stays enabled', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => {
          throw new AmazonBackendError('Falhou.', 503, null);
        },
      }),
    );

    expect(await screen.findByRole('button', { name: 'Tentar novamente' })).not.toBeNull();
    expect(screen.getByText(/HTTP 503/)).not.toBeNull();
    expect(screen.queryByText(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON)).toBeNull();
    expect(botao('Atualizar preços').disabled).toBe(false);
  });

  it('"Tentar novamente" reads the status again', async () => {
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => {
      throw new AmazonBackendError('Falhou.', 503, null);
    });
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));

    fireEvent.click(await screen.findByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  });

  it('⚠️ NEAR MISS — a coded refusal (an unknown conta) is shown WITHOUT "Tentar novamente"', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => {
          throw new AmazonBackendError(
            'Conta da Amazon não encontrada.',
            404,
            CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA,
          );
        },
      }),
    );

    expect(await screen.findByText('Conta da Amazon não encontrada.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).toBeNull();
  });
});

describe('polling', () => {
  it('a live run is polled at the 3-s job cadence', async () => {
    vi.useFakeTimers();
    const status = vi.fn(async () => VIVA);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await avancar(0);
    expect(status).toHaveBeenCalledTimes(1);

    await avancar(3_000);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('⚠️ NEAR MISS — the same run STALLED is not polled', async () => {
    vi.useFakeTimers();
    const status = vi.fn(async () => PARADA);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await avancar(0);
    await avancar(120_000);
    expect(status).toHaveBeenCalledTimes(1);
    // The card is there, but it never claims to be following a run it no longer reads.
    expect(screen.getByText('Lendo os anúncios')).not.toBeNull();
    expect(screen.queryByLabelText(ACOMPANHANDO)).toBeNull();
  });

  it('the read switch is not polled', async () => {
    vi.useFakeTimers();
    const status = vi.fn(async () => {
      throw DESLIGADA();
    });
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await avancar(0);
    await avancar(120_000);
    expect(status).toHaveBeenCalledTimes(1);
  });

  it('⭐ a read that FAILS after a live one stops the polling, and the live spinner with it', async () => {
    vi.useFakeTimers();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>();
    status.mockResolvedValueOnce(VIVA).mockRejectedValue(new AmazonBackendError('x', 503, null));
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await avancar(0);
    expect(status).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText(ACOMPANHANDO)).not.toBeNull();

    await avancar(3_000);
    expect(status).toHaveBeenCalledTimes(2);
    // The query keeps the live summary it read last; polling must not resume from it.
    await avancar(120_000);
    expect(status).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText(ACOMPANHANDO)).toBeNull();
    expect(screen.getByText('Lendo os anúncios')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).not.toBeNull();
  });

  it('⚠️ NEAR MISS — the read switch after a live read stops it too, and says so', async () => {
    vi.useFakeTimers();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>();
    status.mockResolvedValueOnce(VIVA).mockRejectedValue(DESLIGADA());
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    await avancar(0);
    await avancar(3_000);
    expect(status).toHaveBeenCalledTimes(2);
    await avancar(120_000);
    expect(status).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Atualização de preços indisponível')).not.toBeNull();
    // Unlike a codeless failure (above), the card read before goes too: under the
    // switch nothing on it can be acted on, its Cancelar included.
    expect(screen.queryByText('Lendo os anúncios')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar atualização' })).toBeNull();
  });

  /** Open the start dialog and start, under fake timers. */
  async function iniciarComRelogioFalso(): Promise<void> {
    fireEvent.click(botao('Atualizar preços'));
    await avancar(0);
    const dialogo = screen.getByRole('dialog', { name: 'Atualizar preços da conta' });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await avancar(0);
  }

  it('⭐ a start that RE-KICKED a stalled run keeps reading it until it moves again', async () => {
    vi.useFakeTimers();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => PARADA);
    const atualizar = vi.fn(async () => ({ execucaoId: 'exec-falsa', retomada: true }));
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status, atualizarPrecos: atualizar }));
    await avancar(0);
    expect(status).toHaveBeenCalledTimes(1);

    await iniciarComRelogioFalso();
    expect(atualizar).toHaveBeenCalledTimes(1);
    // The re-kick wrote nothing: the re-read after the start still says `parada`.
    expect(status).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Atualização parada')).not.toBeNull();

    // Still followed, with no click: the re-kicked page has not run yet.
    await avancar(3_000);
    expect(status).toHaveBeenCalledTimes(3);

    // The page ran and recorded progress: the card follows the moving run.
    status.mockResolvedValue(VIVA);
    await avancar(3_000);
    expect(status).toHaveBeenCalledTimes(4);
    // TanStack notifies its observers on a timer: let the answer reach the card.
    await vi.waitFor(() => expect(screen.queryByText('Atualização parada')).toBeNull());
    expect(screen.queryByLabelText(ACOMPANHANDO)).not.toBeNull();
  });

  it('⚠️ NEAR MISS — a re-kick that never moves the run stops being read when its window ends', async () => {
    vi.useFakeTimers();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => PARADA);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => ({ execucaoId: 'exec-falsa', retomada: true }),
      }),
    );
    await avancar(0);
    await iniciarComRelogioFalso();

    await avancar(JANELA_RETOMADA_PRECO_AMAZON_MS + 3_000);
    const lidas = status.mock.calls.length;
    expect(lidas).toBeGreaterThan(3);
    await avancar(120_000);
    expect(status).toHaveBeenCalledTimes(lidas);
  });

  it('⚠️ NEAR MISS — a later start whose re-kick could not be queued stops following the stalled run at once', async () => {
    vi.useFakeTimers();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => PARADA);
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>();
    atualizar
      .mockResolvedValueOnce({ execucaoId: 'exec-falsa', retomada: true })
      .mockRejectedValueOnce(
        new AmazonBackendError(
          'Não foi possível enfileirar.',
          503,
          CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
          [],
          'enfileiramento-incerto',
          'exec-falsa',
        ),
      );
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status, atualizarPrecos: atualizar }));
    await avancar(0);

    // The first start re-kicked the run: it is followed inside the window.
    await iniciarComRelogioFalso();
    await avancar(3_000);
    expect(status.mock.calls.length).toBeGreaterThan(2);

    // The second one could not queue its re-kick, so the run stays stalled: the
    // start closes the window the first one opened, though time was left on it.
    await iniciarComRelogioFalso();
    expect(atualizar).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(screen.getByText(MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON)).not.toBeNull(),
    );
    const lidas = status.mock.calls.length;
    await avancar(60_000);
    expect(status).toHaveBeenCalledTimes(lidas);
  });
});

describe('the start', () => {
  it('⭐ the consent starts OFF and is re-armed after a run that lowered prices', async () => {
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>(async () => ({
      execucaoId: 'exec-falsa',
      retomada: false,
    }));
    const status = vi.fn(async () => null);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status, atualizarPrecos: atualizar }));
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    let dialogo = await abrirInicio();
    const consentimento = within(dialogo).getByRole<HTMLInputElement>('checkbox', {
      name: 'Permitir baixar preços',
    });
    expect(consentimento.checked).toBe(false);
    fireEvent.click(consentimento);
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    expect(atualizar).toHaveBeenCalledWith({
      integracaoId: CONTA,
      baixarPreco: true,
      confirmarReducaoEmMassa: false,
    });
    // The status is re-read after the start.
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // Re-opened: unticked again, and a plain start sends `false`.
    dialogo = await abrirInicio();
    expect(
      within(dialogo).getByRole<HTMLInputElement>('checkbox', { name: 'Permitir baixar preços' })
        .checked,
    ).toBe(false);
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(2));
    expect(atualizar).toHaveBeenLastCalledWith({
      integracaoId: CONTA,
      baixarPreco: false,
      confirmarReducaoEmMassa: false,
    });
  });

  it('⭐ a start made while the FIRST read is in flight re-reads with a NEW request and follows the run', async () => {
    // TanStack's `refetch` hands back an in-flight read when the query has no
    // data yet; that read left BEFORE the click, so its "no run" must not win.
    const primeira = adiado();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>();
    status.mockReturnValueOnce(primeira.promessa).mockResolvedValue(VIVA);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => ({ execucaoId: VIVA.execucaoId, retomada: false }),
      }),
    );
    await waitFor(() => expect(status).toHaveBeenCalledTimes(1));

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    // The read from before the click was abandoned, request and all.
    expect(sinalDaLeitura(status, 0)?.aborted).toBe(true);
    expect(sinalDaLeitura(status, 1)?.aborted).toBe(false);
    expect(await screen.findByLabelText(ACOMPANHANDO)).not.toBeNull();

    // Its late "no run" changes nothing: the run stays on the card, followed.
    await act(async () => {
      primeira.resolver(null);
      await primeira.promessa;
    });
    expect(
      screen.queryByText('Nenhuma atualização de preços registrada para esta conta.'),
    ).toBeNull();
    expect(screen.queryByLabelText(ACOMPANHANDO)).not.toBeNull();
  });

  it('⭐ the same holds for a read RE-TRIED after a failure, which has no data either', async () => {
    const retentativa = adiado();
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>();
    status
      .mockRejectedValueOnce(new AmazonBackendError('Falhou.', 503, null))
      .mockReturnValueOnce(retentativa.promessa)
      .mockResolvedValue(VIVA);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => ({ execucaoId: VIVA.execucaoId, retomada: false }),
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    await waitFor(() => expect(status).toHaveBeenCalledTimes(3));
    expect(sinalDaLeitura(status, 1)?.aborted).toBe(true);
    expect(await screen.findByLabelText(ACOMPANHANDO)).not.toBeNull();
    await act(async () => {
      retentativa.resolver(null);
      await retentativa.promessa;
    });
    expect(screen.queryByLabelText(ACOMPANHANDO)).not.toBeNull();
  });

  it('⚠️ NEAR MISS — with NO read in flight, the start re-reads exactly once and aborts nothing', async () => {
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => null);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => ({ execucaoId: 'exec-falsa', retomada: false }),
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(status).toHaveBeenCalledTimes(2);
    expect(sinalDaLeitura(status, 0)?.aborted).toBe(false);
    expect(sinalDaLeitura(status, 1)?.aborted).toBe(false);
  });

  it('⭐ a 409 run-in-progress attaches: re-read, the one-shot notice, NO error card', async () => {
    const emCurso = resumo({ ...VIVA, baixarPreco: true });
    const status = vi.fn<AmazonClient['statusAtualizacaoPrecos']>(async () => null);
    status.mockResolvedValueOnce(null).mockResolvedValue(emCurso);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => {
          throw new AmazonBackendError(
            'Uma atualização de preços desta conta já está em andamento.',
            409,
            CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO,
            [],
            null,
            'exec-falsa',
          );
        },
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    expect(await screen.findByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).not.toBeNull();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    // The card shows the run's STORED options, not the ones just picked.
    expect(
      await screen.findByText(/permitir baixar preços — sim; redução em massa confirmada — não/),
    ).not.toBeNull();
    expect(screen.queryByText(/já está em andamento/)).toBeNull();
    expect(screen.queryByText(MENSAGEM_INICIO_FALHOU_PRECO_AMAZON)).toBeNull();
  });

  it('a 202 `retomada: true` shows the same notice', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => null,
        atualizarPrecos: async () => ({ execucaoId: 'exec-falsa', retomada: true }),
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    expect(await screen.findByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).not.toBeNull();

    // One-shot: its close button dismisses it.
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso' }));
    await waitFor(() =>
      expect(screen.queryByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).toBeNull(),
    );
  });

  it('the one-shot notice goes with the next start', async () => {
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>();
    atualizar
      .mockResolvedValueOnce({ execucaoId: 'exec-falsa', retomada: true })
      .mockResolvedValueOnce({ execucaoId: 'exec-nova', retomada: false });
    renderSecao(
      amazonClientFalso({ statusAtualizacaoPrecos: async () => null, atualizarPrecos: atualizar }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    let dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    expect(await screen.findByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).not.toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // NEAR MISS: a plain fresh claim says nothing of its own, and the old notice
    // no longer describes what just happened.
    dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).toBeNull();
  });

  it('⭐ a start over a STALLED run that claimed a NEW one says the stalled one was replaced', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => PARADA,
        atualizarPrecos: async () => ({ execucaoId: 'exec-nova', retomada: false }),
      }),
    );
    await screen.findByText('Atualização parada');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    expect(await screen.findByText(AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON)).not.toBeNull();
    expect(screen.queryByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — a new run after a LIVE run that was NOT stalled is no replacement: no notice', async () => {
    // The run on the card ended between the read and the click, so the start
    // claimed a new one; nothing stalled was replaced.
    const atualizar = vi.fn(async () => ({ execucaoId: 'exec-nova', retomada: false }));
    renderSecao(
      amazonClientFalso({ statusAtualizacaoPrecos: async () => VIVA, atualizarPrecos: atualizar }),
    );
    await screen.findByText('Lendo os anúncios');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — a new run after an ENDED one is no replacement: no notice', async () => {
    const atualizar = vi.fn(async () => ({ execucaoId: 'exec-nova', retomada: false }));
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.nada }),
        atualizarPrecos: atualizar,
      }),
    );
    await screen.findByText('Concluída');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — a 202 `retomada: false` (a fresh claim) shows no notice', async () => {
    const atualizar = vi.fn(async () => ({ execucaoId: 'exec-falsa', retomada: false }));
    renderSecao(
      amazonClientFalso({ statusAtualizacaoPrecos: async () => null, atualizarPrecos: atualizar }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText(AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON)).toBeNull();
  });

  it('503 `enfileiramento-incerto` re-reads the status and shows its copy', async () => {
    const status = vi.fn(async () => null);
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: status,
        atualizarPrecos: async () => {
          throw new AmazonBackendError(
            'Não foi possível enfileirar.',
            503,
            CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
            [],
            'enfileiramento-incerto',
            'exec-falsa',
          );
        },
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    expect(await screen.findByText(MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON)).not.toBeNull();
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — 503 `fila-desligada` shows ITS own copy', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => null,
        atualizarPrecos: async () => {
          throw new AmazonBackendError(
            'Fila desligada.',
            503,
            CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
            [],
            'fila-desligada',
          );
        },
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    expect(await screen.findByText(MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON)).not.toBeNull();
    expect(screen.queryByText(MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON)).toBeNull();
  });

  it('a failure it does not recognise is logged and shown, never rethrown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bug = new TypeError('não é uma falha da chamada');
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => null,
        atualizarPrecos: async () => {
          throw bug;
        },
      }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));

    expect(await screen.findByText(MENSAGEM_INICIO_FALHOU_PRECO_AMAZON)).not.toBeNull();
    expect(log).toHaveBeenCalledWith('[amazon] início da atualização de preços falhou', bug);
  });
});

describe('the mass-decrease confirmation', () => {
  const PARADA_PELA_REDUCAO = resumo({
    decisao: DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
    baixarPreco: true,
    contagens: { lidos: 3000, enviaveis: 2000, desce: 1800, quedaExcessiva: 2 },
    amostraReducoes: ['SKU-AZUL-P:100>40', 'SKU-ILEGIVEL:1.2.3>4'],
  });

  it('⭐ shows the sample and counts, and calls NOTHING until the confirm is accepted', async () => {
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>(async () => ({
      execucaoId: 'exec-falsa-2',
      retomada: false,
    }));
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => PARADA_PELA_REDUCAO,
        atualizarPrecos: atualizar,
      }),
    );

    expect(await screen.findByText('Redução em massa: nada foi enviado')).not.toBeNull();
    expect(screen.getByText(/baixaria o preço de 1800 de 2000 anúncio\(s\)/)).not.toBeNull();
    expect(screen.getByText(/SKU-AZUL-P: R\$\s100,00 → R\$\s40,00/)).not.toBeNull();
    // An entry the contract's grammar takes but whose price is not a number is
    // shown raw, never with a made-up price.
    expect(screen.getByText('SKU-ILEGIVEL:1.2.3>4')).not.toBeNull();

    // No unknown current price in this run: the sentence does not mention one.
    expect(screen.queryByText(/estão sem o preço atual na Amazon/)).toBeNull();

    fireEvent.click(botao('Confirmar redução em massa'));
    let dialogo = await screen.findByRole('dialog', { name: 'Confirmar redução em massa' });
    // A NEW run re-reads the tables: never "the prices shown will be sent".
    expect(
      within(dialogo).getByText(/vai ler de novo as tabelas de preço da conta/),
    ).not.toBeNull();
    expect(within(dialogo).queryByText(/interrompida/)).toBeNull();
    expect(atualizar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(atualizar).not.toHaveBeenCalled();

    fireEvent.click(botao('Confirmar redução em massa'));
    dialogo = await screen.findByRole('dialog', { name: 'Confirmar redução em massa' });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar e atualizar preços' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    expect(atualizar).toHaveBeenCalledWith({
      integracaoId: CONTA,
      baixarPreco: true,
      confirmarReducaoEmMassa: true,
    });
  });

  it('⚠️ NEAR MISS — the PLAIN start on that same run never confirms the mass decrease', async () => {
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>(async () => ({
      execucaoId: 'exec-falsa-2',
      retomada: false,
    }));
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => PARADA_PELA_REDUCAO,
        atualizarPrecos: atualizar,
      }),
    );
    await screen.findByText('Redução em massa: nada foi enviado');

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('checkbox', { name: 'Permitir baixar preços' }));
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    expect(atualizar).toHaveBeenCalledWith({
      integracaoId: CONTA,
      baixarPreco: true,
      confirmarReducaoEmMassa: false,
    });
  });

  it('⭐ the stop explained counts the listings with no current price, which the stop counts too', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            decisao: DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa,
            baixarPreco: true,
            contagens: { lidos: 3000, enviaveis: 2000, desce: 100, direcaoDesconhecida: 1500 },
          }),
      }),
    );

    expect(
      await screen.findByText(
        /baixaria o preço de 100 de 2000 anúncio\(s\) a enviar \(0 com queda de mais da metade\), e outros 1500 estão sem o preço atual na Amazon \(contados como possível redução\)\. Isso/,
      ),
    ).not.toBeNull();
  });

  it('⚠️ NEAR MISS — a concluded `lotes` run offers no mass-decrease confirmation', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes }),
      }),
    );
    await screen.findByText('Envio em lotes (feed)', { exact: false });
    expect(screen.queryByRole('button', { name: 'Confirmar redução em massa' })).toBeNull();
  });
});

describe('Cancelar', () => {
  /**
   * A concluded `tarefas` run: Cancelar is offered (the superset gate) and it
   * is NOT polled, so every status read the test counts is the section's own.
   */
  const COM_TAREFAS = resumo({ decisao: DECISAO_EXECUCAO_PRECO_AMAZON.tarefas });

  async function cancelarComResposta(
    cancelarAtualizacaoPrecos: AmazonClient['cancelarAtualizacaoPrecos'],
  ): Promise<{ status: ReturnType<typeof vi.fn> }> {
    const status = vi.fn(async () => COM_TAREFAS);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status, cancelarAtualizacaoPrecos }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar atualização' }));
    const dialogo = await screen.findByRole('dialog', { name: 'Cancelar atualização de preços' });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar cancelamento' }));
    return { status };
  }

  it('⭐ "Cancelar atualização" only opens the confirm: nothing is called until it is confirmed', async () => {
    const cancelar = vi.fn<AmazonClient['cancelarAtualizacaoPrecos']>(async () => ({
      execucaoId: 'exec-falsa',
      fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    }));
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => COM_TAREFAS,
        cancelarAtualizacaoPrecos: cancelar,
      }),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar atualização' }));
    let dialogo = await screen.findByRole('dialog', { name: 'Cancelar atualização de preços' });
    expect(cancelar).not.toHaveBeenCalled();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cancelar).not.toHaveBeenCalled();

    // NEAR MISS: the confirm itself calls, exactly once.
    fireEvent.click(botao('Cancelar atualização'));
    dialogo = await screen.findByRole('dialog', { name: 'Cancelar atualização de preços' });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar cancelamento' }));
    expect(await screen.findByText(AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON)).not.toBeNull();
    expect(cancelar).toHaveBeenCalledTimes(1);
  });

  it('an answer `cancelada` says it was cancelled, and the status is re-read', async () => {
    const cancelar = vi.fn<AmazonClient['cancelarAtualizacaoPrecos']>(async () => ({
      execucaoId: 'exec-falsa',
      fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    }));
    const { status } = await cancelarComResposta(cancelar);

    expect(await screen.findByText(AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON)).not.toBeNull();
    expect(cancelar).toHaveBeenCalledWith({ integracaoId: CONTA });
    // The mount's read, then the cancel's own re-read — nothing polls this run.
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('⭐ an answer `cancelada` for ANOTHER run says the cancelled run is not the one shown', async () => {
    await cancelarComResposta(async () => ({
      execucaoId: 'exec-outra',
      fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    }));

    expect(await screen.findByText(AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON)).not.toBeNull();
    expect(screen.queryByText(AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — a LIVE answer of another run says nothing was cancelled, never "já tinha terminado"', async () => {
    await cancelarComResposta(async () => ({
      execucaoId: 'exec-outra',
      fase: FASE_EXECUCAO_PRECO_AMAZON.paginando,
    }));

    expect(await screen.findByText(AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON)).not.toBeNull();
    expect(screen.queryByText(AVISO_NADA_A_INTERROMPER_PRECO_AMAZON)).toBeNull();
  });

  it('⚠️ NEAR MISS — an answer `concluida` says there was nothing to interrupt', async () => {
    await cancelarComResposta(async () => ({
      execucaoId: 'exec-falsa',
      fase: FASE_EXECUCAO_PRECO_AMAZON.concluida,
    }));

    expect(await screen.findByText(AVISO_NADA_A_INTERROMPER_PRECO_AMAZON)).not.toBeNull();
    expect(screen.queryByText(AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON)).toBeNull();
  });

  it('a failed cancel shows its copy IN the confirm and is never rethrown', async () => {
    await cancelarComResposta(async () => {
      throw new AmazonRedeError(new TypeError('Failed to fetch'));
    });

    const dialogo = await screen.findByRole('dialog', { name: 'Cancelar atualização de preços' });
    expect(
      await within(dialogo).findByText('Falha de rede ao contatar o backend da Amazon.'),
    ).not.toBeNull();
  });

  it('a cancel failure it does not recognise is logged, shown, and never rethrown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bug = new TypeError('não é uma falha da chamada');
    await cancelarComResposta(async () => {
      throw bug;
    });

    expect(await screen.findByText(MENSAGEM_CANCELAMENTO_FALHOU_PRECO_AMAZON)).not.toBeNull();
    expect(log).toHaveBeenCalledWith('[amazon] cancelamento da atualização de preços falhou', bug);
  });

  it('⚠️ NEAR MISS — a CANCELLED run with a feed in flight offers no Cancelar', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
            decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
            feedEmCurso: { estado: ESTADO_VEZ_FEED_AMAZON.enviado, idadeMs: 30_000 },
          }),
      }),
    );
    expect(await screen.findByText(/o lote já enviado termina sozinho/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar atualização' })).toBeNull();
  });
});

describe('the run card', () => {
  it('⭐ W8 — a feed in flight, a pending batch and a stalled run are ALL visible, with Cancelar', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            fase: FASE_EXECUCAO_PRECO_AMAZON.decidindo,
            decisao: null,
            parada: true,
            esperaLotesAteMs: AGORA + 3_600_000,
            lotes: [
              lote(0, ESTADO_LOTE_RESUMO_PRECO_AMAZON.concluido),
              lote(1, ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente),
            ],
            feedEmCurso: { estado: ESTADO_VEZ_FEED_AMAZON.enviado, idadeMs: 30_000 },
          }),
      }),
    );

    expect(await screen.findByText('Atualização parada')).not.toBeNull();
    expect(screen.getByText(/há mais de 15 minutos sem progresso/)).not.toBeNull();
    expect(
      screen.getByText(/Lote 2 \(10 anúncio\(s\)\): Aguardando o resultado da Amazon/),
    ).not.toBeNull();
    expect(screen.getByText(/Lote 1 \(10 anúncio\(s\)\): Concluído/)).not.toBeNull();
    expect(
      screen.getByText(/está enviado à Amazon e em processamento\. Cancelar não o interrompe/),
    ).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Cancelar atualização' })).not.toBeNull();
    expect(screen.getByText('Decidindo o envio')).not.toBeNull();
  });

  it('⚠️ NEAR MISS — a feed the ERP is still BUILDING is not "at Amazon", and no cancel promise is made', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            ...VIVA,
            feedEmCurso: { estado: ESTADO_VEZ_FEED_AMAZON.montando, idadeMs: 5_000 },
          }),
      }),
    );

    expect(
      await screen.findByText(
        'Um envio de preços em lote (feed) desta conta está sendo montado pelo ERP.',
      ),
    ).not.toBeNull();
    expect(screen.queryByText(/Cancelar não o interrompe/)).toBeNull();
  });

  it('the stall notice is honest about the 2-h replacement', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => PARADA }));
    expect(
      await screen.findByText(
        /se ela estiver parada há mais de 2 horas, uma nova atualização é iniciada no lugar dela, com as opções escolhidas no diálogo/,
      ),
    ).not.toBeNull();
  });

  it('"Atualizar" on a stalled run re-reads the status', async () => {
    const status = vi.fn(async () => PARADA);
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: status }));
    fireEvent.click(await screen.findByRole('button', { name: 'Atualizar' }));
    await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  });

  it('shows the phase, the decision, the counts and the STORED options of the run', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            decisao: DECISAO_EXECUCAO_PRECO_AMAZON.tarefas,
            baixarPreco: false,
            confirmarReducaoEmMassa: true,
          }),
      }),
    );

    expect(await screen.findByText('Concluída')).not.toBeNull();
    expect(screen.getByText('Decisão: Envio anúncio a anúncio')).not.toBeNull();
    expect(screen.getByText('Anúncios lidos: 120')).not.toBeNull();
    expect(screen.getByText('A enviar: 40 (sobem 25, descem 15)')).not.toBeNull();
    expect(
      screen.getByText(/permitir baixar preços — não; redução em massa confirmada — sim/),
    ).not.toBeNull();
    // Only a run that ended for a reason names one.
    expect(screen.queryByText(/^Motivo:/)).toBeNull();
  });

  it('a run that failed names why', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () =>
          resumo({
            fase: FASE_EXECUCAO_PRECO_AMAZON.falhou,
            decisao: null,
            motivo: MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.semTabelaNormal,
          }),
      }),
    );
    expect(
      await screen.findByText('Motivo: a conta não indica uma tabela de preços normal.'),
    ).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancelar atualização' })).toBeNull();
  });

  it('says that only a whole-conta update clears the two price avisos', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));
    expect(
      await screen.findByText(
        /só se encerram com uma atualização de preços de toda a conta, feita aqui; reenviar o preço de produtos pela lista de produtos não os encerra/,
      ),
    ).not.toBeNull();
  });
});

describe('the contract with the rail', () => {
  it('shows the conta under the title, and names its region after both', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));
    const regiao = await screen.findByRole('region', { name: SECAO });
    expect(within(regiao).getByText(TITULO)).not.toBeNull();
    expect(within(regiao).getByText(NOME)).not.toBeNull();
    // The start lives in the rail now: the card has no button of that name.
    expect(within(regiao).queryByRole('button', { name: 'Atualizar preços' })).toBeNull();
  });

  it('⭐ a request for ANOTHER conta opens nothing; the next one for this conta opens the dialog', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    fireEvent.click(botao('Atualizar preços de outra conta'));
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();

    expect(await abrirInicio()).not.toBeNull();
  });

  it('⚠️ NEAR MISS — a click while the read switch is off opens nothing, even past the disabled button', async () => {
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => {
          throw DESLIGADA();
        },
      }),
    );
    await screen.findByText(MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON);
    expect(botao('Atualizar preços').disabled).toBe(true);
    // The disabled button swallows the click (React drops it on a `disabled`
    // prop), so send the request the way a click in the gap would.
    fireEvent.click(botao('Pedido no intervalo'));
    await act(async () => {});
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('⚠️ NEAR MISS — the same ungated request with the switch ON does open the dialog', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    fireEvent.click(botao('Pedido no intervalo'));
    expect(await screen.findByRole('dialog', { name: 'Atualizar preços da conta' })).not.toBeNull();
  });

  it('⭐ reports the conta as busy while a start is in flight, and free again after it', async () => {
    const inicio = adiado();
    let soltar: () => void = () => {};
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>(
      () =>
        new Promise((resolve) => {
          soltar = () => resolve({ execucaoId: 'exec-falsa', retomada: false });
        }),
    );
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: () => inicio.promessa,
        atualizarPrecos: atualizar,
      }),
    );
    await act(async () => {
      inicio.resolver(null);
      await inicio.promessa;
    });

    const dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(h.bloqueios.at(-1)).toEqual([CONTA, MOTIVO_INICIO_OCUPADO_PRECO_AMAZON]),
    );

    await act(async () => {
      soltar();
    });
    await waitFor(() => expect(h.bloqueios.at(-1)).toEqual([CONTA, null]));
    expect(botao('Atualizar preços').disabled).toBe(false);
  });

  it('⭐ a start SENT asks the rail to keep the conta; opening the dialog and going back does not', async () => {
    const atualizar = vi.fn<AmazonClient['atualizarPrecos']>(async () => ({
      execucaoId: 'exec-falsa',
      retomada: false,
    }));
    renderSecao(
      amazonClientFalso({ statusAtualizacaoPrecos: async () => null, atualizarPrecos: atualizar }),
    );
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');

    let dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(h.acompanhadas).toEqual([]);

    dialogo = await abrirInicio();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Iniciar atualização' }));
    await waitFor(() => expect(atualizar).toHaveBeenCalledTimes(1));
    expect(h.acompanhadas).toEqual([CONTA]);
  });

  it('a cancel SENT asks the rail to keep the conta too', async () => {
    const cancelar = vi.fn<AmazonClient['cancelarAtualizacaoPrecos']>(async () => ({
      execucaoId: VIVA.execucaoId,
      fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada,
    }));
    renderSecao(
      amazonClientFalso({
        statusAtualizacaoPrecos: async () => VIVA,
        cancelarAtualizacaoPrecos: cancelar,
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar atualização' }));
    const dialogo = await screen.findByRole('dialog', { name: 'Cancelar atualização de preços' });
    expect(h.acompanhadas).toEqual([]);
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar cancelamento' }));
    await waitFor(() => expect(cancelar).toHaveBeenCalledTimes(1));
    expect(h.acompanhadas).toEqual([CONTA]);
  });

  it('⭐ tells the rail the conta is free once the card is gone', async () => {
    const { unmount } = renderSecao(null);
    await waitFor(() =>
      expect(h.bloqueios.at(-1)).toEqual([CONTA, MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON]),
    );
    unmount();
    expect(h.bloqueios.at(-1)).toEqual([CONTA, null]);
  });

  it('offers the close button only when the rail passes one, and it calls it', async () => {
    const dispensar = vi.fn();
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }), {
      onDispensar: dispensar,
    });
    fireEvent.click(
      await screen.findByRole('button', { name: `Dispensar atualização de preços de ${NOME}` }),
    );
    expect(dispensar).toHaveBeenCalledTimes(1);
  });

  it('⚠️ NEAR MISS — without the callback there is no close button', async () => {
    renderSecao(amazonClientFalso({ statusAtualizacaoPrecos: async () => null }));
    await screen.findByText('Nenhuma atualização de preços registrada para esta conta.');
    expect(screen.queryByRole('button', { name: /^Dispensar/ })).toBeNull();
  });
});
