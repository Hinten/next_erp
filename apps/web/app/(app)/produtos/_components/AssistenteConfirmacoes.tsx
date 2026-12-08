'use client';

import { Accordion, SimpleGrid, Stack, Textarea, TextInput } from '@mantine/core';
import { DecimalInput } from '@delfrance/ui';
import type { ProdutoAssistenteRequest } from '@delfrance/schemas';
import { CollectionSelect } from '@/components/collection-select/CollectionSelect';
import { categoriaCollection } from '@/lib/data/categoriaCollection';
import { CAMPOS_ASSISTENTE } from '@/lib/produtos/assistente/rascunho';

type Confirmados = NonNullable<ProdutoAssistenteRequest['confirmados']>;

const MEDIDAS = [
  'pesoLiquidoKg',
  'pesoBrutoKg',
  'alturaCm',
  'larguraCm',
  'profundidadeCm',
] as const;

export function AssistenteConfirmacoes({
  valores,
  onChange,
}: {
  valores: Confirmados;
  onChange: (value: Confirmados) => void;
}) {
  return (
    <Accordion variant="contained">
      <Accordion.Item value="confirmados">
        <Accordion.Control>Confirmar dados do produto</Accordion.Control>
        <Accordion.Panel>
          <Stack gap="xs">
            <Textarea
              label="Outros fatos confirmados"
              description="Ex.: composição, conteúdo da embalagem, modelo e cuidados de uso."
              value={valores.observacoes ?? ''}
              maxLength={2000}
              onChange={(event) =>
                onChange({ ...valores, observacoes: event.currentTarget.value || undefined })
              }
            />
            <TextInput
              label="Marca confirmada"
              maxLength={255}
              value={valores.marca ?? ''}
              onChange={(e) => onChange({ ...valores, marca: e.currentTarget.value || undefined })}
            />
            <CollectionSelect
              collection={categoriaCollection}
              labelField="nome"
              fieldName="assistente.categoria"
              label="Categoria confirmada"
              value={valores.categoriaProdutoOuterRef}
              onChange={(ref) =>
                onChange({
                  ...valores,
                  categoriaProdutoOuterRef: typeof ref === 'string' ? ref : undefined,
                })
              }
            />
            <SimpleGrid cols={{ base: 1, xs: 2 }}>
              {MEDIDAS.map((campo) => (
                <DecimalInput
                  key={campo}
                  label={`${CAMPOS_ASSISTENTE[campo].rotulo} confirmado`}
                  value={valores[campo] ?? null}
                  min={0}
                  onChange={(valor) => onChange({ ...valores, [campo]: valor })}
                />
              ))}
            </SimpleGrid>
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
