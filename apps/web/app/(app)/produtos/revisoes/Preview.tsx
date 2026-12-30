'use client';

import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { mlSizeChartSchema, type MlSizeChart } from '@delfrance/schemas';
import type { Proposal } from '@/lib/erp-mcp/console';
import { object, price, productEditHref, shown } from './presentation';
import { PhotoOrder, photoOrderSchema, Photos } from './Photos';
import { ChartCoverage, proposalSizeChart } from './ChartCoverage';
import { KitRecipes } from './KitRecipes';
import { hasOptions, namedValue, useGrupos } from './variationNames';

export const fields: Record<string, string> = {
  nome: 'Nome',
  sku: 'SKU',
  gtin: 'GTIN',
  custo: 'Custo',
  precos: 'Preços',
  descricao: 'Descrição',
  titulo: 'Título',
  categoriaProdutoOuterRef: 'Categoria',
  componentes: 'Componentes',
  componentesKit: 'Itens do kit',
  codFornecedor: 'Código no fornecedor',
  ehKit: 'Kit',
  ehKitVirtual: 'Kit virtual',
  pesoBrutoKg: 'Peso bruto (kg)',
  pesoLiquidoKg: 'Peso líquido (kg)',
  larguraCm: 'Largura (cm)',
  alturaCm: 'Altura (cm)',
  profundidadeCm: 'Profundidade (cm)',
  propagatePriceToChildren: 'Propagar preços',
  variacoesUid: 'Variações',
  grupoDeVariacoesUid: 'Grupo de variações',
  marca: 'Marca',
  varianteUid: 'Variação',
  domain_id: 'Domínio',
  atributos: 'Atributos',
  fotos: 'Fotos',
  videos: 'Vídeos',
  anexos: 'Anexos',
  valor: 'Valor',
  nomeLista: 'Lista de preços',
  listaId: 'Código da lista',
  produtoId: 'Código do produto',
  tabMediId: 'Tabela de medidas',
  tabelaDeMedidasModaUid: 'Tabela de medidas',
  guias: 'Guias de tamanhos',
  integracaoId: 'Conta do Mercado Livre',
  chartIndex: 'Índice da guia',
  anuncioId: 'Anúncio',
  compatibilidade: 'Compatibilidade',
  avisos: 'Avisos',
  owner: 'Cadastro',
  id: 'Código',
  title: 'Título',
  listing_type_id: 'Tipo de anúncio',
  category_id: 'Categoria',
  attributes: 'Atributos',
  pendencias: 'Pendências',
  precosIniciais: 'Preços iniciais',
  regra: 'Regra de cálculo',
  extraData: 'Dados complementares',
  sellerId: 'Vendedor no Mercado Livre',
  linkDocId: 'Vínculo do anúncio',
  itemId: 'Item no Mercado Livre',
  motivo: 'Motivo',
  publicado: 'Publicado',
  ofereceFreteGratis: 'Frete grátis',
  ehUsado: 'Produto usado',
  crossdocking: 'Crossdocking (dias)',
  codPai: 'Código do pai',
  ordem: 'Ordem',
  googleMerchantData: 'Google Merchant',
  metaDescricao: 'Metadescrição',
  keyWords: 'Palavras-chave',
  tipo: 'Tipo',
  itens: 'Itens',
  removidos: 'Itens removidos',
  removidas: 'Fotos removidas',
  novos: 'Arquivos novos',
  ordemAntes: 'Ordem atual',
  ordemDepois: 'Ordem proposta',
  dimensoesDoKit: 'Peso e medidas pelos componentes',
  filhoUnicoId: 'Unidade de venda',
  coteudoAdulto: 'Conteúdo adulto',
  condicao: 'Condição',
  youtube: 'YouTube',
  itensNoKit: 'Itens no kit',
  categoriaId: 'Categoria',
};

export function mediaLabels(list: unknown) {
  return Array.isArray(list)
    ? list
        .filter(object)
        .map((item, i) => i + 1 + '. ' + shown(item.nome ?? item.arquivoId ?? item.uploadId))
    : [];
}

function populated(v: unknown) {
  return v != null && (!Array.isArray(v) || v.length > 0);
}

function value(v: unknown) {
  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {shown(v)}
    </Text>
  );
}

export function Diff({ before, after }: { before: unknown; after: unknown }) {
  const { grupos } = useGrupos(hasOptions(before, after));
  const a = object(before) ? before : before == null ? {} : { valor: before };
  const b = object(after) ? after : after == null ? {} : { valor: after };
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).filter(
    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  );
  if (!keys.length)
    return (
      <Text c="dimmed" size="sm">
        Nenhuma alteração nestes campos.
      </Text>
    );
  return (
    <Table.ScrollContainer minWidth={440}>
      <Table withTableBorder verticalSpacing="xs" style={{ tableLayout: 'fixed' }}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th w="24%">Campo</Table.Th>
            <Table.Th>Antes</Table.Th>
            <Table.Th>Proposta</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {keys.map((k) => (
            <Table.Tr key={k}>
              <Table.Td fw={500}>{Object.hasOwn(fields, k) ? fields[k] : k}</Table.Td>
              <Table.Td c="dimmed">{value(namedValue(grupos, k, a[k]))}</Table.Td>
              <Table.Td bg="var(--mantine-color-teal-light)">
                {value(namedValue(grupos, k, b[k]))}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function Grid({ chart }: { chart: MlSizeChart }) {
  const rows = chart.rows ?? [];
  const columns = Array.from(
    new Set(rows.flatMap((row) => (row.attributes ?? []).map((a) => a.id))),
  );
  return (
    <Stack gap={6}>
      <Group gap="sm">
        <Text fw={600}>{chart.nome}</Text>
        <Badge variant="outline">{chart.domain_id}</Badge>
        <Text c="dimmed" size="xs">
          {chart.tipo}
        </Text>
      </Group>
      {chart.attributes?.length ? value(chart.attributes) : null}
      <Table.ScrollContainer minWidth={360}>
        <Table striped withTableBorder withColumnBorders>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Variação</Table.Th>
              {columns.map((id) => (
                <Table.Th key={id}>{id}</Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((row, i) => (
              <Table.Tr key={i}>
                <Table.Td>
                  {i + 1}. {row.varianteUid || row.id || '—'}
                </Table.Td>
                {columns.map((id) => {
                  const cell = row.attributes?.find((a) => a.id === id);
                  return (
                    <Table.Td key={id}>
                      {cell ? (
                        <>
                          {shown(cell.value_name ?? cell.valueList ?? cell.value_id)} {cell.unit_id}
                        </>
                      ) : (
                        '—'
                      )}
                    </Table.Td>
                  );
                })}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

/** One price proposal covers many produtos, so each name opens its own edit page. */
function ProductName({ row }: { row: Record<string, unknown> }) {
  const href = productEditHref(row.produtoId);
  return href ? (
    <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm" fw={500}>
      {shown(row.nome)}
    </Anchor>
  ) : (
    <Text size="sm" fw={500}>
      {shown(row.nome)}
    </Text>
  );
}

export function Prices({ rows }: { rows: Record<string, unknown>[] }) {
  return (
    <Table.ScrollContainer minWidth={575}>
      <Table striped withTableBorder>
        <Table.Thead>
          <Table.Tr>
            {['Produto', 'Custo', 'Atual', 'Novo', 'Variações'].map((v) => (
              <Table.Th key={v}>{v}</Table.Th>
            ))}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((r, i) => (
            <Table.Tr key={i}>
              <Table.Td>
                <ProductName row={r} />
                <Text size="xs" c="dimmed">
                  {shown(r.sku)} · {shown(r.produtoId)}
                </Text>
                {r.erro ? (
                  <Text size="sm" c="red">
                    {shown(r.erro)}
                  </Text>
                ) : null}
              </Table.Td>
              <Table.Td>{price(r.custo)}</Table.Td>
              <Table.Td>{price(r.precoAtual)}</Table.Td>
              <Table.Td fw={600} c="teal">
                {price(r.precoNovo)}
              </Table.Td>
              <Table.Td>
                {Array.isArray(r.variacoes)
                  ? r.variacoes.filter(object).map((c, index) => (
                      <Text key={index} size="xs">
                        {shown(c.sku ?? c.produtoId)} · {price(c.precoAtual)} → {price(c.precoNovo)}
                      </Text>
                    ))
                  : value(r.variacoes)}
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export function photoIds(p: Proposal) {
  const ids = new Set<string>();
  for (const source of [p.preview, p.input]) {
    if (typeof source.uploadId === 'string') ids.add(source.uploadId);
    if (Array.isArray(source.uploadIds))
      for (const id of source.uploadIds) if (typeof id === 'string') ids.add(id);
    if (Array.isArray(source.evidencias))
      for (const ref of source.evidencias.filter(object))
        if (typeof ref.uploadId === 'string') ids.add(ref.uploadId);
  }
  return [...ids];
}

/** A previewed produto without its recipe, which `KitRecipes` shows with names. */
function withoutRecipe(side: unknown) {
  if (!object(side)) return side;
  const { componentes: _componentes, ...rest } = side;
  return rest;
}

export function Preview({ proposal: p }: { proposal: Proposal }) {
  const { antes, depois, variacoes, alteracoes } = p.preview;
  const chart =
    object(depois) && Array.isArray(depois.rows) ? mlSizeChartSchema.safeParse(depois).data : null;
  const previous = chart && antes ? mlSizeChartSchema.safeParse(antes).data : null;
  const media = p.tool === 'organizar_midia';
  const kit = p.tool === 'propor_kit';
  const plain = kit ? withoutRecipe : (side: unknown) => side;
  const ids = media ? [] : photoIds(p);
  const hasDiff = antes != null || depois != null;
  const prices = p.tool === 'propor_precos' && Array.isArray(alteracoes);
  // A new product carries its gallery in `preview.fotos`, in the same shape.
  const newProduct = p.tool === 'propor_produto';
  const photos =
    p.tool === 'organizar_fotos'
      ? photoOrderSchema.safeParse(p.preview).data
      : newProduct
        ? photoOrderSchema.safeParse(p.preview.fotos).data
        : null;
  const pending =
    p.tool === 'propor_anuncio' && Array.isArray(p.preview.pendencias)
      ? p.preview.pendencias
      : null;
  const sizeChart = proposalSizeChart(p);
  const details = Object.fromEntries(
    Object.entries(p.preview).filter(
      ([k, v]) =>
        populated(v) &&
        ![
          'antes',
          'depois',
          'evidencias',
          'variacoes',
          'impacto',
          'uploadIds',
          'uploadId',
          'versao',
          'versaoExtra',
          ...(kit ? ['componentes'] : []),
          ...(prices ? ['alteracoes'] : []),
          ...(photos
            ? ['before', 'after', 'fotosNovas', 'removidas', 'arquivadas', 'restauradas', 'fotos']
            : []),
          ...(pending ? ['pendencias'] : []),
          ...(sizeChart ? ['tabelaMedidas', 'guias'] : []),
        ].includes(k),
    ),
  );
  return (
    <Stack gap="md" style={{ overflowWrap: 'anywhere' }}>
      {Object.keys(details).length ? (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          {Object.entries(details).map(([key, v]) => (
            <Paper p="xs" radius="sm" withBorder key={key}>
              <Text size="xs" fw={600} c="dimmed">
                {Object.hasOwn(fields, key) ? fields[key] : key}
              </Text>
              {value(
                photos && key === 'owner'
                  ? v === 'product'
                    ? 'Produto'
                    : 'Tabela de medidas'
                  : newProduct && (key === 'videos' || key === 'anexos')
                    ? mediaLabels(v).join('\n')
                    : v,
              )}
            </Paper>
          ))}
        </SimpleGrid>
      ) : null}
      {photos ? (
        <PhotoOrder order={photos} />
      ) : (
        p.tool !== 'organizar_fotos' && ids.length > 0 && <Photos ids={ids} />
      )}
      {chart ? (
        <>
          {previous && (
            <>
              <Title order={5}>Guia atual</Title>
              <Grid chart={previous} />
            </>
          )}
          <Title order={5}>Guia proposta</Title>
          <Grid chart={chart} />
        </>
      ) : media ? (
        <Diff before={{ itens: mediaLabels(antes) }} after={{ itens: mediaLabels(depois) }} />
      ) : hasDiff ? (
        <Diff before={plain(antes)} after={plain(depois)} />
      ) : null}
      {kit && (
        <>
          <Title order={5}>Componentes do kit</Title>
          <KitRecipes preview={p.preview} />
        </>
      )}
      {sizeChart && <ChartCoverage guides={sizeChart.guides} table={sizeChart.table} />}
      {prices && <Prices rows={alteracoes.filter(object)} />}
      {pending && (
        <Alert
          color={pending.length ? 'yellow' : 'teal'}
          title={pending.length ? 'Pendências no anúncio' : 'Sem pendências nos campos verificados'}
        >
          {pending.map((message, i) => (
            <Text size="sm" key={i}>
              {shown(message)}
            </Text>
          ))}
          <Text size="sm">
            Confira o anúncio completo no ERP antes de publicar no Mercado Livre.
          </Text>
        </Alert>
      )}
      {Array.isArray(variacoes) && variacoes.length > 0 && (
        <Accordion variant="contained">
          <Accordion.Item value="variants">
            <Accordion.Control>Variações ({variacoes.length})</Accordion.Control>
            <Accordion.Panel>
              <Stack>
                {variacoes.map((row, i) =>
                  object(row) && ('antes' in row || 'depois' in row) ? (
                    <Stack gap="xs" key={i}>
                      <Text fw={600} size="sm">
                        {shown(row.produtoId)}
                      </Text>
                      <Diff before={plain(row.antes)} after={plain(row.depois)} />
                    </Stack>
                  ) : (
                    <div key={i}>{value(row)}</div>
                  ),
                )}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
      <ProposalFootnotes proposal={p} />
    </Stack>
  );
}

/** What every proposal view ends with: impact, evidence and the raw data. */
/**
 * The media shown beside a product proposal in the editor: a new product's
 * gallery, videos and attachments (`preview.fotos` / `videos` / `anexos`,
 * applied together with the product), else the evidence photos the agent cited.
 */
export function ProductMedia({ proposal: p }: { proposal: Proposal }) {
  const photos = photoOrderSchema.safeParse(p.preview.fotos).data;
  const ids = photos ? [] : photoIds(p);
  const lists = (
    [
      ['videos', mediaLabels(p.preview.videos)],
      ['anexos', mediaLabels(p.preview.anexos)],
    ] as const
  ).filter(([, labels]) => labels.length > 0);
  return (
    <>
      {photos ? <PhotoOrder order={photos} /> : ids.length > 0 && <Photos ids={ids} />}
      {lists.length > 0 && (
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          {lists.map(([key, labels]) => (
            <Paper p="xs" radius="sm" withBorder key={key}>
              <Text size="xs" fw={600} c="dimmed">
                {fields[key]}
              </Text>
              {value(labels.join('\n'))}
            </Paper>
          ))}
        </SimpleGrid>
      )}
    </>
  );
}

export function ProposalFootnotes({ proposal: p }: { proposal: Proposal }) {
  const { evidencias, impacto } = p.preview;
  return (
    <>
      {populated(impacto) && (
        <Alert color="orange" title="Impacto no catálogo">
          {Array.isArray(impacto)
            ? impacto.map((item, i) =>
                object(item) && typeof item.nome === 'string' && Array.isArray(item.anuncios) ? (
                  <Text key={i} size="sm">
                    {item.nome} · {shown(item.produtoId)} ·{' '}
                    {item.anuncios.length
                      ? 'Anúncios vinculados · ' + item.anuncios.join(', ')
                      : 'Sem anúncios vinculados'}
                  </Text>
                ) : (
                  <div key={i}>{value(item)}</div>
                ),
              )
            : value(impacto)}
        </Alert>
      )}
      {populated(evidencias) && (
        <Paper p="sm" withBorder>
          <Text size="sm" fw={600}>
            Evidências
          </Text>
          {Array.isArray(evidencias)
            ? evidencias.map((item, i) => (
                <div key={i}>
                  {value(object(item) && typeof item.texto === 'string' ? item.texto : item)}
                </div>
              ))
            : value(evidencias)}
        </Paper>
      )}
      <ProposalData proposal={p} />
    </>
  );
}

export function ProposalData({ proposal: p }: { proposal: Proposal }) {
  return (
    <Accordion variant="contained">
      <Accordion.Item value="raw">
        <Accordion.Control>Todos os dados da proposta</Accordion.Control>
        <Accordion.Panel>
          <Text component="pre" size="xs" ff="monospace" style={{ whiteSpace: 'pre-wrap' }}>
            {JSON.stringify({ entrada: p.input, previa: p.preview }, null, 2)}
          </Text>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}
