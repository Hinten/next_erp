'use client';

import { Button, Alert, Group, Modal, Stack, Text, Textarea, JsonInput } from '@mantine/core';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { consoleApi, errorMessage, type Proposal } from '@/lib/erp-mcp/console';
import { object } from './presentation';

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return object(value) ? value : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
const schema = z.object({
  fields: z.array(z.string()),
  json: z.string().refine((text) => !!parseObject(text), 'Confira o formato dos dados.'),
});

const labels: Record<string, string> = {
  nome: 'Nome',
  descricao: 'Descrição',
  titulo: 'Título',
  title: 'Título',
  sku: 'SKU',
  marca: 'Marca',
  motivo: 'Motivo',
  observacoes: 'Observações',
  gtin: 'GTIN',
  codFornecedor: 'Código no fornecedor',
  metaDescricao: 'Descrição para buscas',
};

// The server accepts either a new product, a patch under alteracoes (with its
// extraData), or another tool's flat input. Never promote fields out of a patch.
function splitInput(input: Proposal['input']) {
  const fields: { path: string[]; key: string; value: string }[] = [];
  function remaining(data: Proposal['input'], path: string[]): Proposal['input'] {
    const entries: [string, unknown][] = [];
    for (const [key, value] of Object.entries(data)) {
      if (Object.hasOwn(labels, key) && typeof value === 'string')
        fields.push({ path, key, value });
      else if ((key === 'alteracoes' || key === 'extraData') && object(value))
        entries.push([key, remaining(value, [...path, key])]);
      else entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }
  const structured = remaining(input, []);
  return { fields, structured };
}

/** Expose editable copy directly. Keep nested structured inputs available to advanced reviewers. */
export function EditProposal({
  proposal,
  onResult,
  onClose,
}: {
  proposal: Proposal;
  onResult: (next: Proposal) => void;
  onClose: () => void;
}) {
  const { fields, structured } = splitInput(proposal.input);
  const {
    control,
    handleSubmit,
    setError,
    formState: { isDirty },
  } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      fields: fields.map(({ value }) => value),
      json: JSON.stringify(structured, null, 2),
    },
  });
  const save = useMutation({
    mutationFn: (next: Proposal['input']) => consoleApi.edit(proposal, next),
    onSuccess: (next) => {
      onResult(next);
      onClose();
    },
    retry: false,
  });
  return (
    <Modal opened onClose={onClose} title="Editar proposta" size="lg" closeOnClickOutside={false}>
      <form
        onSubmit={handleSubmit((v) => {
          const patch = parseObject(v.json);
          if (!patch) return;
          for (const [index, { path, key }] of fields.entries()) {
            let target = patch;
            for (const parent of path) {
              const nested = target[parent];
              if (!object(nested)) {
                setError('json', { message: 'Mantenha o grupo de campos ' + parent + '.' });
                return;
              }
              target = nested;
            }
            if (Object.hasOwn(target, key)) {
              setError('json', {
                message: 'Edite o campo ' + labels[key] + ' no formulário acima.',
              });
              return;
            }
            target[key] = v.fields[index];
          }
          save.mutate(patch);
        })}
      >
        <Stack>
          <Text size="sm">
            Ao salvar, o ERP valida os dados e cria uma nova prévia para revisão. As confirmações
            anteriores serão descartadas.
          </Text>
          {fields.map(({ key, path }, i) => (
            <Controller
              key={[...path, key].join('.')}
              name={`fields.${i}`}
              control={control}
              render={({ field }) => (
                <Textarea {...field} label={labels[key]} autosize minRows={1} maxRows={10} />
              )}
            />
          ))}
          {Object.keys(structured).length > 0 && (
            <Controller
              name="json"
              control={control}
              render={({ field, fieldState }) => (
                <JsonInput
                  {...field}
                  label="Dados estruturados"
                  description="Mantenha os identificadores e o formato dos campos."
                  error={fieldState.error?.message}
                  minRows={6}
                  maxRows={16}
                  autosize
                />
              )}
            />
          )}
          {save.isError && <Alert color="red">{errorMessage(save.error)}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose} disabled={save.isPending}>
              Cancelar
            </Button>
            <Button
              type="submit"
              loading={save.isPending}
              disabled={!isDirty && proposal.status === 'review'}
            >
              Gerar nova prévia
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
