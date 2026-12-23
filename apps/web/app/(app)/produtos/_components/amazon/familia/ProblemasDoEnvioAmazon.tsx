'use client';

import { useId, useState } from 'react';
import { Button, List, Stack, Text } from '@mantine/core';
import type { AmazonIssueWire } from '@delfrance/schemas';

import type { FonteEnvioAmazon } from '@/lib/amazon/familia';

/** Amazon's and the stored texts are shown as they are: long codes must wrap, not overflow. */
export const QUEBRAR_TEXTO_AMAZON = { minWidth: 0, overflowWrap: 'anywhere' } as const;

/**
 * A stored text exactly as stored. HTML hides a space at either end, so such a text (and an empty
 * one) is quoted, and the spaces are named: two texts that differ only there never look the same.
 */
export function TextoExatoAmazon({ texto }: { texto: string }) {
  const pontas = texto !== texto.trim();
  return (
    <>
      <span style={{ whiteSpace: 'pre-wrap' }}>
        {pontas || texto === '' ? `“${texto}”` : texto}
      </span>
      {pontas && ' (com espaço nas pontas)'}
    </>
  );
}

/**
 * A count, with `+` when a list is at its cap and Amazon may have reported more. The cap itself
 * is read in `familia.ts` (`noLimite`); this only prints it.
 */
export function contagemAmazon(n: number, noLimite: boolean): string {
  return `${String(n)}${noLimite ? '+' : ''}`;
}

/**
 * One Amazon issue as plain text: its code, severity, message and attribute names exactly as
 * stored, with no translation. Every value is a React text node, so a message that holds markup
 * shows the markup as text.
 */
export function ProblemaAmazon({ issue }: { issue: AmazonIssueWire }) {
  const atributos = issue.attributeNames ?? [];
  return (
    <Stack gap={0} style={QUEBRAR_TEXTO_AMAZON}>
      <Text size="sm" fw={500}>
        Código: {issue.code ?? 'não informado'} · Gravidade: {issue.severity ?? 'não informada'}
      </Text>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
        {issue.message ?? 'Sem mensagem.'}
      </Text>
      {atributos.length > 0 && (
        <Text size="sm" c="dimmed">
          Atributos: {atributos.join(', ')}
        </Text>
      )}
    </Stack>
  );
}

/**
 * The stored problem list of ONE send (stock or price) of a SKU, closed until the operator opens
 * it. Nothing shows when that send stored no problem: no outcome, an unreadable one, or an empty
 * list. A list at its cap shows `10+`, since Amazon may have reported more.
 *
 * @param rotulo the send, as the toggle names it.
 * @param sku the SKU entry it sits in: a page holds one such toggle per SKU and send, so its
 *   accessible name adds the SKU to the visible text.
 */
export function ProblemasDoEnvioAmazon({
  fonte,
  rotulo,
  sku,
}: {
  fonte: FonteEnvioAmazon;
  rotulo: 'estoque' | 'preço';
  sku: string;
}) {
  const [aberto, setAberto] = useState(false);
  const id = useId();
  if (fonte.estado !== 'lida' || fonte.lista.length === 0) return null;
  const quantos = contagemAmazon(fonte.lista.length, fonte.noLimite);
  const texto = `${aberto ? 'Ocultar' : 'Ver'} problemas do ${rotulo} (${quantos})`;
  return (
    <Stack gap={4} align="flex-start" style={QUEBRAR_TEXTO_AMAZON}>
      <Button
        type="button"
        variant="subtle"
        size="compact-xs"
        aria-label={`${texto} · SKU ${sku}`}
        aria-expanded={aberto}
        aria-controls={aberto ? id : undefined}
        onClick={() => setAberto((a) => !a)}
      >
        {texto}
      </Button>
      {aberto && (
        <List id={id} spacing={4} listStyleType="none" size="sm">
          {/* A stored list has no ids and is never reordered on screen: the index is the key. */}
          {fonte.lista.map((issue, i) => (
            <List.Item key={i} data-testid="problema-amazon">
              <ProblemaAmazon issue={issue} />
            </List.Item>
          ))}
        </List>
      )}
    </Stack>
  );
}
