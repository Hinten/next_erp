'use client';

import { useMemo, useState } from 'react';
import { Group, SegmentedControl, Select, Stack } from '@mantine/core';
import { useSessionStorage } from '@mantine/hooks';
import { PERM } from '@delfrance/auth';
import {
  SITUACAO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO_LABELS,
  problemaAnuncioMeta,
  problemaAnuncioSchema,
  situacaoProblemaAnuncioSchema,
  type CollectionMetadata,
  type ProblemaAnuncio,
  type SituacaoProblemaAnuncio,
} from '@delfrance/schemas';
import { TableView, type ActionConfig, type VirtualColumn } from '@delfrance/ui';
import { usePermission } from '@/lib/auth';
import { problemaAnuncioCollection } from '@/lib/data/problemaAnuncioCollection';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  OPCOES_FILTRO_EFEITO,
  lerFiltroEfeito,
  predicadoDoEfeito,
} from '@/lib/problemasAnuncio/visao';
import {
  CelulaAnuncio,
  CelulaConta,
  CelulaEfeito,
  CelulaMotivo,
  CelulaProduto,
} from './_components/celulas';
import { FiltroDeCodigo, FiltroDeConta } from './_components/filtros';
import { useIgnorarProblemas } from './_components/useIgnorarProblemas';
import { useReverificarProblemas } from './_components/useReverificarProblemas';

const COLUNAS = [
  'produto',
  'canal',
  'conta',
  'anuncio',
  'oQueHouve',
  'motivo',
  'prazo',
  'detectadoEm',
];

/** Fields the virtual columns already show, or that mean nothing on screen. */
const CAMPOS_ESCONDIDOS = Object.fromEntries(
  [
    'contaId',
    'anuncioId',
    'produtoId',
    'produtoNome',
    'sku',
    'linkDocId',
    'efeito',
    'codigos',
    'problemas',
    'motivoLido',
    'emAnalise',
    'situacao',
    'ignorado',
    'expiraEm',
  ].map((campo) => [campo, { hidden: true }]),
);

const SITUACOES = situacaoProblemaAnuncioSchema.options.map((value) => ({
  value,
  label: `${SITUACAO_PROBLEMA_ANUNCIO_LABELS[value]}s`,
}));

/** The collection's own query with another `situacao`: same shape, same index. */
function metaDaSituacao(situacao: SituacaoProblemaAnuncio): CollectionMetadata {
  const { defaultQuery } = problemaAnuncioMeta;
  if (!defaultQuery) return problemaAnuncioMeta;
  return {
    ...problemaAnuncioMeta,
    defaultQuery: { ...defaultQuery, where: [{ field: 'situacao', value: situacao }] },
  };
}

export default function ProblemasDeAnunciosPage() {
  const db = getFirebaseFirestore();
  const { allowed: podeEscrever } = usePermission(PERM.produto.write);
  const [situacao, setSituacao] = useState<SituacaoProblemaAnuncio>(
    SITUACAO_PROBLEMA_ANUNCIO.aberto,
  );
  // Kept for the tab: the operator opens a produto, fixes it and comes back.
  const [efeitoGuardado, setEfeito] = useSessionStorage<string>({
    key: 'problemas-anuncio-efeito',
    defaultValue: '',
    getInitialValueInEffect: false,
  });
  const efeito = lerFiltroEfeito(efeitoGuardado);
  const { rows, byId, status } = useIntegracoes(db);
  const { ignorar, reabrir, element } = useIgnorarProblemas();
  const reverificar = useReverificarProblemas();

  const meta = useMemo(() => metaDaSituacao(situacao), [situacao]);
  const colunas = useMemo<VirtualColumn<ProblemaAnuncio>[]>(
    () => [
      {
        key: 'produto',
        label: 'Produto',
        dependsOn: ['produtoId', 'produtoNome', 'sku'],
        renderCell: ({ data }) => <CelulaProduto dados={data} />,
      },
      {
        key: 'conta',
        label: 'Conta',
        dependsOn: ['contaId'],
        renderCell: ({ data }) => (
          <CelulaConta contaId={data.contaId} integracoes={{ byId, status }} />
        ),
        filter: {
          field: 'contaId',
          renderFilter: (props) => <FiltroDeConta {...props} integracoes={{ rows, status }} />,
          formatValue: (value) => byId.get(String(value))?.nome ?? String(value),
        },
      },
      {
        key: 'anuncio',
        label: 'Anúncio',
        dependsOn: ['canal', 'contaId', 'anuncioId'],
        renderCell: ({ data }) => <CelulaAnuncio dados={data} conta={byId.get(data.contaId)} />,
      },
      {
        key: 'oQueHouve',
        label: 'Efeito',
        dependsOn: ['efeito', 'emAnalise'],
        renderCell: ({ data }) => <CelulaEfeito dados={data} />,
      },
      {
        key: 'motivo',
        label: 'Motivo e o que fazer',
        dependsOn: ['canal', 'efeito', 'problemas', 'motivoLido', 'ignorado'],
        renderCell: ({ data }) => <CelulaMotivo dados={data} />,
        filter: {
          field: 'codigos',
          label: 'Código do problema',
          renderFilter: (props) => <FiltroDeCodigo {...props} />,
          formatValue: String,
        },
      },
    ],
    [rows, byId, status],
  );

  const acoes: ActionConfig<ProblemaAnuncio>[] = [];
  if (reverificar && situacao !== SITUACAO_PROBLEMA_ANUNCIO.resolvido) acoes.push(reverificar);
  if (podeEscrever && situacao === SITUACAO_PROBLEMA_ANUNCIO.aberto) acoes.push(ignorar);
  if (podeEscrever && situacao === SITUACAO_PROBLEMA_ANUNCIO.ignorado) acoes.push(reabrir);

  return (
    <Stack>
      {element}
      <Group align="flex-end">
        <SegmentedControl
          aria-label="Situação"
          data={SITUACOES}
          value={situacao}
          onChange={(v) => setSituacao(situacaoProblemaAnuncioSchema.parse(v))}
        />
        <Select
          label="Efeito"
          data={[...OPCOES_FILTRO_EFEITO]}
          value={efeito}
          onChange={(v) => setEfeito(v ?? '')}
          allowDeselect={false}
          w={280}
        />
      </Group>
      <TableView
        // A remount drops the selection: rows picked in one list must not reach
        // an action offered in another.
        key={`${situacao}:${efeito}`}
        title="Problemas de anúncios"
        description="Anúncios parados, penalizados, removidos ou com erro no Mercado Livre, na Shopee e na Amazon."
        schema={problemaAnuncioSchema}
        collection={problemaAnuncioCollection}
        db={db}
        meta={meta}
        basePredicate={predicadoDoEfeito(efeito)}
        defaultColumns={COLUNAS}
        virtualColumns={colunas}
        fields={CAMPOS_ESCONDIDOS}
        // The monitor would order the whole collection by a field no index serves.
        monitorField={false}
        selectable={acoes.length > 0}
        actions={acoes}
      />
    </Stack>
  );
}
