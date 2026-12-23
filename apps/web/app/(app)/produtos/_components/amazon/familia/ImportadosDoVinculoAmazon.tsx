'use client';

import { useId, useState } from 'react';
import { Button, Group, List, Stack, Text } from '@mantine/core';

import type { DocImportadoDaLinhaAmazon, LinhaFamiliaAmazon } from '@/lib/amazon/familia';
import { ProblemaAmazon, QUEBRAR_TEXTO_AMAZON, TextoExatoAmazon } from './ProblemasDoEnvioAmazon';

/** How deep a stored list or object is spelled out before the rest is cut to `…`. */
const PROFUNDIDADE_MAXIMA = 3;

/** How many items or keys of one stored list or object are spelled out before `…`. */
const ITENS_MAXIMOS = 20;

/**
 * Any stored value as one line of plain text, so React never gets an object to render. A string
 * in double quotes (JSON), so `'null'` never reads as `null`, `['a, b']` never as `['a', 'b']`
 * and `['']` never as `[]`; numbers and booleans as they are; a list as `["a", "b"]`; a plain
 * object as `{"chave": valor}`; a value of a class (a date, a reference) as "(valor não
 * textual)". Deep or long values are cut with `…`. Total and non-throwing.
 */
function textoGuardado(valor: unknown, profundidade = 0): string {
  if (valor === null) return 'null';
  switch (typeof valor) {
    case 'string':
      return JSON.stringify(valor);
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(valor);
    case 'undefined':
      return 'ausente';
    case 'function':
    case 'symbol':
      return '(valor não textual)';
    case 'object':
      break;
  }
  if (profundidade >= PROFUNDIDADE_MAXIMA) return '…';
  const cortar = (partes: string[], total: number) =>
    total > ITENS_MAXIMOS ? [...partes, '…'] : partes;
  if (Array.isArray(valor)) {
    const itens = (valor as readonly unknown[])
      .slice(0, ITENS_MAXIMOS)
      .map((item) => textoGuardado(item, profundidade + 1));
    return `[${cortar(itens, valor.length).join(', ')}]`;
  }
  const prototipo: unknown = Object.getPrototypeOf(valor);
  if (prototipo !== Object.prototype && prototipo !== null) return '(valor não textual)';
  const entradas = Object.entries(valor);
  const pares = entradas
    .slice(0, ITENS_MAXIMOS)
    .map(([chave, v]) => `${JSON.stringify(chave)}: ${textoGuardado(v, profundidade + 1)}`);
  return `{${cortar(pares, entradas.length).join(', ')}}`;
}

/**
 * A stored status field: "não informado" when absent or `null`; a string as stored, quoted when
 * it is empty or has a space at either end; any other value through {@link textoGuardado}.
 */
function StatusGuardado({ valor }: { valor: unknown }) {
  if (valor === undefined || valor === null) return 'não informado';
  if (typeof valor === 'string') return <TextoExatoAmazon texto={valor} />;
  return <span style={{ whiteSpace: 'pre-wrap' }}>{textoGuardado(valor)}</span>;
}

function DocImportado({
  doc,
  comProduto,
}: {
  doc: DocImportadoDaLinhaAmazon;
  /** The row covers two produtos: name the doc's, since a doc id alone can repeat. */
  comProduto: boolean;
}) {
  return (
    <Stack gap={2} style={QUEBRAR_TEXTO_AMAZON} data-testid="importado-doc">
      <Text size="sm" fw={500}>
        SKU <TextoExatoAmazon texto={doc.sku} />
        {comProduto && ` · produto ${doc.produtoId}`} · documento {doc.linkId}
      </Text>
      <Text size="sm" c={doc.invalido ? 'red' : undefined}>
        Status de envio: <StatusGuardado valor={doc.submitStatus} />
      </Text>
      <Text size="sm">
        Status do anúncio: <StatusGuardado valor={doc.listingStatus} />
      </Text>
      <Text size="sm">Problemas importados: {String(doc.issues.length)}</Text>
      {doc.issues.length > 0 && (
        <List spacing={4} listStyleType="none" size="sm">
          {/* A stored list has no ids and is never reordered on screen: the index is the key. */}
          {doc.issues.map((entrada, i) => (
            <List.Item key={i} data-testid="importado-entrada">
              {entrada.legivel ? (
                <ProblemaAmazon issue={entrada.issue} />
              ) : (
                <Text
                  size="sm"
                  c="orange"
                  style={{ ...QUEBRAR_TEXTO_AMAZON, whiteSpace: 'pre-wrap' }}
                >
                  Entrada ilegível: {textoGuardado(entrada.valor)}
                </Text>
              )}
            </List.Item>
          ))}
        </List>
      )}
    </Stack>
  );
}

/**
 * The imported fields of a row's link docs: the counter "Importados (sem data): N" and, behind a
 * toggle, each doc's imported issues, `submitStatus` and `listingStatus` as stored text. Both
 * come from the row's `docsImportados` (one reader in `familia.ts`), so the counter is always the
 * number of entries the list shows, an unreadable entry included.
 *
 * The counter shows when an entry exists or a doc is `INVALID`, and then the list is open by
 * default; otherwise it is closed by default. The default follows the row as it is read again,
 * until the operator opens or closes the list. Nothing shows for a row with no imported field.
 */
export function ImportadosDoVinculoAmazon({
  linha,
}: {
  linha: Pick<
    LinhaFamiliaAmazon,
    'nome' | 'produtoIds' | 'importados' | 'importadoInvalido' | 'docsImportados'
  >;
}) {
  const { importados, importadoInvalido, docsImportados } = linha;
  const comImportados = importados > 0 || importadoInvalido;
  // `null` until the operator chooses: the default then follows the row.
  const [escolha, setEscolha] = useState<boolean | null>(null);
  const aberto = escolha ?? comImportados;
  const id = useId();
  if (docsImportados.length === 0) return null;
  const comProduto = new Set(docsImportados.map((doc) => doc.produtoId)).size > 1;
  const texto = aberto ? 'Ocultar dados importados' : 'Ver dados importados';
  return (
    <Stack gap={4}>
      <Group gap="xs">
        {comImportados && (
          <Text size="sm" data-testid="importados-da-linha">
            Importados (sem data): {importados}
            {importadoInvalido && ' · status importado: inválido'}
          </Text>
        )}
        <Button
          type="button"
          variant="subtle"
          size="compact-xs"
          // One such toggle per row: the accessible name adds the row's name to the visible text.
          aria-label={`${texto} · ${linha.nome ?? linha.produtoIds.join(' + ')}`}
          aria-expanded={aberto}
          aria-controls={aberto ? id : undefined}
          onClick={() => setEscolha(!aberto)}
        >
          {texto}
        </Button>
      </Group>
      {aberto && (
        <Stack id={id} gap="xs">
          {docsImportados.map((doc) => (
            <DocImportado
              key={`${doc.produtoId}/${doc.linkId}`}
              doc={doc}
              comProduto={comProduto}
            />
          ))}
        </Stack>
      )}
    </Stack>
  );
}
