'use client';

import { useState } from 'react';
import { Button, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { MCP_EDICAO_AREAS, type McpEdicaoArea } from '@delfrance/schemas';
import { GOOGLE_MERCHANT_LABELS } from '@/lib/produtos/googleMerchantLabels';
import { consoleApi, type Juncao, type Proposal } from '@/lib/erp-mcp/console';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { kitRows } from './KitRecipes';
import { photoOrderSchema } from './Photos';
import { MediaChanges } from './MediaChanges';
import { Diff, fields, Prices } from './Preview';
import { label, object, price, shown } from './presentation';

export const EDIT_TOOL = 'propor_edicao_produto';
type Bag = Record<string, unknown>;
/** `danger` marks what approval takes away, so a long list never hides it. */
type Line = { text: string; danger?: boolean };

const AREA: Record<McpEdicaoArea, string> = {
  novasVariacoes: 'Novas variações',
  kit: 'Composição do kit',
  variacoes: 'Dados das variações',
  alteracoes: 'Dados do produto',
  tabelaMedidas: 'Tabela de medidas',
  fotos: 'Fotos',
  videos: 'Vídeos',
  anexos: 'Anexos',
  precos: 'Preços',
};

const list = (value: unknown) => (Array.isArray(value) ? value : []);
const rows = (value: unknown) => list(value).filter(object);
const count = (n: number, one: string, many: string) => n + ' ' + (n === 1 ? one : many);
const fieldName = (key: string) => (Object.hasOwn(fields, key) ? fields[key]! : key);
/** Says whose field it is: the product has a title of its own too. */
function merchantName(key: string): string {
  const name = (GOOGLE_MERCHANT_LABELS as Record<string, string>)[key] ?? key;
  return key === 'id' ? name : name + ' (Google Merchant)';
}
/** The nested product data is one group in the input and separate fields on the screen. */
function patchKeys(patch: Bag): string[] {
  return Object.entries(patch).flatMap(([key, value]) => {
    if (key === 'extraData' && object(value)) return patchKeys(value);
    if (key === 'googleMerchantData' && object(value)) return Object.keys(value).map(merchantName);
    return [fieldName(key)];
  });
}

/**
 * The variations a proposal creates. The single unit of a simple product is reused as one
 * of them, so it has a record already and only its options are new.
 */
function createdRows(preview: Bag): Bag[] {
  const options = (side: unknown) => (object(side) ? list(side.variacoesUid).length : 0);
  return rows(preview.variacoes).filter(
    (row) =>
      object(row.depois) && (row.antes == null || (!options(row.antes) && options(row.depois) > 0)),
  );
}

function mediaLines(media: unknown, order: unknown): Line[] {
  if (!object(media)) return [];
  const added = list(media.novos).length;
  const removed = list(media.removidos).length;
  return [
    ...(added ? [{ text: count(added, 'arquivo novo', 'arquivos novos') }] : []),
    ...(removed
      ? [{ text: count(removed, 'arquivo excluído', 'arquivos excluídos'), danger: true }]
      : []),
    ...(list(order).length ? [{ text: 'Nova ordem' }] : []),
  ];
}

function photoLines(preview: unknown, order: unknown): Line[] {
  const photos = photoOrderSchema.safeParse(preview).data;
  if (!photos) return [];
  const { fotosNovas, restauradas, removidas, arquivadas } = photos;
  const deleted = removidas.filter((i) => !arquivadas.includes(i)).length;
  return [
    ...(fotosNovas.length ? [{ text: count(fotosNovas.length, 'foto nova', 'fotos novas') }] : []),
    ...(restauradas.length
      ? [{ text: count(restauradas.length, 'foto restaurada', 'fotos restauradas') }]
      : []),
    ...(arquivadas.length
      ? [
          {
            text: count(
              arquivadas.length,
              'foto sai da galeria e vai para as referências',
              'fotos saem da galeria e vão para as referências',
            ),
            danger: true,
          },
        ]
      : []),
    ...(deleted
      ? [
          {
            text: count(deleted, 'foto sai desta posição', 'fotos saem destas posições'),
            danger: true,
          },
        ]
      : []),
    ...(list(order).length ? [{ text: 'Nova ordem' }] : []),
  ];
}

function kitLines(preview: Bag): Line[] {
  const family = kitRows(preview);
  if (!family) return [];
  const all = [family.parent, ...family.children];
  const removed = all.filter((row) =>
    row.before.some((c) => !row.after.componentes?.some((n) => n.produtoId === c.produtoId)),
  ).length;
  return [
    {
      text: family.children.length
        ? 'Composição do produto pai e de ' + count(family.children.length, 'variação', 'variações')
        : 'Composição do produto',
    },
    ...(removed
      ? [
          {
            text: 'Componentes atuais saem de ' + count(removed, 'composição', 'composições'),
            danger: true,
          },
        ]
      : []),
  ];
}

function priceLines(value: unknown): Line[] {
  return rows(value).flatMap((item) =>
    rows(item.alteracoes).map((row) => ({
      text:
        shown(item.nomeLista ?? item.listaId) +
        ': ' +
        price(row.precoAtual) +
        ' → ' +
        price(row.precoNovo),
      // The server only accepts increases. A lower price must still stand out.
      danger:
        typeof row.precoAtual === 'number' &&
        typeof row.precoNovo === 'number' &&
        row.precoNovo < row.precoAtual,
    })),
  );
}

function lines(area: McpEdicaoArea, input: Bag, preview: Bag): Line[] {
  const part = object(input[area]) ? input[area] : {};
  switch (area) {
    case 'alteracoes': {
      const names = patchKeys(part);
      return [{ text: count(names.length, 'campo', 'campos') + ': ' + names.join(', ') }];
    }
    case 'variacoes': {
      const edited = list(part.variacoes).length;
      return [
        ...(edited ? [{ text: count(edited, 'variação editada', 'variações editadas') }] : []),
        ...(list(part.ordem).length ? [{ text: 'Nova ordem' }] : []),
      ];
    }
    case 'novasVariacoes': {
      const created = createdRows(preview).length;
      return [{ text: count(created, 'variação criada', 'variações criadas') }];
    }
    case 'kit':
      return kitLines(preview);
    case 'tabelaMedidas': {
      const table = object(preview.tabelaMedidas) ? preview.tabelaMedidas : {};
      return [
        { text: shown(table.nome ?? table.tabMediId) },
        ...(table.antes ? [{ text: 'Substitui a tabela atual', danger: true }] : []),
      ];
    }
    case 'fotos':
      return photoLines(preview.fotos, part.order);
    case 'videos':
    case 'anexos':
      return mediaLines(preview[area], part.order);
    case 'precos':
      return priceLines(preview.precos);
  }
}

/** The parts a complete edit carries, in the order they are applied. */
export function editAreas(p: Proposal): McpEdicaoArea[] {
  return MCP_EDICAO_AREAS.filter((area) => p.input[area] != null);
}

/**
 * Whether the preview describes everything each part of the proposal asks for. Approval
 * stays closed otherwise: a change must not be applied unseen.
 */
export function completePreview({ input, preview }: Proposal): boolean {
  const asked = (area: McpEdicaoArea) => (object(input[area]) ? input[area] : {});
  const same = (shownItems: unknown, askedItems: unknown) =>
    list(shownItems).length === list(askedItems).length;
  /** Every variation the part names by id has a readable row. */
  const named = (area: McpEdicaoArea) =>
    rows(asked(area).variacoes).every(
      ({ produtoId }) =>
        produtoId == null ||
        rows(preview.variacoes).some((row) => row.produtoId === produtoId && object(row.depois)),
    );
  const media = (area: 'videos' | 'anexos') => {
    const shownMedia = preview[area];
    return (
      object(shownMedia) &&
      same(shownMedia.novos, asked(area).uploadIds) &&
      same(shownMedia.removidos, asked(area).remover)
    );
  };
  const kit = () => {
    const family = kitRows(preview);
    return (
      family !== null &&
      family.unreadable === 0 &&
      [family.parent, ...family.children].every((row) => row.after.componentes?.length) &&
      family.children.length >= list(asked('kit').variacoes).length &&
      named('kit') &&
      Array.isArray(preview.componentes)
    );
  };
  const photos = () => {
    const order = photoOrderSchema.safeParse(preview.fotos).data;
    return (
      order !== undefined &&
      same(order.fotosNovas, asked('fotos').uploadIds) &&
      same(order.removidas, asked('fotos').remover)
    );
  };
  const has: Record<McpEdicaoArea, () => boolean> = {
    novasVariacoes: () => createdRows(preview).length > 0,
    kit,
    variacoes: () => Array.isArray(preview.variacoes) && named('variacoes'),
    alteracoes: () => object(preview.antes) && object(preview.depois),
    tabelaMedidas: () =>
      object(preview.tabelaMedidas) &&
      preview.tabelaMedidas.tabMediId === asked('tabelaMedidas').tabMediId,
    fotos: photos,
    videos: () => media('videos'),
    anexos: () => media('anexos'),
    precos: () =>
      list(input.precos).length > 0 &&
      list(input.precos).every(
        (price) =>
          object(price) &&
          rows(preview.precos).some(
            (row) => row.listaId === price.listaId && rows(row.alteracoes).length > 0,
          ),
      ),
  };
  const parts = MCP_EDICAO_AREAS.filter((area) => input[area] != null);
  return parts.length > 0 && parts.every((area) => has[area]());
}

/** Everything the proposal changes, one row per part, each one removable before approval. */
export function EditSummary({
  proposal: p,
  editable,
  onResult,
}: {
  proposal: Proposal;
  editable: boolean;
  onResult: (next: Proposal) => void;
}) {
  const [leaving, setLeaving] = useState<McpEdicaoArea | null>(null);
  const areas = editAreas(p);
  return (
    <Paper p="sm" withBorder>
      <Stack gap="xs">
        <Title order={5}>O que muda</Title>
        <Table verticalSpacing="xs" aria-label="O que muda">
          <Table.Tbody>
            {areas.map((area) => (
              <Table.Tr key={area}>
                <Table.Th scope="row" w="26%">
                  {AREA[area]}
                </Table.Th>
                <Table.Td>
                  {lines(area, p.input, p.preview).map((line, i) => (
                    <Text key={i} size="sm" c={line.danger ? 'red' : undefined}>
                      {line.text}
                    </Text>
                  ))}
                </Table.Td>
                {editable && areas.length > 1 && (
                  <Table.Td ta="right">
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      aria-label={'Tirar da proposta: ' + AREA[area]}
                      onClick={() => setLeaving(area)}
                    >
                      Tirar da proposta
                    </Button>
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Stack>
      {leaving && (
        <ConfirmAction
          title={'Tirar ' + AREA[leaving] + ' da proposta?'}
          confirm="Gerar nova prévia"
          onClose={() => setLeaving(null)}
          onConfirm={async () => {
            const { [leaving]: _left, ...input } = p.input;
            onResult(await consoleApi.edit(p, input));
          }}
        >
          <Text size="sm">
            Esta parte não será aplicada e sai desta proposta. O ERP valida o restante e cria uma
            nova prévia para revisão.
          </Text>
        </ConfirmAction>
      )}
    </Paper>
  );
}

/** The parts the product editor has no tab for. Photos are shown by `ProductMedia`. */
export function EditDetails({ proposal: p }: { proposal: Proposal }) {
  const { videos, anexos, precos, tabelaMedidas, ordemAntes, ordemDepois } = p.preview;
  const listings = object(tabelaMedidas) ? rows(tabelaMedidas.compatibilidade) : [];
  return (
    <>
      {(
        [
          ['videos', videos],
          ['anexos', anexos],
        ] as const
      ).map(([area, media]) => {
        const asked = p.input[area];
        return object(media) ? (
          <MediaChanges
            key={area}
            kind={area}
            media={media}
            order={object(asked) ? asked.order : undefined}
            applied={p.status === 'applied'}
          />
        ) : null;
      })}
      {rows(precos).map((item, i) => (
        <Stack gap="xs" key={i}>
          <Title order={5}>Preços · {shown(item.nomeLista ?? item.listaId)}</Title>
          <Prices rows={rows(item.alteracoes)} />
        </Stack>
      ))}
      {listings.length > 0 && (
        <Stack gap="xs">
          <Title order={5}>Guia de cada anúncio</Title>
          <Table withTableBorder verticalSpacing={4}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Anúncio</Table.Th>
                <Table.Th>Guia</Table.Th>
                <Table.Th>Variações com linha</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {listings.map((row, i) => {
                const coverage = rows(row.cobertura);
                return (
                  <Table.Tr key={i}>
                    <Table.Td>{shown(row.id ?? row.linkDocId)}</Table.Td>
                    <Table.Td>{shown(row.guia)}</Table.Td>
                    <Table.Td>
                      {coverage.filter((c) => c.linha != null).length} de {coverage.length}
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Stack>
      )}
      {ordemDepois != null && (
        <Stack gap="xs">
          <Title order={5}>Ordem das variações</Title>
          <Diff before={{ ordemDepois: ordemAntes }} after={{ ordemDepois }} />
        </Stack>
      )}
    </>
  );
}

/** `variacoes.<id>.sku` as the operator reads it: the part, the variation and the field. */
function fieldLabel(campo: string, preview: Bag): string {
  const [area = '', ...path] = campo.split('.');
  const name = (AREA as Record<string, string>)[area] ?? area;
  if (!path.length) return name;
  if (area === 'variacoes' && path.length === 2) {
    const row = rows(preview.variacoes).find((v) => v.produtoId === path[0]);
    const after = object(row?.depois) ? row.depois : {};
    return [name, shown(after.sku ?? after.nome ?? path[0]), fieldName(path[1]!)].join(' · ');
  }
  return name + ' · ' + fieldName(path.at(-1)!);
}

/** The proposals this one took the place of, and what the agent chose where they disagreed. */
export function MergedFrom({ juncao, preview }: { juncao: Juncao; preview: Bag }) {
  const names = new Map(juncao.propostas.map((o) => [o.id, label(o.tool)]));
  return (
    <Paper p="sm" withBorder>
      <Stack gap="xs">
        <Title order={5}>Propostas juntadas ({juncao.propostas.length})</Title>
        {juncao.motivo && <Text size="sm">{juncao.motivo}</Text>}
        {juncao.propostas.map((o) => (
          <Text size="sm" key={o.id}>
            {label(o.tool)}{' '}
            <Text span size="xs" c="dimmed">
              {o.id.slice(0, 8)}
            </Text>
            {o.comentario ? ' · Seu comentário: ' + o.comentario : ''}
          </Text>
        ))}
        {juncao.decisoes.length > 0 && (
          <>
            <Text size="sm" fw={600}>
              O agente escolheu entre valores diferentes
            </Text>
            <Table.ScrollContainer minWidth={420}>
              <Table withTableBorder verticalSpacing="xs" aria-label="Decisões do agente">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Campo</Table.Th>
                    <Table.Th>Opções</Table.Th>
                    <Table.Th>Escolhido</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {juncao.decisoes.map((d, i) => (
                    <Table.Tr key={i}>
                      <Table.Td>{fieldLabel(d.campo, preview)}</Table.Td>
                      <Table.Td>
                        {d.opcoes.map((o, n) => (
                          <Text key={n} size="sm" c="dimmed" style={{ whiteSpace: 'pre-wrap' }}>
                            {o.proposta === null
                              ? 'Cadastro atual'
                              : (names.get(o.proposta) ?? 'Proposta') +
                                ' ' +
                                o.proposta.slice(0, 8)}
                            : {shown(o.valor)}
                          </Text>
                        ))}
                      </Table.Td>
                      <Table.Td>
                        <Text size="sm" fw={600} style={{ whiteSpace: 'pre-wrap' }}>
                          {shown(d.escolhido)}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          </>
        )}
      </Stack>
    </Paper>
  );
}
