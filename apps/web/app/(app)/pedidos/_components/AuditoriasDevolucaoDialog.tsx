'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Group, Loader, Modal, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { AuditoriaDevolucao } from '@delfrance/schemas';
import type { AuditoriasLocalizadas, ParAuditoria, RecusaAuditoria } from '@delfrance/data/pedido';
import {
  mensagemDeFalhaDaAuditoria,
  useAuditoriaMarketplace,
} from '@/lib/devolucao/auditoriaMarketplace';
import { AVISO_AUDITORIA_AMAZON } from './AuditoriaDevolucaoDialog';
import { AuditoriaDevolucaoResumo } from './AuditoriaDevolucaoResumo';
import { ItensDaDevolucao } from './ItensDaDevolucao';

/**
 * "Auditar devolução" for devoluções that already exist: ONE window with every
 * devolução of the pedido, each naming its items and holding its own result. There is
 * no question to answer first — a devolução is recognised by its items, not its number.
 */

/** Nothing is scheduled by a failed check here: there may be no audit yet. */
export const AVISO_AUDITORIA_NAO_FEITA = 'Não foi possível auditar a devolução';

export function mensagemDaRecusa(recusa: RecusaAuditoria): string {
  switch (recusa.motivo) {
    case 'pedidoNaoEncontrado':
      return 'Pedido não encontrado.';
    case 'semDevolucao':
      return 'Este pedido não tem devolução vinculada.';
    case 'pedidoDeTroca':
      return 'Este é o pedido de troca. Audite pela venda original.';
    case 'semOrigem':
      return 'Esta devolução não está vinculada a uma venda.';
    case 'devolucaoCancelada':
      return 'A devolução está cancelada.';
    case 'amazon':
      return AVISO_AUDITORIA_AMAZON;
    case 'canalNaoAuditado':
      return 'Auditoria disponível apenas para Mercado Livre e Shopee.';
    case 'operacaoSemAuditoria':
      return recusa.operacaoNome === null
        ? 'A devolução precisa de uma operação com “Auditar devolução no marketplace” ativado.'
        : `Ative “Auditar devolução no marketplace” na operação “${recusa.operacaoNome}” e tente de novo.`;
  }
}

/** Where one check stands. */
type Conferencia =
  | { fase: 'naFila' }
  | { fase: 'consultando' }
  | { fase: 'pronta'; auditoria: AuditoriaDevolucao }
  | { fase: 'falhou'; mensagem: string };

/** A devolução of two sales is two audits, so neither id alone is the key. */
function chaveDoPar(par: Pick<ParAuditoria, 'entradaId' | 'pedidoOrigemId'>): string {
  return `${par.entradaId}/${par.pedidoOrigemId}`;
}

function Secao({
  par,
  mostrarVenda,
  children,
}: {
  par: ParAuditoria;
  mostrarVenda: boolean;
  children: ReactNode;
}) {
  const devolucao = `Devolução ${par.entradaNumero ?? par.entradaId}`;
  const titulo = mostrarVenda
    ? `${devolucao} · Venda ${par.origemNumero ?? par.pedidoOrigemId}`
    : devolucao;
  return (
    <Card withBorder padding="md" component="section" aria-label={titulo}>
      <Stack gap="sm">
        <Stack gap={4}>
          <Title order={3} size="h5">
            {titulo}
          </Title>
          <ItensDaDevolucao itens={par.itens} />
        </Stack>
        {children}
      </Stack>
    </Card>
  );
}

function ResultadoDaConferencia({
  conferencia,
  devolucoesDaVenda,
  auditoriasDaVenda,
}: {
  conferencia: Conferencia;
  devolucoesDaVenda: number;
  auditoriasDaVenda: readonly AuditoriaDevolucao[];
}) {
  switch (conferencia.fase) {
    case 'naFila':
      return (
        <Text size="sm" c="dimmed">
          Aguardando a vez…
        </Text>
      );
    case 'consultando':
      return (
        <Group gap="sm">
          <Loader size="sm" />
          <Text size="sm">Consultando o marketplace…</Text>
        </Group>
      );
    case 'pronta':
      return (
        <AuditoriaDevolucaoResumo
          auditoria={conferencia.auditoria}
          devolucoesDaVenda={devolucoesDaVenda}
          auditoriasDaVenda={auditoriasDaVenda}
        />
      );
    case 'falhou':
      return (
        <Alert color="yellow" title={AVISO_AUDITORIA_NAO_FEITA}>
          {conferencia.mensagem}
        </Alert>
      );
  }
}

export interface AuditoriasDevolucaoDialogProps {
  localizadas: AuditoriasLocalizadas | null;
  conferencias: ReadonlyMap<string, Conferencia>;
  onClose: () => void;
}

export function AuditoriasDevolucaoDialog({
  localizadas,
  conferencias,
  onClose,
}: AuditoriasDevolucaoDialogProps) {
  const candidatas = localizadas?.candidatas ?? [];
  const recusadas = localizadas?.recusadas ?? [];
  const mostrarVenda = new Set([...candidatas, ...recusadas].map((p) => p.pedidoOrigemId)).size > 1;
  const estados = candidatas.map(
    (par): Conferencia => conferencias.get(chaveDoPar(par)) ?? { fase: 'naFila' },
  );
  const faltaAlguma = estados.some((e) => e.fase === 'naFila');
  return (
    <Modal
      opened={localizadas !== null}
      onClose={onClose}
      title="Auditoria da devolução no marketplace"
      size="lg"
      centered
    >
      <Stack gap="md">
        {candidatas.map((par, i) => (
          <Secao key={chaveDoPar(par)} par={par} mostrarVenda={mostrarVenda}>
            <ResultadoDaConferencia
              conferencia={estados[i]!}
              devolucoesDaVenda={par.alvo.devolucoesDaVenda}
              auditoriasDaVenda={estados.flatMap((e, j) =>
                e.fase === 'pronta' && candidatas[j]!.pedidoOrigemId === par.pedidoOrigemId
                  ? [e.auditoria]
                  : [],
              )}
            />
          </Secao>
        ))}
        {recusadas.map((par) => (
          <Secao key={chaveDoPar(par)} par={par} mostrarVenda={mostrarVenda}>
            <Text size="sm" c="dimmed">
              Não auditada: {mensagemDaRecusa(par.recusa)}
            </Text>
          </Secao>
        ))}
        <Group justify="space-between" gap="sm">
          <Text size="xs" c="dimmed" flex={1}>
            {faltaAlguma &&
              'Uma devolução é consultada por vez. Se fechar agora, as que faltam não serão consultadas.'}
          </Text>
          <Button type="button" onClick={onClose}>
            Fechar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

export interface UseAuditoriasDevolucaoPromptResult {
  /**
   * Open the window on every pair and check the candidatas ONE AT A TIME — the
   * marketplaces rate-limit bursts, and one check is already several reads. Resolves
   * when the operator closes it, which also stops the checks that have not started.
   * An expected channel failure is shown in its own section (a notification once the
   * window is closed); anything else closes the
   * window and rejects.
   */
  mostrarAuditorias: (localizadas: AuditoriasLocalizadas) => Promise<void>;
  /** Render once in the view that owns the hook. */
  element: ReactNode;
}

export function useAuditoriasDevolucaoPrompt(): UseAuditoriasDevolucaoPromptResult {
  const { conferir } = useAuditoriaMarketplace();
  const [localizadas, setLocalizadas] = useState<AuditoriasLocalizadas | null>(null);
  const [conferencias, setConferencias] = useState<ReadonlyMap<string, Conferencia>>(new Map());
  // Which opening is current: closing or leaving the page moves it, so the loop stops
  // and a late answer never fills another window.
  const aberturaRef = useRef(0);
  const resolveRef = useRef<(() => void) | null>(null);
  const montadaRef = useRef(false);
  // The check still on the wire, settled either way. A closed window cannot abort it, so
  // the next one waits for it instead of adding a second.
  const emVooRef = useRef<Promise<unknown>>(Promise.resolve());

  const encerrar = useCallback(() => {
    aberturaRef.current += 1;
    const resolve = resolveRef.current;
    resolveRef.current = null;
    resolve?.();
  }, []);

  const fechar = useCallback(() => {
    encerrar();
    setLocalizadas(null);
  }, [encerrar]);

  useEffect(() => {
    montadaRef.current = true;
    return () => {
      montadaRef.current = false;
      encerrar();
    };
  }, [encerrar]);

  const mostrarAuditorias = useCallback(
    (novas: AuditoriasLocalizadas): Promise<void> => {
      // The operator left the page while the devoluções were being looked up.
      if (!montadaRef.current) return Promise.resolve();
      encerrar();
      const abertura = aberturaRef.current;
      const aberta = () => aberturaRef.current === abertura;
      const marcar = (chave: string, conferencia: Conferencia) => {
        if (aberta()) setConferencias((antes) => new Map(antes).set(chave, conferencia));
      };

      async function conferirUma(par: AuditoriasLocalizadas['candidatas'][number]) {
        const chave = chaveDoPar(par);
        marcar(chave, { fase: 'consultando' });
        const resposta = conferir(par.alvo);
        emVooRef.current = Promise.allSettled([resposta]);
        await resposta.then(
          (auditoria) => marcar(chave, { fase: 'pronta', auditoria }),
          (err: unknown) => {
            const mensagem = mensagemDeFalhaDaAuditoria(err);
            if (mensagem === null) throw err;
            if (aberta()) {
              marcar(chave, { fase: 'falhou', mensagem });
              return;
            }
            // Closed while this one was running: it may have left no audit behind, so
            // the operator must still hear that it was not done.
            notifications.show({
              color: 'yellow',
              title: AVISO_AUDITORIA_NAO_FEITA,
              message: `Devolução ${par.entradaNumero ?? par.entradaId}: ${mensagem}`,
              autoClose: 10000,
            });
          },
        );
      }

      async function conferirTodas() {
        await emVooRef.current;
        for (const par of novas.candidatas) {
          if (!aberta()) return;
          await conferirUma(par);
        }
      }

      setConferencias(new Map());
      setLocalizadas(novas);
      return new Promise<void>((resolve, reject) => {
        resolveRef.current = resolve;
        void conferirTodas().catch((err: unknown) => {
          // Nobody waits for a closed window: surface it as an unhandled rejection
          // rather than let it vanish.
          if (!aberta()) throw err;
          reject(err as Error);
          fechar();
        });
      });
    },
    [conferir, encerrar, fechar],
  );

  return {
    mostrarAuditorias,
    element: (
      <AuditoriasDevolucaoDialog
        localizadas={localizadas}
        conferencias={conferencias}
        onClose={fechar}
      />
    ),
  };
}
