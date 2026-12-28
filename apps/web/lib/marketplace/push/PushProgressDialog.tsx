'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import {
  Alert,
  Badge,
  Box,
  Button,
  Group,
  List,
  Loader,
  Modal,
  ScrollArea,
  Stack,
  Text,
} from '@mantine/core';

import type { Integracao, IntegracaoTipo } from '@delfrance/schemas';
import { IntegracaoBadge } from '@/components/IntegracaoBadge';
import { integracaoRowStyle } from '@/lib/integracoes/cor';

import { type AcompanhamentoDoEnvio, useAcompanhamento } from './acompanhamento';
import type { PushOutcome, PushRowBase } from './types';

/**
 * The shared produto-push progress dialog — the port of the legacy
 * `EnviarEstoqueDialog` (`.old/lib/produtos/pages/enviarEstoqueDialog.dart`)
 * and `EnviarPrecoDialog` (`.old/lib/produtos/pages/produtoTableView.dart:466-1136`),
 * which were the same non-dismissible dialog rendering one live row per
 * (produto × marketplace) with a different verb in the title.
 *
 * Kept from the legacy: the per-row colour progression, the
 * `erro ?? message ?? "Enviado com sucesso"` title expression, the
 * subtitle naming the integração and the produto with its two fallbacks, the
 * non-dismissible-while-running behaviour, and the Cancelar → Fechar button flip.
 *
 * Added: each row is painted in its integração's registered `cor` (edge, faint
 * background and name badge), so one channel's rows can be found at a glance in
 * a run over several. ⚠️ That colour says WHERE, never HOW IT WENT: the outcome
 * badge keeps its own fixed colours, whatever the conta's colour is.
 *
 * Deliberately NOT kept: closing mid-run used to pop the dialog and leave the
 * streams running detached, with no user-visible record. Here Cancelar aborts,
 * and the dialog stays open to say what did and did not happen — already
 * dispatched work may have reached the channel, and pretending otherwise would
 * be worse than the wait.
 *
 * Also added: `acompanhar`, for a channel that only QUEUES. Once the run is over
 * the dialog can already be closed, and while it stays open its pending rows turn
 * into Enviado / Pulado / Erro by themselves (`acompanhamento.ts`).
 *
 * ⚠️ The caller mounts this fresh per run (a `key` on the parent). That is what
 * re-arms `opcao` — the operator's per-run tick — to its safe default every
 * time instead of remembering the last choice. There is no reset effect, on
 * purpose: an effect can be skipped, a remount cannot.
 */

// ⚠️ `enfileirado` has its OWN colour and label, never `enviado`'s: the route
// that answers it sent nothing (see `PushOutcome`), so a green "Enviado" badge
// would claim the store already shows the number.
const COR: Record<PushOutcome, string> = {
  enviado: 'green',
  enfileirado: 'blue',
  pulado: 'yellow',
  falha: 'red',
  'nao-tentado': 'gray',
};

const ROTULO: Record<PushOutcome, string> = {
  enviado: 'Enviado',
  enfileirado: 'Enfileirado',
  pulado: 'Pulado',
  falha: 'Erro',
  'nao-tentado': 'Não tentado',
};

/** How many rows of each outcome the summary line counts. */
export interface ResumoDoEnvio {
  readonly enviados: number;
  readonly enfileirados: number;
  readonly pulados: number;
  readonly falhas: number;
}

/**
 * The summary line under the title, e.g. `Enviados 1 · Pulados 0 · Falhas 0`.
 *
 * ⚠️ `Enfileirados N` appears ONLY when N > 0, so a run with no queued row keeps
 * the exact text it always had — the e2e specs pin it byte for byte
 * (`e2e/produtos-shopee-acoes.vendas.e2e.spec.ts`). Queued rows are counted
 * apart from the sent ones, never folded into `Enviados`: nothing was sent yet.
 */
export function linhaDeResumoDoEnvio(resumo: ResumoDoEnvio, rotuloSucessoPlural: string): string {
  return [
    `${rotuloSucessoPlural} ${String(resumo.enviados)}`,
    ...(resumo.enfileirados > 0 ? [`Enfileirados ${String(resumo.enfileirados)}`] : []),
    `Pulados ${String(resumo.pulados)}`,
    `Falhas ${String(resumo.falhas)}`,
  ].join(' · ');
}

type Fase = 'confirmar' | 'enviando' | 'terminado';

export interface PushProgressDialogProps<Row extends PushRowBase, Opcao> {
  opened: boolean;
  onClose: () => void;
  /** Modal title, e.g. "Enviando estoque para os marketplaces". */
  titulo: string;
  /** Confirm-button label, e.g. "Enviar estoque". Also the e2e handle. */
  rotuloAcao: string;
  /** `data-testid` prefix for the result rows, e.g. `envio-estoque-row-`. */
  testIdPrefix: string;
  /** Sentence shown before the run starts. */
  descricao: ReactNode;
  /**
   * Pre-run warnings, rendered under {@link descricao} on the confirm step —
   * today the channels in this selection that will be skipped, and why (#1430).
   *
   * ⚠️ A sibling rather than part of `descricao`, which is rendered inside a
   * Mantine `<Text>` (a `<p>`): an `<Alert>` in there is invalid nesting.
   */
  avisos?: ReactNode;
  /** How many produtos the run covers — gates the confirm button. */
  totalAlvos: number;
  /** The per-run option's SAFE default. A remount is what re-arms it. */
  opcaoInicial: Opcao;
  /** The option widget (a Checkbox today), wired to the dialog's own state. */
  renderOpcao: (valor: Opcao, definir: (proximo: Opcao) => void) => ReactNode;
  /**
   * The integrações the rows may name, by id — only for their colour and tipo.
   *
   * An id that is absent (still loading, failed read, deleted conta) renders a
   * neutral row: the name on the row comes from the run, not from here. Required
   * so that a dialog which forgets it fails to compile instead of going grey.
   */
  integracoesPorId: ReadonlyMap<string, Pick<Integracao, 'cor' | 'tipo'>>;
  /** Run it. Reports incrementally through `onProgress`. */
  executar: (
    opcao: Opcao,
    signal: AbortSignal,
    onProgress: (rows: Row[]) => void,
  ) => Promise<{ rows: Row[]; cancelado: boolean }>;
  /**
   * Extra trailing detail on a row's subtitle (e.g. the price actually sent).
   * Appended as is, so it brings its own leading ` · `.
   */
  detalheLinha?: (row: Row) => ReactNode;
  /**
   * Wording for the SUCCESS outcome, singular and plural — "Enviado"/"Enviados"
   * by default.
   *
   * ⚠️ Only the wording is overridable, never the outcome vocabulary itself:
   * every channel backend answers in the same five `PushOutcome` values, and the
   * badge colours carry the same meaning whatever the operation. A pause run
   * reading "Enviado" would be the one place this shared dialog lies about what
   * it just did. It renames `enviado` alone — `enfileirado` keeps its own label.
   */
  rotuloSucesso?: { singular: string; plural: string };
  /**
   * Follow the rows this run only queued until each has its result
   * (`acompanhamento.ts`). Absent, or for a row it does not claim, nothing changes:
   * "Enfileirado" is then the dialog's last word.
   */
  acompanhar?: AcompanhamentoDoEnvio<Row>;
}

export function PushProgressDialog<Row extends PushRowBase, Opcao>({
  opened,
  onClose,
  titulo,
  rotuloAcao,
  testIdPrefix,
  descricao,
  avisos,
  totalAlvos,
  opcaoInicial,
  renderOpcao,
  integracoesPorId,
  executar,
  detalheLinha,
  rotuloSucesso,
  acompanhar,
}: PushProgressDialogProps<Row, Opcao>) {
  const rotulos: Record<PushOutcome, string> =
    rotuloSucesso == null ? ROTULO : { ...ROTULO, enviado: rotuloSucesso.singular };
  const [fase, setFase] = useState<Fase>('confirmar');
  const [rows, setRows] = useState<Row[]>([]);
  const [cancelado, setCancelado] = useState(false);
  const [opcao, setOpcao] = useState<Opcao>(opcaoInicial);
  /** Set when the RUN itself broke, as opposed to a listing failing. */
  const [erro, setErro] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // No reset effect — see the module doc: the parent mounts this fresh per run,
  // so the initial state above IS the reset. All this effect owns is the abort
  // on unmount, so a route change mid-run can never leave a run writing state
  // into a dead component.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
    },
    [],
  );

  const terminal = fase === 'terminado';
  const espera = useAcompanhamento({ ativo: terminal, rows, setRows, acompanhar });

  async function iniciar() {
    const controller = new AbortController();
    abortRef.current = controller;
    setFase('enviando');
    try {
      const res = await executar(opcao, controller.signal, setRows);
      setRows(res.rows);
      setCancelado(res.cancelado);
    } catch (err) {
      // Without this the run ended as an unhandled rejection while the dialog
      // flipped to `terminado` showing "Enviados 0 · Pulados 0 · Falhas 0" and
      // no rows — telling the operator NOTHING happened, when what actually
      // happened is that the run broke. Not hypothetical: the providers
      // deliberately rethrow anything that is not a known channel error, and the
      // integração read is a live Firestore query that can reject with a
      // `FirebaseError` (offline, permission) before a single row exists.
      setErro(err instanceof Error ? err.message : 'Falha inesperada no envio.');
      // A FirebaseError is expected here and is fully reported above. Anything
      // else is a coding bug and still surfaces (repo rule 6) — but now the
      // operator sees it too, instead of a silent all-zeros summary.
      if (!(err instanceof FirebaseError)) throw err;
    } finally {
      setFase('terminado');
      abortRef.current = null;
    }
  }

  const resumo: ResumoDoEnvio = {
    enviados: rows.filter((r) => r.outcome === 'enviado').length,
    enfileirados: rows.filter((r) => r.outcome === 'enfileirado').length,
    pulados: rows.filter((r) => r.outcome === 'pulado').length,
    falhas: rows.filter((r) => r.outcome === 'falha').length,
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={titulo}
      size="lg"
      // Non-dismissible while running — the legacy `barrierDismissible: false`.
      closeOnEscape={terminal || fase === 'confirmar'}
      closeOnClickOutside={terminal || fase === 'confirmar'}
      withCloseButton={terminal || fase === 'confirmar'}
    >
      <Stack gap="sm">
        {fase === 'confirmar' && (
          <>
            <Text size="sm">{descricao}</Text>
            {avisos}
            {renderOpcao(opcao, setOpcao)}
          </>
        )}

        {fase !== 'confirmar' && (
          <Group gap="sm">
            {!terminal && <Loader size="xs" />}
            <Text size="sm" fw={500}>
              {linhaDeResumoDoEnvio(resumo, rotuloSucesso?.plural ?? 'Enviados')}
            </Text>
          </Group>
        )}

        {espera.seguindo && (
          <Text size="xs" c="dimmed">
            {acompanhar?.aviso} Você pode fechar esta janela: os envios continuam.
            {espera.falhou && ' Não foi possível consultar o resultado agora; tentando de novo.'}
          </Text>
        )}

        {espera.pendentes > 0 && !espera.seguindo && (
          <Alert color="blue" variant="light">
            <Stack gap="xs" align="flex-start">
              <Text size="sm">
                Ainda sem resultado para {String(espera.pendentes)} envio(s). Eles podem continuar
                na fila: fechar esta janela não os cancela.
              </Text>
              <Button size="xs" variant="light" onClick={espera.continuar}>
                Continuar acompanhando
              </Button>
            </Stack>
          </Alert>
        )}

        {cancelado && (
          <Alert color="yellow" variant="light">
            Execução cancelada — os itens já processados foram concluídos.
          </Alert>
        )}

        {erro != null && (
          <Alert color="red" variant="light" title="O envio foi interrompido">
            {erro}
            {rows.length > 0 && ' Os itens listados abaixo já haviam sido processados.'}
          </Alert>
        )}

        {rows.length > 0 && (
          <ScrollArea.Autosize mah={360}>
            <List
              spacing="xs"
              size="sm"
              listStyleType="none"
              // Mantine shrink-wraps an item to its text, which would leave the
              // painted rows with a ragged right edge.
              styles={{ itemWrapper: { width: '100%' }, itemLabel: { width: '100%' } }}
            >
              {rows.map((row) => (
                // The test id keys off `row.key`, not `produtoId`: rows are
                // LISTING-scoped, so one produto can legitimately produce
                // several, and a produto-scoped id would make every Playwright
                // locator ambiguous exactly when the output matters most.
                <List.Item key={row.key} data-testid={`${testIdPrefix}${row.key}`}>
                  <LinhaDoEnvio
                    row={row}
                    rotulo={rotulos[row.outcome]}
                    integracao={
                      row.integracaoId === null ? undefined : integracoesPorId.get(row.integracaoId)
                    }
                    detalhe={detalheLinha?.(row)}
                    aguardando={espera.seguindo && acompanhar?.pendente(row) === true}
                  />
                </List.Item>
              ))}
            </List>
          </ScrollArea.Autosize>
        )}

        <Group justify="flex-end">
          {fase === 'confirmar' && (
            <>
              <Button variant="default" onClick={onClose}>
                Cancelar
              </Button>
              <Button onClick={() => void iniciar()} disabled={totalAlvos === 0}>
                {rotuloAcao}
              </Button>
            </>
          )}
          {fase === 'enviando' && (
            <Button
              variant="default"
              onClick={() => {
                abortRef.current?.abort();
                setCancelado(true);
              }}
            >
              Cancelar
            </Button>
          )}
          {terminal && <Button onClick={onClose}>Fechar</Button>}
        </Group>
      </Stack>
    </Modal>
  );
}

/** One listing's result, painted in the colour of the integração it went to. */
function LinhaDoEnvio({
  row,
  rotulo,
  integracao,
  detalhe,
  aguardando,
}: {
  row: PushRowBase;
  rotulo: string;
  integracao: Pick<Integracao, 'cor' | 'tipo'> | undefined;
  detalhe: ReactNode;
  /** Its result is being asked for. */
  aguardando: boolean;
}) {
  const cores = integracaoRowStyle(integracao?.cor);
  return (
    <Box
      px="xs"
      py={6}
      style={{
        // Longhands, and the neutral edge keeps the same width: rows stay
        // aligned whether or not their conta has a colour.
        borderInlineStartWidth: 4,
        borderInlineStartStyle: 'solid',
        borderInlineStartColor: cores?.bar ?? 'var(--mantine-color-default-border)',
        backgroundColor: cores?.tint,
        borderRadius: 'var(--mantine-radius-sm)',
      }}
    >
      <Group gap="xs" align="flex-start" wrap="nowrap">
        <Badge color={COR[row.outcome]} variant="light" miw={104} style={{ flexShrink: 0 }}>
          {rotulo}
        </Badge>
        {aguardando && <Loader size={16} mt={2} aria-label="Aguardando o resultado" />}
        {/* `minWidth: 0` lets a long conta name shrink to an ellipsis. */}
        <Stack gap={4} style={{ minWidth: 0 }}>
          {/* Legacy: `erro ?? message ?? "Enviado com sucesso"`. */}
          <Text size="sm" style={{ userSelect: 'text' }}>
            {row.mensagem || 'Enviado com sucesso'}
          </Text>
          <Group gap={6}>
            <IntegracaoBadge
              nome={row.integracaoNome ?? 'Integração desconhecida'}
              tipo={(integracao?.tipo as IntegracaoTipo | undefined) ?? null}
              cor={integracao?.cor}
            />
            <Text size="xs" c="dimmed">
              {row.produtoNome ?? 'Produto desconhecido'}
              {row.anuncioId != null && ` · ${row.anuncioId}`}
              {detalhe}
            </Text>
          </Group>
        </Stack>
      </Group>
    </Box>
  );
}
