'use client';

import { useId, useState } from 'react';
import { Anchor, Box, Button, Collapse, Group, Table, Text } from '@mantine/core';
import type { RespostaAnuncioLi } from '@delfrance/schemas';

import {
  ehNovoLi,
  ehVinculadoLi,
  principalLi,
  temProblemaLi,
  urlDaLojaLi,
  urlDoPainelLi,
} from '@/lib/loja-integrada/anuncio';

const QUEBRA = { minWidth: 0, overflowWrap: 'anywhere' } as const;

export interface VinculosDoCartaoLiProps {
  readonly card: RespostaAnuncioLi;
  readonly nomeDe: (produtoId: string) => string;
  readonly skuDe: (produtoId: string) => string | null;
  /** The list holds what to fix, so it opens by itself; the person can still close it. */
  readonly abreItens: boolean;
  /** The unlink of ONE variation, or `null` for who may not unlink. */
  readonly desvincular: {
    readonly desligado: boolean;
    /** The id of the text that says why it is off. */
    readonly idDoMotivo: string | undefined;
    readonly onPedir: (variacaoId: string) => void;
  } | null;
}

/** Which products of the store this family is linked to: one line, and the list behind it. */
export function VinculosDoCartaoLi({
  card,
  nomeDe,
  skuDe,
  abreItens,
  desvincular,
}: VinculosDoCartaoLiProps) {
  const idDaLista = useId();
  // What the person chose, and whether there was something to fix then: it holds while that is so.
  const [escolha, setEscolha] = useState<{
    readonly aberto: boolean;
    readonly abreItens: boolean;
  } | null>(null);
  const aberto = escolha?.abreItens === abreItens ? escolha.aberto : abreItens;
  const { vinculos } = card;
  const principal = principalLi(card);

  return (
    <Box>
      <Group gap="sm" justify="space-between">
        <ResumoDosVinculos card={card} />
        {vinculos.length > 0 && (
          <Button
            type="button"
            size="xs"
            variant="subtle"
            aria-expanded={aberto}
            aria-controls={idDaLista}
            onClick={() => setEscolha({ aberto: !aberto, abreItens })}
          >
            {aberto ? 'Esconder itens' : 'Ver itens'}
          </Button>
        )}
      </Group>
      <Collapse id={idDaLista} expanded={aberto}>
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Item</Table.Th>
              <Table.Th>SKU</Table.Th>
              <Table.Th>Na loja</Table.Th>
              {desvincular !== null && <Table.Th aria-label="Ações" />}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {vinculos.map((v) => (
              <Table.Tr key={v.produtoId}>
                <Table.Td style={QUEBRA}>{nomeDe(v.produtoId)}</Table.Td>
                <Table.Td style={QUEBRA}>{skuDe(v.produtoId) ?? '—'}</Table.Td>
                <Table.Td>
                  <EstadoDoVinculo vinculo={v} />
                </Table.Td>
                {desvincular !== null && (
                  <Table.Td ta="right">
                    {/* The main product is never unlinked alone. */}
                    {v !== principal && !ehNovoLi(v.tipo) && (
                      <Button
                        type="button"
                        size="compact-xs"
                        variant="subtle"
                        color="red"
                        disabled={desvincular.desligado}
                        aria-label={`Desvincular ${nomeDe(v.produtoId)}`}
                        aria-describedby={desvincular.idDoMotivo}
                        onClick={() => desvincular.onPedir(v.produtoId)}
                      >
                        Desvincular
                      </Button>
                    )}
                  </Table.Td>
                )}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Collapse>
    </Box>
  );
}

function ResumoDosVinculos({ card }: { card: RespostaAnuncioLi }) {
  const principal = principalLi(card);
  const { vinculos } = card;
  if (ehNovoLi(principal.tipo)) {
    const sobra = vinculos.filter((v) => !ehNovoLi(v.tipo)).length;
    return (
      <Text size="sm">
        Nenhum produto da loja vinculado.
        {sobra === 1 && ' 1 variação ainda tem vínculo.'}
        {sobra > 1 && ` ${String(sobra)} variações ainda têm vínculo.`}
      </Text>
    );
  }
  const loja = urlDaLojaLi(card.url);
  const painel = urlDoPainelLi(principal.idLi);
  const ligados = vinculos.filter((v) => ehVinculadoLi(v.tipo)).length;
  return (
    <Group gap="sm">
      {principal.idLi !== null && <Text size="sm">Produto na loja: {String(principal.idLi)}</Text>}
      {loja !== null && <LinkParaFora href={loja}>Abrir na loja</LinkParaFora>}
      {painel !== null && <LinkParaFora href={painel}>Abrir no painel</LinkParaFora>}
      <Text size="sm">
        {String(ligados)} de {String(vinculos.length)} itens vinculados
      </Text>
    </Group>
  );
}

function LinkParaFora({ href, children }: { href: string; children: string }) {
  return (
    <Anchor href={href} target="_blank" rel="noopener noreferrer" size="sm">
      {children}
    </Anchor>
  );
}

function EstadoDoVinculo({ vinculo }: { vinculo: RespostaAnuncioLi['vinculos'][number] }) {
  if (ehNovoLi(vinculo.tipo)) {
    return (
      <Text size="sm" c="dimmed">
        Sem vínculo: o próximo Enviar tenta criar
      </Text>
    );
  }
  if (temProblemaLi(vinculo.tipo)) {
    return (
      <Text size="sm" c="orange">
        Vínculo com problema
      </Text>
    );
  }
  return (
    <>
      <Text size="sm">Produto {String(vinculo.idLi)}</Text>
      {vinculo.removido && (
        <Text size="sm" c="orange">
          Na lixeira da loja
        </Text>
      )}
    </>
  );
}
