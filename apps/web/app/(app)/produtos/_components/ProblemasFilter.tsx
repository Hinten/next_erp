'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Alert, Anchor, Button, Group, Popover, Select, Stack, Text } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import {
  CANAL_PROBLEMA_ANUNCIO_LABELS,
  canalProblemaAnuncioSchema,
  type Produto,
} from '@delfrance/schemas';
import type { RankedFilter, RankedResult } from '@delfrance/ui';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  CHAVE_PRODUTOS_COM_PROBLEMA,
  MAX_PROBLEMAS_LIDOS,
  descreverFiltro,
  escreverFiltro,
  lerFiltro,
  lerProblemasAbertos,
  produtosComProblema,
  type FiltroProblemas,
  type ProblemasDoProduto,
} from '@/lib/problemasAnuncio/filtroProdutos';
import {
  FILTRO_EFEITO_PRINCIPAL,
  OPCOES_FILTRO_EFEITO,
  lerFiltroEfeito,
} from '@/lib/problemasAnuncio/visao';
import { CelulaEfeito } from '../problemas/_components/celulas';

const TODOS_OS_CANAIS = 'todos';
const CANAIS = [
  { value: TODOS_OS_CANAIS, label: 'Todos os canais' },
  ...canalProblemaAnuncioSchema.options.map((value) => ({
    value,
    label: CANAL_PROBLEMA_ANUNCIO_LABELS[value],
  })),
];
const PADRAO: FiltroProblemas = { efeito: FILTRO_EFEITO_PRINCIPAL, canal: null };

function resultado(value: string, produtos: ProblemasDoProduto): RankedResult<Produto> {
  return {
    value,
    ids: [...produtos.keys()],
    columns: [
      {
        key: 'problemaAnuncio',
        label: 'Problema',
        tooltip: 'Problemas abertos nos anúncios deste produto, do mais recente ao mais antigo',
        dependsOn: [],
        renderCell: ({ id }) => (
          <Stack gap={4}>
            {(produtos.get(id) ?? []).map(({ canal, efeito }) => (
              <Group key={`${canal}:${efeito}`} gap={6} wrap="nowrap">
                <CelulaEfeito dados={{ efeito, emAnalise: false }} />
                <Text size="xs" c="dimmed">
                  {CANAL_PROBLEMA_ANUNCIO_LABELS[canal]}
                </Text>
              </Group>
            ))}
          </Stack>
        ),
      },
    ],
  };
}

function ProblemasFilter({
  value,
  onChange,
  publish,
}: Parameters<RankedFilter<Produto>['renderControl']>[0]) {
  const [aberto, setAberto] = useState(false);
  const aplicado = value === undefined ? null : lerFiltro(value);
  const [rascunho, setRascunho] = useState(aplicado ?? PADRAO);

  const consulta = useQuery({
    queryKey: [...CHAVE_PRODUTOS_COM_PROBLEMA, aplicado?.efeito],
    enabled: aplicado !== null,
    queryFn: () => lerProblemasAbertos(getFirebaseFirestore(), aplicado!.efeito),
    // The operator fixes a listing in another tab and comes back to this one.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  const { data, error } = consulta;
  const canal = aplicado?.canal ?? null;
  const publicado = useMemo(() => {
    if (value === undefined) return null;
    // A refused value or a failed read shows no product: every product would
    // read as "all of these have a problem".
    if (lerFiltro(value) === null || (error && !data)) return { value, ids: [], columns: [] };
    return data ? resultado(value, produtosComProblema(data, canal)) : null;
  }, [value, data, error, canal]);
  useEffect(() => {
    publish(publicado);
  }, [publish, publicado]);

  return (
    <Stack gap="xs">
      <Popover
        opened={aberto}
        onChange={setAberto}
        position="bottom-start"
        shadow="md"
        withinPortal
      >
        <Popover.Target>
          <Button
            variant={value ? 'light' : 'default'}
            leftSection={<IconAlertTriangle size={16} />}
            loading={consulta.isLoading}
            aria-expanded={aberto}
            onClick={() => setAberto(!aberto)}
          >
            Problemas de anúncio
          </Button>
        </Popover.Target>
        <Popover.Dropdown>
          <Stack gap="sm" w={280}>
            <Select
              label="Efeito"
              data={[...OPCOES_FILTRO_EFEITO]}
              value={rascunho.efeito}
              onChange={(v) => setRascunho({ ...rascunho, efeito: lerFiltroEfeito(v) })}
              allowDeselect={false}
              // Inline: an option click in a portal closes the popover.
              comboboxProps={{ withinPortal: false }}
            />
            <Select
              label="Canal"
              data={CANAIS}
              value={rascunho.canal ?? TODOS_OS_CANAIS}
              onChange={(v) =>
                setRascunho({
                  ...rascunho,
                  canal: canalProblemaAnuncioSchema.safeParse(v).data ?? null,
                })
              }
              allowDeselect={false}
              comboboxProps={{ withinPortal: false }}
            />
            <Group justify="space-between">
              <Anchor component={Link} href="/produtos/problemas" size="sm">
                Ver motivos
              </Anchor>
              <Button
                size="xs"
                onClick={() => {
                  onChange(escreverFiltro(rascunho));
                  setAberto(false);
                }}
              >
                Aplicar
              </Button>
            </Group>
          </Stack>
        </Popover.Dropdown>
      </Popover>
      {value !== undefined && aplicado === null && (
        <Alert color="red">Filtro de problemas inválido. Ajuste ou remova o filtro.</Alert>
      )}
      {aplicado !== null && error && (
        <Alert color="red" title="Não foi possível carregar os problemas dos anúncios">
          {error.message}
        </Alert>
      )}
      {aplicado !== null && data?.length === MAX_PROBLEMAS_LIDOS && (
        <Alert color="yellow">
          Há problemas demais para mostrar de uma vez: a lista traz só os{' '}
          {MAX_PROBLEMAS_LIDOS.toLocaleString('pt-BR')} mais recentes. Escolha um efeito.
        </Alert>
      )}
    </Stack>
  );
}

/** The products table's "Problemas de anúncio": only products with an open problem, newest first. */
export const filtroDeProblemas: RankedFilter<Produto> = {
  key: 'problemas',
  label: 'Problemas de anúncio',
  afterColumn: 'nomeLink',
  formatValue: descreverFiltro,
  // Keyed by the value, so removing the chip also resets the draft.
  renderControl: (props) => <ProblemasFilter key={props.value ?? 'off'} {...props} />,
};
