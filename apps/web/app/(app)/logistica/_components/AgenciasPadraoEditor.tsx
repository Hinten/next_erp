'use client';

import { useMemo, useState } from 'react';
import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Fieldset,
  Group,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconArrowBackUp, IconTrash } from '@tabler/icons-react';
import { useFormContext } from 'react-hook-form';
import { ufSchema, type AgenciaPadrao } from '@delfrance/schemas';
import { DELETE_MARK, type FieldRenderProps } from '@delfrance/ui';
import type { ShipmentService } from '@delfrance/integrations-freight-br/http-client';
import { useEditorDeletion } from '@/lib/auth/savedDeletion';
import { agencyLabel } from '@/lib/freight/agencyLabel';
import { freightErrorMessage } from '@/lib/freight/errorMessage';
import { useAgenciasDaCidade } from '@/lib/freight/useAgenciasPostagem';
import { useServicosMelhorEnvio } from '@/lib/freight/useServicosMelhorEnvio';
import { rootError, rowError, rowFieldError, validatedIndices } from './editorErrors';

type AgenciaRow = { [K in keyof AgenciaPadrao]?: AgenciaPadrao[K] | null } & {
  [DELETE_MARK]?: boolean;
};

interface Transportadora {
  readonly id: number;
  readonly nome: string;
  /** Any service of the carrier: the agency route resolves the carrier from it. */
  readonly service: number;
}

const UFS = [...ufSchema.options];

function toRows(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/** A stored row that is not an object reads as a blank one instead of crashing the screen. */
function camposDe(row: unknown): AgenciaRow {
  return row !== null && typeof row === 'object' ? (row as AgenciaRow) : {};
}

function transportadorasDe(servicos: readonly ShipmentService[]): Transportadora[] {
  const porId = new Map<number, Transportadora>();
  for (const s of servicos) {
    if (s.company == null || porId.has(s.company.id)) continue;
    porId.set(s.company.id, { id: s.company.id, nome: s.company.name, service: s.id });
  }
  return [...porId.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

/** The message of a failed Melhor Envio read; anything else is a bug and surfaces. */
function mensagemDe(err: unknown): string | null {
  if (err == null) return null;
  const mensagem = freightErrorMessage(err);
  if (mensagem === null) throw err;
  return mensagem;
}

/**
 * Editable rows of `intFrete.agenciasPadrao` — the drop-off agency the store
 * uses, one per carrier, which the label purchase opens with
 * (`escolherAgencia`). Same staged-deletion convention as `HorarioCorteEditor`.
 *
 * The field's `onBlur` is deliberately not forwarded: the form validates on blur,
 * and moving from one input of a half-filled row to the next would report the
 * agency not picked yet. That message then vanished while "Salvar" was being
 * pressed, moving the button from under the pointer and losing the click.
 *
 * Melhor Envio is asked only once the operator enters the editor: stored rows
 * show their saved names, so opening the integration costs no call.
 *
 * `intFreteId` is `null` on the create screen. The lists come through the
 * account's token, which exists only after it is saved and connected.
 */
export function AgenciasPadraoEditor({
  intFreteId,
  ...props
}: FieldRenderProps & { intFreteId: string | null }) {
  if (intFreteId === null) {
    return (
      <Alert color="blue" variant="light">
        Salve e conecte a conta Melhor Envio para escolher as agências de postagem.
      </Alert>
    );
  }
  return <EditorDaConta {...props} intFreteId={intFreteId} />;
}

function EditorDaConta({
  label,
  hint,
  value,
  onChange,
  disabled,
  error,
  errorTree,
  intFreteId,
}: FieldRenderProps & { intFreteId: string }) {
  const { canRemove, mayRemove, newRow } = useEditorDeletion();
  const form = useFormContext();
  const [consultar, setConsultar] = useState(false);
  const { servicos } = useServicosMelhorEnvio(intFreteId, consultar);
  const transportadoras = useMemo(
    () => transportadorasDe(servicos.data?.servicos ?? []),
    [servicos.data],
  );
  const rows = toRows(value);

  const patchRow = (index: number, patch: AgenciaRow) => {
    if (patch[DELETE_MARK] && !mayRemove(rows[index])) return;
    onChange(rows.map((r, i) => (i === index ? { ...camposDe(r), ...patch } : r)));
  };

  function adicionar() {
    setConsultar(true);
    // The store usually posts in its own city: start there, unsaved edits included.
    const origem = (form?.getValues('enderecoDeOrigem') ?? null) as {
      estado?: AgenciaPadrao['uf'] | null;
      cidade?: string | null;
    } | null;
    onChange([
      ...rows,
      newRow<AgenciaRow>({
        companyId: null,
        companyNome: null,
        agenciaId: null,
        agenciaNome: null,
        uf: origem?.estado ?? null,
        cidade: origem?.cidade ?? '',
      }),
    ]);
  }

  // Validation runs on the value with marked rows stripped — see
  // FaixaCepEditor for the index-mapping rationale.
  const errIndices = validatedIndices(rows, DELETE_MARK);
  const falhaServicos = mensagemDe(servicos.error);

  return (
    <Fieldset legend={label} onFocusCapture={() => setConsultar(true)}>
      <Stack gap="sm">
        <Text size="xs" c="dimmed">
          {hint ??
            'Agência onde a loja entrega os pacotes de cada transportadora. A compra da etiqueta já abre com ela; Correios não usa agência.'}
        </Text>
        {rows.length === 0 && (
          <Text size="sm" c="dimmed">
            Nenhuma agência padrão cadastrada.
          </Text>
        )}
        {falhaServicos !== null && (
          <Alert color="orange" variant="light">
            Não foi possível carregar as transportadoras do Melhor Envio: {falhaServicos}
          </Alert>
        )}
        {rows.map((stored, i) => {
          const row = camposDe(stored);
          const marked = row[DELETE_MARK] === true;
          const errIdx = errIndices[i] ?? -1;
          const usadas = new Set(
            rows
              .filter((r, j) => j !== i && camposDe(r)[DELETE_MARK] !== true)
              .map((r) => camposDe(r).companyId),
          );
          return (
            <LinhaAgencia
              key={i}
              numero={i + 1}
              row={row}
              marked={marked}
              disabled={disabled}
              intFreteId={intFreteId}
              consultar={consultar && !marked}
              carregandoTransportadoras={servicos.isFetching}
              transportadoras={transportadoras.filter((t) => !usadas.has(t.id))}
              podeExcluir={canRemove(stored)}
              erro={(campo) => rowFieldError(errorTree, errIdx, campo)}
              erroDaLinha={rowError(errorTree, errIdx)}
              onPatch={(patch) => patchRow(i, patch)}
            />
          );
        })}
        {rootError(errorTree, error) && (
          <Text size="xs" c="red">
            {rootError(errorTree, error)}
          </Text>
        )}
        <Group>
          <Button
            // Inside the ObjectView <form> an untyped button defaults to
            // type="submit" — row management must never submit.
            type="button"
            variant="light"
            size="xs"
            onClick={adicionar}
            disabled={disabled}
          >
            Adicionar agência
          </Button>
        </Group>
      </Stack>
    </Fieldset>
  );
}

function LinhaAgencia({
  numero,
  row,
  marked,
  disabled,
  intFreteId,
  consultar,
  carregandoTransportadoras,
  transportadoras,
  podeExcluir,
  erro,
  erroDaLinha,
  onPatch,
}: {
  numero: number;
  row: AgenciaRow;
  marked: boolean;
  disabled?: boolean;
  intFreteId: string;
  consultar: boolean;
  carregandoTransportadoras: boolean;
  transportadoras: readonly Transportadora[];
  podeExcluir: boolean;
  erro: (campo: keyof AgenciaPadrao) => string | undefined;
  erroDaLinha: string | undefined;
  onPatch: (patch: AgenciaRow) => void;
}) {
  const companyId = row.companyId ?? null;
  const service = transportadoras.find((t) => t.id === companyId)?.service ?? null;
  // One read per city typed, not per keystroke.
  const [cidade] = useDebouncedValue((row.cidade ?? '').trim(), 500);
  const { consulta, assentando } = useAgenciasDaCidade(
    intFreteId,
    service,
    { estado: row.uf ?? null, cidade },
    consultar,
  );
  const agencias = consulta.data?.agencies ?? [];
  const falha = mensagemDe(consulta.error);

  const opcoesTransportadora = transportadoras.map((t) => ({ value: String(t.id), label: t.nome }));
  if (companyId !== null && !opcoesTransportadora.some((o) => o.value === String(companyId))) {
    opcoesTransportadora.unshift({
      value: String(companyId),
      label: row.companyNome ?? `Transportadora ${companyId}`,
    });
  }
  const agenciaId = row.agenciaId ?? null;
  const opcoesAgencia = agencias.map((a) => ({ value: String(a.id), label: agencyLabel(a) }));
  if (agenciaId !== null && !opcoesAgencia.some((o) => o.value === String(agenciaId))) {
    opcoesAgencia.unshift({
      value: String(agenciaId),
      label: row.agenciaNome ?? `Agência ${agenciaId}`,
    });
  }
  /** Another carrier or city makes the chosen agency meaningless. */
  const semAgencia = { agenciaId: null, agenciaNome: null } as const;
  const travado = disabled || marked;

  return (
    <Stack gap={4}>
      <Group align="flex-start" gap="xs" opacity={marked ? 0.45 : 1}>
        <Select
          label="Transportadora"
          aria-label={`Transportadora ${numero}`}
          placeholder={carregandoTransportadoras ? 'Carregando…' : 'Selecione'}
          data={opcoesTransportadora}
          value={companyId === null ? null : String(companyId)}
          onChange={(v) => {
            const t = transportadoras.find((x) => String(x.id) === v);
            if (t && t.id !== companyId) {
              onPatch({ companyId: t.id, companyNome: t.nome, ...semAgencia });
            }
          }}
          disabled={travado}
          error={erro('companyId') ?? erro('companyNome')}
          allowDeselect={false}
          searchable
          w={180}
        />
        <Select
          label="UF"
          aria-label={`UF ${numero}`}
          data={UFS}
          value={row.uf ?? null}
          onChange={(v) => {
            const uf = ufSchema.safeParse(v);
            if (uf.success && uf.data !== row.uf) onPatch({ uf: uf.data, ...semAgencia });
          }}
          disabled={travado}
          error={erro('uf')}
          allowDeselect={false}
          searchable
          w={80}
        />
        <TextInput
          label="Cidade"
          aria-label={`Cidade ${numero}`}
          value={row.cidade ?? ''}
          onChange={(e) => onPatch({ cidade: e.currentTarget.value, ...semAgencia })}
          disabled={travado}
          error={erro('cidade')}
          w={180}
        />
        <Select
          label="Agência"
          aria-label={`Agência ${numero}`}
          placeholder={assentando ? 'Buscando agências…' : 'Selecione a agência'}
          data={opcoesAgencia}
          value={agenciaId === null ? null : String(agenciaId)}
          onChange={(v) => {
            const a = agencias.find((x) => String(x.id) === v);
            // The full label, address included: it is what the purchase shows
            // when Melhor Envio's list cannot be read.
            if (a) onPatch({ agenciaId: a.id, agenciaNome: agencyLabel(a) });
          }}
          disabled={travado}
          error={erro('agenciaId') ?? erro('agenciaNome')}
          nothingFoundMessage="Nenhuma agência encontrada."
          allowDeselect={false}
          searchable
          flex={1}
          miw={280}
        />
        <Box pt={25}>
          {marked ? (
            <Group gap={4} wrap="nowrap">
              <Text size="xs" c="red" fw={500}>
                Será excluída
              </Text>
              <ActionIcon
                type="button"
                variant="subtle"
                aria-label={`Desfazer exclusão da agência ${numero}`}
                onClick={() => onPatch({ [DELETE_MARK]: false })}
                disabled={disabled}
              >
                <IconArrowBackUp size={16} />
              </ActionIcon>
            </Group>
          ) : podeExcluir ? (
            <ActionIcon
              type="button"
              variant="subtle"
              color="red"
              aria-label={`Excluir agência ${numero}`}
              onClick={() => onPatch({ [DELETE_MARK]: true })}
              disabled={disabled}
            >
              <IconTrash size={16} />
            </ActionIcon>
          ) : null}
        </Box>
      </Group>
      {falha !== null && !marked && (
        <Text size="xs" c="orange">
          Não foi possível consultar as agências: {falha}
        </Text>
      )}
      {!marked && !assentando && consulta.data && agencias.length === 0 && (
        <Text size="xs" c="dimmed">
          O Melhor Envio não lista agências desta transportadora aqui. Se ela não usa agência,
          exclua esta linha.
        </Text>
      )}
      {erroDaLinha && (
        <Text size="xs" c="red">
          {erroDaLinha}
        </Text>
      )}
    </Stack>
  );
}
